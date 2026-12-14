/**
 * La fiche publique est-elle réellement servie? Une fiche retirée répond 200:
 * seul le marqueur `data-vehicle-status` (app/vehicule/[id]/page.tsx) tranche.
 */

export type PageResult =
  | { kind: "ok"; finalUrl: string }
  /** Retrait avéré: 404, 410 ou marqueur « sold ». */
  | { kind: "withdrawn"; detail: string }
  /** Panne ou refus passager: on ne conclut rien. */
  | { kind: "uncertain"; detail: string }
  /** Destination inutilisable: redirection ou contenu hors règles. */
  | { kind: "invalid"; detail: string };

export type PageChecker = (url: string, vehicleId: string) => Promise<PageResult>;

const MAX_REDIRECTS = 3;

export interface PageCheckDeps {
  allowedOrigin: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Ne suit que les redirections qui restent sur l'origine publique configurée:
 * Google exige le même domaine dans tout un groupe d'annonces.
 */
export function createPageChecker(deps: PageCheckDeps): PageChecker {
  const doFetch = deps.fetch ?? fetch;
  return async (url, vehicleId) => {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let target: URL;
      try {
        target = new URL(current);
      } catch {
        return { kind: "invalid", detail: "URL illisible" };
      }
      if (target.origin !== deps.allowedOrigin) {
        return { kind: "invalid", detail: `origine non autorisée: ${target.origin}` };
      }

      let res: Response;
      try {
        res = await doFetch(target.href, {
          redirect: "manual",
          signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
          headers: { "user-agent": "pacman-google-ads-check" },
        });
      } catch (err) {
        return { kind: "uncertain", detail: `réseau: ${(err as Error).name}` };
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return { kind: "invalid", detail: "redirection sans destination" };
        current = new URL(location, target).href;
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        return { kind: "withdrawn", detail: `HTTP ${res.status}` };
      }
      if (res.status !== 200) return { kind: "uncertain", detail: `HTTP ${res.status}` };

      let html: string;
      try {
        html = await res.text();
      } catch {
        return { kind: "uncertain", detail: "réponse interrompue" };
      }
      const id = html.match(/data-vehicle-id="([^"]*)"/)?.[1];
      const status = html.match(/data-vehicle-status="([^"]*)"/)?.[1];
      if (!id || !status) return { kind: "uncertain", detail: "marqueur de fiche absent" };
      if (id !== vehicleId) return { kind: "invalid", detail: "la page affiche un autre véhicule" };
      if (status !== "online") return { kind: "withdrawn", detail: "fiche marquée retirée" };
      return { kind: "ok", finalUrl: target.href };
    }
    return { kind: "invalid", detail: "trop de redirections" };
  };
}
