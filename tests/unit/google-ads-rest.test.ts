// @vitest-environment node
/**
 * Client REST et traduction des opérations, vérifiés contre un extrait du
 * document de découverte officiel de l'API (aucun appel réseau).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { guardMutations, type MutationOp } from "@/lib/google-ads/gateway";
import { QUERIES } from "@/lib/google-ads/queries";
import { redact } from "@/lib/google-ads/redact";
import { classifyError, createRestClient } from "@/lib/google-ads/rest-client";
import { createRestGateway, toMutateOperations } from "@/lib/google-ads/rest-gateway";

type Schema = Record<string, { ref?: string; enum?: string[] }>;
const discovery = JSON.parse(readFileSync("tests/fixtures/google-ads-discovery-v26.json", "utf8")) as {
  routes: string[];
  schemas: Record<string, Schema>;
};
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Vérifie récursivement que chaque clé d'un corps existe dans le schéma. */
function assertShape(value: unknown, schema: string, path: string) {
  const props = discovery.schemas[schema];
  expect(props, `schéma ${schema} (${path})`).toBeDefined();
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const prop = props[key];
    expect(prop, `champ inconnu ${path}.${key}`).toBeDefined();
    const items = Array.isArray(child) ? child : [child];
    for (const item of items) {
      if (prop.ref && item && typeof item === "object") assertShape(item, prop.ref, `${path}.${key}`);
      if (prop.enum && typeof item === "string") expect(prop.enum, `${path}.${key}`).toContain(item);
    }
  }
}

