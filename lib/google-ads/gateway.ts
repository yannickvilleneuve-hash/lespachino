import type { AdsMode } from "./config";
import type { AdContent, Keyword, ObservedState, RemoteStatus } from "./types";

/**
 * L'interface Google Ads que le module consomme. Volontairement pauvre: aucune
 * opération sur le budget, aucune suppression, et la campagne ne peut qu'être
 * mise en pause.
 */

export type MutationOp =
  | { kind: "createAdGroup"; ref: string; campaignResourceName: string; name: string; status: RemoteStatus; marker: string; finalUrlSuffix: string }
  | { kind: "createKeyword"; adGroupRef: string; keyword: Keyword; status: RemoteStatus }
  | { kind: "createNegative"; campaignResourceName: string; keyword: Keyword }
  | { kind: "createAd"; adGroupRef: string; status: RemoteStatus; marker: string; content: AdContent }
  | { kind: "updateAd"; adResourceName: string; content: AdContent }
  | { kind: "updateAdGroup"; resourceName: string; finalUrlSuffix: string }
  | { kind: "setStatus"; target: "campaign" | "adGroup" | "ad" | "keyword"; resourceName: string; status: RemoteStatus };

export interface MutationResult {
  /** Un par opération, dans l'ordre. Vide en validation. */
  resourceNames: string[];
  requestId: string | null;
}

export interface CampaignMetrics {
  costMicros: number;
  impressions: number;
  clicks: number;
  conversions: number;
  /** Null quand le suivi d'appels Google n'est pas disponible. */
  phoneCalls: number | null;
}

export interface AdsReportData {
  week: CampaignMetrics;
  monthCostMicros: number;
  byAd: Array<CampaignMetrics & { adGroupName: string; adResourceName: string }>;
  searchTerms: Array<{ term: string; costMicros: number; clicks: number; conversions: number }>;
  disapprovals: Array<{ adResourceName: string; topics: string[] }>;
}

export interface AdsGateway {
  readObserved(): Promise<ObservedState>;
  /** Coût de la campagne entre deux dates « AAAA-MM-JJ » incluses, fuseau du compte. */
  readCost(from: string, to: string): Promise<number>;
  readReport(range: { from: string; to: string; monthFrom: string }): Promise<AdsReportData>;
  /** Atomique: tout passe ou rien. */
  mutate(ops: MutationOp[], options: { validateOnly: boolean }): Promise<MutationResult>;
}

export type AdsErrorKind = "validation" | "policy" | "access" | "auth" | "quota" | "transient" | "transport";

export class AdsError extends Error {
  constructor(
    readonly kind: AdsErrorKind,
    message: string,
    readonly requestId: string | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "AdsError";
  }

  /** Vrai quand on ignore si Google a appliqué l'écriture. */
  get outcomeUnknown(): boolean {
    return this.kind === "transport" || this.kind === "transient";
  }
}

export interface WritePolicy {
  mode: AdsMode;
  allowEnable: boolean;
  customerId: string;
  campaignResourceName: string;
}

export class GuardError extends Error {}

/**
 * Dernier rempart avant Google. Indépendant du planificateur: même un plan
 * fautif ne peut ni activer en `stage`, ni écrire en `plan`, ni toucher un autre
 * compte, ni faire autre chose que suspendre la campagne.
 */
export function guardMutations(ops: MutationOp[], policy: WritePolicy, validateOnly: boolean): void {
  const refuse = (why: string) => {
    throw new GuardError(`mutation refusée (mode ${policy.mode}): ${why}`);
  };
  const { mode } = policy;
  if (mode === "off" || mode === "plan") refuse("aucune mutation dans ce mode");
  if (mode === "validate" && !validateOnly) refuse("validateOnly obligatoire");

  const prefix = `customers/${policy.customerId}/`;
  const owned = (name: string) => {
    if (!name.startsWith(prefix)) refuse("ressource d'un autre compte");
  };

  for (const op of ops) {
    if (mode === "pause" && !(op.kind === "setStatus" && op.target === "campaign")) {
      refuse("seule la pause de la campagne est permise");
    }
    if (op.kind === "setStatus") {
      owned(op.resourceName);
      if (op.status === "REMOVED") refuse("aucune suppression");
      if (op.target === "campaign" && (op.status !== "PAUSED" || op.resourceName !== policy.campaignResourceName)) {
        refuse("la campagne ne peut qu'être mise en pause, et seulement celle configurée");
      }
    }
    if ((op.kind === "createAdGroup" || op.kind === "createNegative") && op.campaignResourceName !== policy.campaignResourceName) {
      refuse("campagne non autorisée");
    }
    if (op.kind === "updateAd") owned(op.adResourceName);
    if (op.kind === "updateAdGroup") owned(op.resourceName);
    if ((op.kind === "createKeyword" || op.kind === "createAd") && !op.adGroupRef.startsWith("tmp:")) owned(op.adGroupRef);

    const enables = "status" in op && op.status === "ENABLED";
    // La validation à blanc n'écrit rien: elle peut vérifier une activation.
    if (enables && !validateOnly) {
      if (mode !== "live") refuse("activation permise en mode live seulement");
      if (!policy.allowEnable) refuse("activation interdite sans GOOGLE_ADS_ALLOW_ENABLE=true");
    }
  }
}
