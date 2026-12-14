import { localDate } from "./budget";
import { requireTarget, type AdsConfig } from "./config";
import { REPORT_HOUR, REPORT_TIME_ZONE } from "./constants";
import type { AdsGateway, AdsReportData } from "./gateway";
import { GENERIC_PROPOSALS } from "./keywords";
import { redact } from "./redact";
import type { LeadStats, SafetyState, Store } from "./store";
import type { ManagedResource } from "./types";

/** Rapport hebdomadaire: semaine du lundi au dimanche, envoyé le lundi 8 h. */

export interface Week {
  /** « AAAA-MM-JJ » */
  start: string;
  end: string;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** La dernière semaine dont le lundi 8 h suivant (heure de l'Est) est passé. */
export function dueWeek(now: Date): Week {
  const today = localDate(now, REPORT_TIME_ZONE);
  const hour = Number(
    new Intl.DateTimeFormat("en-CA", { timeZone: REPORT_TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).format(now),
  );
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // lundi = 0
  let monday = addDays(today, -weekday);
  if (weekday === 0 && hour < REPORT_HOUR) monday = addDays(monday, -7);
  return { start: addDays(monday, -7), end: addDays(monday, -1) };
}

/** Minuit, heure de l'Est, exprimé en UTC (les changements d'heure ont lieu à 2 h). */
export function torontoMidnight(date: string): string {
  for (const offset of [4, 5]) {
    const candidate = new Date(`${date}T0${offset}:00:00Z`);
    const hour = new Intl.DateTimeFormat("en-CA", { timeZone: REPORT_TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).format(candidate);
    if (hour === "00" && localDate(candidate, REPORT_TIME_ZONE) === date) return candidate.toISOString();
  }
  return `${date}T05:00:00.000Z`;
}

export interface ReportInput {
  week: Week;
  ads: AdsReportData | null;
  leads: LeadStats | null;
  measurementEnabled: boolean;
  resources: ManagedResource[];
  state: SafetyState;
  vehicleLabels: Map<string, string>;
}

export interface Report {
  subject: string;
  text: string;
  html: string;
}

const NA = "indisponible";
const money = (micros: number) => `${(micros / 1e6).toFixed(2)} $`;
const ratio = (n: number, d: number, fmt: (v: number) => string) => (d > 0 ? fmt(n / d) : NA);

export function buildReport(input: ReportInput): Report {
  const { week, ads, leads, state } = input;
  const lines: string[] = [];
  const section = (title: string) => lines.push("", title.toUpperCase());

  // Ratios toujours calculés sur les totaux, jamais moyennés.
  const leadCount = input.measurementEnabled && leads ? leads.leads.length : null;
  section("Résultats de la semaine");
  lines.push(`Dépense: ${ads ? money(ads.week.costMicros) : NA}`);
  lines.push(`Cumul du mois: ${ads ? money(ads.monthCostMicros) : NA}`);
  lines.push(`Impressions: ${ads ? ads.week.impressions : NA}`);
  lines.push(`Clics: ${ads ? ads.week.clicks : NA}`);
  lines.push(`CTR: ${ads ? ratio(ads.week.clicks, ads.week.impressions, (v) => `${(v * 100).toFixed(2)} %`) : NA}`);
  lines.push(`CPC moyen: ${ads ? ratio(ads.week.costMicros, ads.week.clicks, money) : NA}`);
  lines.push(`Demandes attribuées (formulaire, avec consentement): ${leadCount ?? NA}`);
  lines.push(`Coût par demande: ${ads && leadCount !== null ? ratio(ads.week.costMicros, leadCount, money) : NA}`);
  lines.push(`Clics sur le téléphone (pas des appels confirmés): ${input.measurementEnabled && leads ? leads.phoneClicks.length : NA}`);
  lines.push(`Appels mesurés par Google: ${ads?.week.phoneCalls ?? NA}`);
  lines.push(`Conversions selon Google (mesure distincte): ${ads ? ads.week.conversions : NA}`);

  /* Ventilation ------------------------------------------------------ */
  section("Par modèle et par fiche");
  if (!ads) {
    lines.push(NA);
  } else {
    const byAdResource = new Map(input.resources.filter((r) => r.type === "ad").map((r) => [r.resourceName.split("~")[1], r]));
    const leadsByVehicle = new Map<string, number>();
    for (const l of leads?.leads ?? []) leadsByVehicle.set(l.vehicleId, (leadsByVehicle.get(l.vehicleId) ?? 0) + 1);
    const models = new Map<string, { cost: number; clicks: number; impressions: number }>();
    const attributed = new Set<string>();
    let other = 0;
    for (const row of ads.byAd) {
      const m = models.get(row.adGroupName) ?? { cost: 0, clicks: 0, impressions: 0 };
      m.cost += row.costMicros;
      m.clicks += row.clicks;
      m.impressions += row.impressions;
      models.set(row.adGroupName, m);
      const resource = byAdResource.get(row.adResourceName.split("/").pop()!);
      if (!resource?.vehicleId) {
        other += row.costMicros;
        continue;
      }
      attributed.add(resource.vehicleId);
      const label = input.vehicleLabels.get(resource.vehicleId) ?? resource.vehicleId;
      const count = input.measurementEnabled ? String(leadsByVehicle.get(resource.vehicleId) ?? 0) : NA;
      lines.push(`- Fiche ${label}: ${money(row.costMicros)}, ${row.clicks} clics, demandes: ${count}`);
    }
    for (const [name, m] of [...models].sort()) {
      lines.push(`- Modèle ${name}: ${money(m.cost)}, ${m.clicks} clics, ${m.impressions} impressions`);
    }
    const listedCost = ads.byAd.reduce((n, r) => n + r.costMicros, 0);
    const unattributedLeads = [...leadsByVehicle].filter(([id]) => !attributed.has(id)).reduce((n, [, c]) => n + c, 0);
    lines.push(`- Non attribué: ${money(other + Math.max(0, ads.week.costMicros - listedCost))}, demandes: ${input.measurementEnabled ? unattributedLeads : NA}`);
  }

  section("Requêtes coûteuses sans conversion (à examiner, aucune exclusion automatique)");
  const costly = ads?.searchTerms.filter((t) => t.conversions === 0 && t.costMicros > 0).slice(0, 10);
  lines.push(...(costly === undefined ? [NA] : costly.length ? costly.map((t) => `- « ${t.term} »: ${money(t.costMicros)}, ${t.clicks} clics`) : ["aucune"]));

  section("Refus Google");
  lines.push(...(ads ? (ads.disapprovals.length ? ads.disapprovals.map((d) => `- ${d.adResourceName}: ${d.topics.join(", ")}`) : ["aucun"]) : [NA]));

  section("Annonces suspendues");
  lines.push(...(state.lastRun?.paused.length ? state.lastRun.paused.map((p) => `- ${p}`) : ["aucune"]));

  section("Fiches exclues");
  lines.push(...(state.lastRun?.exclusions.length ? state.lastRun.exclusions.map((e) => `- ${input.vehicleLabels.get(e.vehicleId) ?? e.vehicleId}: ${e.reason}`) : ["aucune"]));

  section("Synchronisation");
  lines.push(`Dernière synchronisation fiable: ${state.lastRun?.lastReliableSync ?? NA}`);

  section("Actions recommandées");
  const actions: string[] = [];
  if (state.safetyPause) actions.push(`Campagne arrêtée par sécurité (${state.safetyPause.reason}): vérifier la cause, puis pnpm ads:resume.`);
  if (!ads) actions.push("Statistiques Google indisponibles: vérifier l'accès à l'API.");
  if (ads?.disapprovals.length) actions.push("Examiner les refus dans Google Ads; ne pas contourner la politique.");
  if (costly?.length) actions.push("Examiner les requêtes coûteuses avant d'ajouter une exclusion.");
  if (!input.measurementEnabled) actions.push("Mesure désactivée: les demandes et clics téléphoniques ne sont pas attribués.");
  lines.push(...(actions.length ? actions.map((a) => `- ${a}`) : ["aucune"]));
  lines.push("", `Requêtes génériques à envisager plus tard (page filtrée requise): ${GENERIC_PROPOSALS.join("; ")}.`);
  lines.push("Les coûts Google sont retardés et la dépense d'une journée peut dépasser la moyenne.");

  const text = [`Google Ads — semaine du ${week.start} au ${week.end}`, ...lines].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return {
    subject: `Google Ads — semaine du ${week.start} au ${week.end}`,
    text,
    html: `<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">${esc(text)}</pre>`,
  };
}

export interface ReportDeps {
  config: AdsConfig;
  now: () => Date;
  gateway: AdsGateway;
  store: Store;
  vehicleLabels: () => Promise<Map<string, string>>;
  measurementEnabled: boolean;
  send: (to: string, report: Report) => Promise<void>;
  log: (line: string) => void;
}

export async function composeReport(deps: ReportDeps): Promise<{ week: Week; report: Report }> {
  const target = requireTarget(deps.config);
  const scope = { accountId: target.customerId, campaignId: target.campaignId };
  const week = dueWeek(deps.now());
  const safely = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      deps.log(`[google-ads] rapport: ${what} indisponible: ${redact((err as Error).message)}`);
      return null;
    }
  };
  const report = buildReport({
    week,
    ads: await safely("statistiques", () => deps.gateway.readReport({ from: week.start, to: week.end, monthFrom: `${week.end.slice(0, 7)}-01` })),
    leads: await safely("demandes", () => deps.store.leadStats(torontoMidnight(week.start), torontoMidnight(addDays(week.end, 1)))),
    measurementEnabled: deps.measurementEnabled,
    resources: (await safely("ressources", () => deps.store.listResources(scope))) ?? [],
    state: await deps.store.loadState(scope),
    vehicleLabels: (await safely("catalogue", deps.vehicleLabels)) ?? new Map(),
  });
  return { week, report };
}

/**
 * Envoie une fois par compte, campagne et semaine. La réservation précède
 * l'envoi: au pire un rapport manque après un arrêt brutal, jamais deux.
 * Après une panne, le prochain passage rattrape la semaine due.
 */
export async function sendWeeklyReport(deps: ReportDeps): Promise<"sent" | "already" | "no-recipient" | "failed"> {
  const to = deps.config.reportTo;
  if (!to) return "no-recipient";
  const target = requireTarget(deps.config);
  const scope = { accountId: target.customerId, campaignId: target.campaignId };
  const week = dueWeek(deps.now());
  if (!(await deps.store.claimReport(scope, week.start, deps.now()))) return "already";
  try {
    const { report } = await composeReport(deps);
    await deps.send(to, report);
  } catch (err) {
    await deps.store.releaseReport(scope, week.start);
    deps.log(`[google-ads] rapport non envoyé: ${redact((err as Error).message)}`);
    return "failed";
  }
  await deps.store.markReportSent(scope, week.start, deps.now());
  return "sent";
}