const creds = { clientId: "cid", clientSecret: "secret-fictif", refreshToken: "1//refresh-fictif", developerToken: null, loginCustomerId: "3333333333" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "request-id": "req-1" } });
const token = () => json({ access_token: "ya29.fictif", expires_in: 3600 });
const client = (responses: Array<Response | Error>) => {
  const fetch = vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>(async () => {
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  return { fetch, rest: createRestClient({ credentials: creds, apiVersion: "v26", customerId: "1111111111", fetch, sleep: async () => {}, random: () => 0 }) };
};
const failure = (code: Record<string, string>, status = 400) =>
  json({ error: { status: "X", details: [{ requestId: "req-9", errors: [{ errorCode: code, message: "m" }] }] } }, status);

describe("routes et champs officiels", () => {
  it("les routes utilisées existent en v26", () => {
    expect(discovery.routes).toContain("POST v26/customers/{customersId}/googleAds:search");
    expect(discovery.routes).toContain("POST v26/customers/{customersId}/googleAds:mutate");
  });

  const range = ["1", "2026-12-07", "2026-12-13"] as const;
  const queries = [
    QUERIES.account(),
    ...[QUERIES.campaign, QUERIES.campaignCriteria, QUERIES.adGroups, QUERIES.ads, QUERIES.keywords].map((q) => q("1")),
    ...[QUERIES.metrics, QUERIES.phoneCalls, QUERIES.metricsByAd, QUERIES.searchTerms].map((q) => q(...range)),
  ];

  it.each(queries)("GAQL: tous les champs existent — %s", (query) => {
    const fields = [...query.matchAll(/(?<![\w.'])([a-z_]+(?:\.[a-z0-9_]+)+)/g)].map((m) => m[1]);
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      let schema = "Services__GoogleAdsRow";
      for (const part of field.split(".")) {
        const prop = discovery.schemas[schema]?.[camel(part)];
        expect(prop, `${field}: ${part} absent de ${schema}`).toBeDefined();
        schema = prop.ref ?? "";
      }
    }
  });

  it("GAQL: refuse les valeurs qui ne sont pas des identifiants ou des dates", () => {
    expect(() => QUERIES.campaign("1 OR 1=1")).toThrow();
    expect(() => QUERIES.metrics("1", "2026-12-07' OR '1", "2026-12-13")).toThrow();
  });

  const c = "customers/1111111111";
  const content = { headlines: ["a", "b", "c"], descriptions: ["d", "e"], path1: "Hino", path2: "195", finalUrl: "https://x.invalid/vehicule/1" };
  const ops: MutationOp[] = [
    { kind: "createAdGroup", ref: "tmp:g", campaignResourceName: `${c}/campaigns/2`, name: "n", status: "PAUSED", marker: "grp-x", finalUrlSuffix: "a=1" },
    { kind: "createKeyword", adGroupRef: "tmp:g", keyword: { text: "hino 195 usagé", matchType: "EXACT" }, status: "PAUSED" },
    { kind: "createNegative", campaignResourceName: `${c}/campaigns/2`, keyword: { text: "offre emploi", matchType: "PHRASE" } },
    { kind: "createAd", adGroupRef: "tmp:g", status: "PAUSED", marker: "ad-1", content },
    { kind: "updateAd", adResourceName: `${c}/ads/5`, content },
    { kind: "updateAdGroup", resourceName: `${c}/adGroups/3`, finalUrlSuffix: "a=2" },
    { kind: "setStatus", target: "campaign", resourceName: `${c}/campaigns/2`, status: "PAUSED" },
    { kind: "setStatus", target: "adGroup", resourceName: `${c}/adGroups/3`, status: "PAUSED" },
    { kind: "setStatus", target: "ad", resourceName: `${c}/adGroupAds/3~5`, status: "ENABLED" },
    { kind: "setStatus", target: "keyword", resourceName: `${c}/adGroupCriteria/3~7`, status: "ENABLED" },
  ];

  it("les corps de mutation ne contiennent que des champs et valeurs connus", () => {
    const body = { mutateOperations: toMutateOperations(ops, "1111111111"), partialFailure: false, validateOnly: true };
    assertShape(body, "Services__MutateGoogleAdsRequest", "body");
  });

  it("les enfants d'un groupe neuf pointent vers son nom temporaire", () => {
    const [group, keyword] = toMutateOperations(ops, "1111111111") as Array<Record<string, { create: Record<string, string> }>>;
    expect(group.adGroupOperation.create.resourceName).toBe(`${c}/adGroups/-1`);
    expect(keyword.adGroupCriterionOperation.create.adGroup).toBe(`${c}/adGroups/-1`);
  });

  it("aucune opération de budget n'est exprimable", () => {
    expect(JSON.stringify(toMutateOperations(ops, "1111111111"))).not.toMatch(/budget|remove/i);
  });

  it("plan et off refusent toute mutation; validate exige validateOnly", () => {
    for (const mode of ["off", "plan"] as const) {
      expect(() => guardMutations([], { mode, allowEnable: true, customerId: "1", campaignResourceName: "x" }, true)).toThrow();
    }
    expect(() => guardMutations([], { mode: "validate", allowEnable: true, customerId: "1", campaignResourceName: "x" }, false)).toThrow(/validateOnly/);
  });
});

describe("client REST", () => {
  it("envoie les en-têtes attendus, sans developer-token inutile, et pagine", async () => {
    const { rest, fetch } = client([token(), json({ results: [{ a: 1 }], nextPageToken: "p2" }), json({ results: [{ a: 2 }] })]);
    expect(await rest.search("SELECT customer.id FROM customer")).toHaveLength(2);
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("https://googleads.googleapis.com/v26/customers/1111111111/googleAds:search");
    expect(init!.headers).toMatchObject({ Authorization: "Bearer ya29.fictif", "login-customer-id": "3333333333" });
    expect(init!.headers).not.toHaveProperty("developer-token");
    expect(JSON.parse(init!.body as string)).not.toHaveProperty("pageSize");
  });

  it("jeton d'accès expiré: renouvelé une fois", async () => {
    const { rest, fetch } = client([token(), failure({ authenticationError: "OAUTH_TOKEN_EXPIRED" }, 401), token(), json({ results: [] })]);
    await rest.search("q");
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("429: reprise après attente, même pour une écriture", async () => {
    const { rest, fetch } = client([token(), failure({ quotaError: "RESOURCE_TEMPORARILY_EXHAUSTED" }, 429), json({})]);
    await rest.mutate({}, false);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("quota journalier (délai très long): pas d'acharnement", async () => {
    const body = { error: { details: [{ errors: [{ errorCode: { quotaError: "RESOURCE_EXHAUSTED" }, details: { quotaErrorDetails: { retryDelay: "3600s" } } }] }] } };
    const { rest, fetch } = client([token(), json(body, 429)]);
    await expect(rest.search("q")).rejects.toMatchObject({ kind: "quota", retryAfterMs: 3_600_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("réponse perdue: une création n'est jamais rejouée, une lecture oui (bornée)", async () => {
    const lost = client([token(), new Error("ECONNRESET")]);
    await expect(lost.rest.mutate({}, false)).rejects.toMatchObject({ kind: "transport" });
    expect(lost.fetch).toHaveBeenCalledTimes(2);

    const read = client([token(), ...Array.from({ length: 4 }, () => new Error("ECONNRESET"))]);
    await expect(read.rest.search("q")).rejects.toMatchObject({ kind: "transport" });
    expect(read.fetch).toHaveBeenCalledTimes(5);
  });

  it("classe validation, politique, accès, quota et panne", () => {
    const kind = (status: number, code: Record<string, string>) => classifyError(status, { error: { details: [{ errors: [{ errorCode: code }] }] } }, null).kind;
    expect(kind(400, { fieldError: "REQUIRED" })).toBe("validation");
    expect(kind(400, { policyViolationError: "POLICY_ERROR" })).toBe("policy");
    expect(kind(400, { policyFindingError: "POLICY_FINDING" })).toBe("policy");
    expect(kind(403, { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" })).toBe("access");
    expect(kind(400, { internalError: "TRANSIENT_ERROR" })).toBe("transient");
    expect(kind(500, {})).toBe("transient");
  });

  it("masque les secrets dans les erreurs et journaux", async () => {
    const out = redact('Authorization: Bearer ya29.abc refresh_token=1//0abcdefghijkl "client_secret":"s3cr3t" ?gclid=XYZ123');
    for (const secret of ["ya29.abc", "1//0abcdefghijkl", "s3cr3t", "XYZ123"]) expect(out).not.toContain(secret);
    const { rest } = client([json({ error: "invalid_grant", error_description: "secret-fictif" }, 400)]);
    await expect(rest.search("q")).rejects.toThrow(/^OAuth 400 invalid_grant$/);
  });
});

describe("lecture de l'état", () => {
  it("convertit les int64 en chaînes et les booléens omis", async () => {
    const answers: Record<string, unknown[]> = {
      "FROM customer": [{ customer: { id: "1111111111", currencyCode: "CAD", timeZone: "America/Toronto" } }],
      "FROM campaign_criterion": [{ campaignCriterion: { type: "LOCATION", location: { geoTargetConstant: "geoTargetConstants/20123" } } }],
      "FROM campaign ": [
        {
          campaign: { id: "2", status: "PAUSED", networkSettings: { targetGoogleSearch: true }, targetSpend: { cpcBidCeilingMicros: "2500000" } },
          campaignBudget: { amountMicros: "9860000", referenceCount: "1", period: "DAILY" },
        },
      ],
    };
    const gateway = createRestGateway(
      { search: async <T,>(q: string) => (Object.entries(answers).find(([k]) => q.includes(k))?.[1] ?? []) as T[], mutate: vi.fn() },
      { customerId: "1111111111", campaignId: "2" },
    );
    const state = await gateway.readObserved();
    expect(state.campaign.budget).toMatchObject({ amountMicros: 9_860_000, referenceCount: 1, explicitlyShared: false });
    expect(state.campaign).toMatchObject({ cpcCeilingMicros: 2_500_000, targetContentNetwork: false, geoTargets: ["geoTargetConstants/20123"] });
  });
});
