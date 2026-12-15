import type { AdsCredentials } from "./config";
import { API_BASE, OAUTH_TOKEN_URL } from "./constants";
import { AdsError, type AdsErrorKind } from "./gateway";
import { redact } from "./redact";

/** Client REST Google Ads: OAuth, délais, classement des erreurs, reprises bornées. */

export interface RestClientDeps {
  credentials: AdsCredentials;
  apiVersion: string;
  customerId: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
  timeoutMs?: number;
}

export interface RestResponse<T> {
  body: T;
  requestId: string | null;
}

const MAX_ATTEMPTS = 4;
const MAX_WAIT_MS = 60_000;

interface ErrorBody {
  error?: {
    status?: string;
    message?: string;
    details?: Array<{
      requestId?: string;
      errors?: Array<{
        errorCode?: Record<string, string>;
        message?: string;
        details?: { quotaErrorDetails?: { retryDelay?: string } };
      }>;
    }>;
  };
}

export function classifyError(status: number, body: ErrorBody, requestId: string | null): AdsError {
  const failures = body.error?.details?.flatMap((d) => d.errors ?? []) ?? [];
  const codes = failures.flatMap((f) => Object.entries(f.errorCode ?? {}).map(([k, v]) => `${k}.${v}`));
  const all = codes.join(" ");
  const delay = failures.map((f) => f.details?.quotaErrorDetails?.retryDelay).find(Boolean);
  const retryMs = delay ? Math.round(parseFloat(delay) * 1000) : null;

  let kind: AdsErrorKind;
  if (status === 429 || body.error?.status === "RESOURCE_EXHAUSTED" || /quotaError\./.test(all)) kind = "quota";
  else if (status >= 500 || /TRANSIENT_ERROR|INTERNAL_ERROR|CONCURRENT_MODIFICATION/.test(all)) kind = "transient";
  else if (status === 401 || /authenticationError\./.test(all)) kind = "auth";
  else if (status === 403 || /authorizationError\./.test(all)) kind = "access";
  else if (/policy(Violation|Finding)Error\./.test(all)) kind = "policy";
  else kind = "validation";

  const detail = failures.map((f) => f.message).filter(Boolean).join("; ") || body.error?.message || "erreur sans détail";
  return new AdsError(
    kind,
    redact(`Google Ads ${status} ${codes.join(",")}: ${detail}`),
    body.error?.details?.find((d) => d.requestId)?.requestId ?? requestId,
    retryMs,
  );
}

export function createRestClient(deps: RestClientDeps) {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;
  const timeout = deps.timeoutMs ?? 30_000;
  let token: { value: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && now() < token.expiresAt - 60_000) return token.value;
    let res: Response;
    try {
      res = await doFetch(OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: deps.credentials.clientId,
          client_secret: deps.credentials.clientSecret,
          refresh_token: deps.credentials.refreshToken,
        }).toString(),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      throw new AdsError("transport", `OAuth injoignable (${(err as Error).name})`);
    }
    if (!res.ok) {
      // Le corps peut répéter des secrets: seul le code d'erreur est repris.
      const code = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "";
      throw new AdsError(res.status >= 500 ? "transient" : "auth", `OAuth ${res.status} ${redact(code)}`);
    }
    const data = (await res.json()) as { access_token: string; expires_in?: number };
    token = { value: data.access_token, expiresAt: now() + (data.expires_in ?? 3600) * 1000 };
    return token.value;
  }

  async function once<T>(path: string, payload: unknown): Promise<RestResponse<T>> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await accessToken()}`,
      "Content-Type": "application/json",
    };
    if (deps.credentials.loginCustomerId) headers["login-customer-id"] = deps.credentials.loginCustomerId;
    if (deps.credentials.developerToken) headers["developer-token"] = deps.credentials.developerToken;

    let res: Response;
    let text: string;
    try {
      res = await doFetch(`${API_BASE}/${deps.apiVersion}/customers/${deps.customerId}/${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch (err) {
      throw new AdsError("transport", `réponse Google Ads perdue (${(err as Error).name})`);
    }
    const requestId = res.headers.get("request-id");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      if (res.ok) throw new AdsError("transport", "réponse Google Ads illisible", requestId);
      body = {};
    }
    if (!res.ok) throw classifyError(res.status, body as ErrorBody, requestId);
    return { body: body as T, requestId };
  }

  /**
   * `safeToRepeat`: lecture, ou écriture idempotente. Une création dont la
   * réponse s'est perdue n'est JAMAIS rejouée ici: on relit d'abord.
   */
  async function post<T>(path: string, payload: unknown, safeToRepeat: boolean): Promise<RestResponse<T>> {
    let refreshed = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await once<T>(path, payload);
      } catch (err) {
        if (!(err instanceof AdsError)) throw err;
        if (err.kind === "auth" && !refreshed && token) {
          refreshed = true;
          token = null;
          continue;
        }
        const retryable =
          // 429: rien n'a été appliqué, même une création peut repartir.
          (err.kind === "quota" && (err.retryAfterMs ?? 0) <= MAX_WAIT_MS) ||
          (safeToRepeat && (err.kind === "transient" || err.kind === "transport"));
        if (!retryable || attempt >= MAX_ATTEMPTS) throw err;
        const backoff = 1000 * 2 ** (attempt - 1);
        await sleep(Math.min(MAX_WAIT_MS, Math.max(err.retryAfterMs ?? 0, backoff + Math.round(random() * backoff))));
      }
    }
  }

  return {
    async search<T>(query: string): Promise<T[]> {
      const rows: T[] = [];
      let pageToken: string | undefined;
      do {
        const { body } = await post<{ results?: T[]; nextPageToken?: string }>(
          "googleAds:search",
          pageToken ? { query, pageToken } : { query },
          true,
        );
        rows.push(...(body.results ?? []));
        pageToken = body.nextPageToken;
      } while (pageToken);
      return rows;
    },
    mutate<T>(payload: unknown, safeToRepeat: boolean) {
      return post<T>("googleAds:mutate", payload, safeToRepeat);
    },
  };
}

export type RestClient = ReturnType<typeof createRestClient>;
