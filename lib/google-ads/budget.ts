import { DAILY_BUDGET_MICROS, FRENCH_LANGUAGE, QUEBEC_GEO_TARGET } from "./constants";
import type { ObservedState } from "./types";

export interface CampaignCheck {
  /** Divergences qui bloquent créations et activations. */
  violations: string[];
  /** Risque de dépense non prévue: justifie une pause de sécurité. */
  critical: boolean;
  /** Écarts signalés par courriel, sans jamais bloquer ni mettre en pause. */
  warnings: string[];
}

/** Jours par mois retenus par Google pour le plafond mensuel du budget. */
const DAYS_PER_MONTH = 30.4;

/** Message si le plafond mensuel du worker dépasse ce que le budget quotidien permet. */
export function capWarning(monthlyCapMicros: number): string | null {
  const reachable = DAILY_BUDGET_MICROS * DAYS_PER_MONTH;
  if (monthlyCapMicros <= reachable * 1.05) return null;
  return `plafond mensuel ${(monthlyCapMicros / 1e6).toFixed(2)} CAD, mais le budget quotidien n'en permet que ${(reachable / 1e6).toFixed(2)} CAD: GOOGLE_ADS_MONTHLY_CAP_CAD à revoir`;
}

export function checkCampaign(
  observed: ObservedState,
  expected: { customerId: string; campaignId: string; cpcCeilingMicros: number },
): CampaignCheck {
  const { account, campaign } = observed;
  const violations: string[] = [];
  const warnings: string[] = [];
  let critical = false;
  const bad = (msg: string, isCritical = false) => {
    violations.push(msg);
    critical ||= isCritical;
  };

  if (account.customerId !== expected.customerId) bad("compte client différent de la configuration");
  if (campaign.id !== expected.campaignId) bad("campagne différente de la configuration");
  if (account.currencyCode !== "CAD") bad(`devise du compte ${account.currencyCode}, CAD attendu`, true);

  const budget = campaign.budget;
  if (budget.amountMicros !== DAILY_BUDGET_MICROS) {
    bad(
      `budget quotidien ${(budget.amountMicros / 1e6).toFixed(2)} CAD, ${(DAILY_BUDGET_MICROS / 1e6).toFixed(2)} attendu`,
      budget.amountMicros > DAILY_BUDGET_MICROS,
    );
  }
  if (budget.explicitlyShared || budget.referenceCount > 1) bad("budget partagé avec d'autres campagnes", true);
  if (budget.period !== "DAILY") bad(`période de budget ${budget.period}, DAILY attendu`, true);

  if (campaign.channelType !== "SEARCH") bad(`type de campagne ${campaign.channelType}, SEARCH attendu`, true);
  if (campaign.status === "REMOVED") bad("campagne supprimée");
  if (!campaign.targetGoogleSearch) bad("la recherche Google n'est pas ciblée");
  if (campaign.targetSearchNetwork) bad("partenaires du réseau de recherche activés", true);
  if (campaign.targetContentNetwork) bad("réseau Display activé", true);
  if (campaign.targetPartnerSearchNetwork) bad("réseau de recherche partenaire activé", true);
  if (campaign.geoTargets.length !== 1 || campaign.geoTargets[0] !== QUEBEC_GEO_TARGET) {
    bad(`zone ciblée différente du seul Québec (${campaign.geoTargets.join(", ") || "aucune"})`, true);
  }
  if (campaign.positiveGeoTargetType !== "PRESENCE") {
    bad("ciblage géographique: « présence » attendue (et non l'intérêt)");
  }
  // Langue: jamais bloquante. Le code n'envoie aucun critère de langue (aucune
  // langue = toutes, accepté); le français vient des annonces, mots-clés et pages.
  // Une langue explicite autre que le français est signalée, sans plus.
  if (campaign.languages.some((l) => l !== FRENCH_LANGUAGE)) {
    warnings.push(`langue ciblée autre que le français (${campaign.languages.join(", ")})`);
  }
  if (campaign.biddingStrategyType !== "TARGET_SPEND") {
    bad(`enchères ${campaign.biddingStrategyType}, « maximiser les clics » attendu`, true);
  }
  if (campaign.cpcCeilingMicros !== expected.cpcCeilingMicros) {
    bad(
      "plafond CPC différent de la configuration",
      campaign.cpcCeilingMicros === null || campaign.cpcCeilingMicros > expected.cpcCeilingMicros,
    );
  }
  return { violations, critical, warnings };
}

/** Réglages que l'API ne garantit pas: à vérifier à l'oeil avant activation. */
export const MANUAL_CHECKS = [
  "Aucun ajustement automatique du budget ni application automatique des recommandations.",
  "Extensions « assets créés automatiquement » désactivées.",
  "Marquage automatique (auto-tagging) activé au niveau du compte.",
  "Moyen de paiement et limite de dépenses du compte vérifiés.",
];

/** « 2026-12-14 » dans le fuseau du compte. */
export function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
