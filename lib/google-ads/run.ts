import { randomUUID } from "node:crypto";
import { staleThresholdSec } from "@/lib/catalog/read";
import { capWarning, checkCampaign, localDate, MANUAL_CHECKS } from "./budget";
import { readSnapshot, type CatalogReader } from "./catalog-source";
import { requireTarget, type AdsConfig } from "./config";
import {
  CONFIRMED_GONE_MAX_HOLD_MS,
  MASS_DROP_RATIO,
  PAGE_CONCURRENCY,
  SPEND_ALERT_RATIO,
  SPEND_PAUSE_RATIO,
  UNCERTAIN_HOLD_MS,
} from "./constants";
import { adKeyOf, buildDesiredState, evaluateAll, type VehicleVerdict } from "./desired";
import { AdsError, GuardError, guardMutations, type AdsGateway, type MutationOp, type WritePolicy } from "./gateway";
import { buildGenericContent, GENERIC_PAGE_ID, genericUrl, isUsedBoxTruck } from "./generic";
import { assessHealth } from "./health";
import type { PageChecker, PageResult } from "./page-check";
import { buildPlan, sortOperations, type PauseCause } from "./plan";
import { redact } from "./redact";
import type { JournalEntry, RunRecord, SafetyState, Scope, Store } from "./store";
import type { ManagedResource, ObservedState, Plan, PlanOperation } from "./types";

export type Intent = "plan" | "validate" | "stage" | "sync" | "activate";

export interface Deps {
  config: AdsConfig;
  now: () => Date;
  catalog: CatalogReader;
  gateway: AdsGateway;
  store: Store;
  checkPage: PageChecker;
  alert: (subject: string, body: string) => Promise<void>;
  log: (line: string) => void;
}

export interface RunResult {
  status: "skipped" | "ok" | "partial" | "blocked" | "failed";
  message: string;
  plan: Plan | null;
  verdicts: VehicleVerdict[];
  applied: string[];
  errors: Array<{ operationId: string; kind: string; message: string }>;
  manualChecks: string[];
  validation: { validated: string[]; notValidatable: string[] } | null;
}

const LEASE = "google-ads-sync";
const LEASE_TTL_MS = 5 * 60_000;

const result = (status: RunResult["status"], message: string, extra: Partial<RunResult> = {}): RunResult => ({
  status,
  message,
  plan: null,
  verdicts: [],
  applied: [],
  errors: [],
  manualChecks: MANUAL_CHECKS,
  validation: null,
  ...extra,
});

/** Ce que le mode configuré autorise réellement pour cette intention. */
function effectiveIntent(cfg: AdsConfig, intent: Intent): { writes: boolean; refusal: string | null } {
  if (intent === "plan") return { writes: false, refusal: null };
  if (intent === "validate") return { writes: false, refusal: null };
  if (cfg.mode !== "stage" && cfg.mode !== "live") {
    return { writes: false, refusal: `GOOGLE_ADS_MODE=${cfg.mode}: aucune écriture` };
  }
  if (intent === "activate" && (cfg.mode !== "live" || !cfg.allowEnable)) {
    return { writes: false, refusal: "l'activation exige GOOGLE_ADS_MODE=live et GOOGLE_ADS_ALLOW_ENABLE=true" };
  }
  return { writes: true, refusal: null };
}

export async function runGoogleAds(deps: Deps, intent: Intent): Promise<RunResult> {
  const { config: cfg, store } = deps;
  // Vrai aussi pour `plan`: en mode off, rien n'est lu chez Google.
  if (cfg.mode === "off") return result("skipped", "GOOGLE_ADS_MODE=off: aucune communication Google");
  const { writes, refusal } = effectiveIntent(cfg, intent);
  if (refusal) return result("skipped", refusal);
  if (intent === "sync" && cfg.mode === "stage") intent = "stage";

  const target = requireTarget(cfg);
  const scope: Scope = { accountId: target.customerId, campaignId: target.campaignId };
  const owner = randomUUID();
  if (writes && !(await store.acquireLease(LEASE, owner, LEASE_TTL_MS, deps.now()))) {
    return result("skipped", "un autre passage détient le verrou");
  }
  try {
    return await execute(deps, intent, scope, owner, writes);
  } finally {
    if (writes) await store.releaseLease(LEASE, owner);
  }
}

async function execute(deps: Deps, intent: Intent, scope: Scope, owner: string, writes: boolean): Promise<RunResult> {
  const { config: cfg, store, gateway } = deps;
  const now = deps.now();
  const iso = now.toISOString();
  const runId = randomUUID();

  const state = await store.loadState(scope);
  const managed = await store.listResources(scope);
  const journal = await store.listOperations(scope);
  const snapshot = await readSnapshot(deps.catalog, now, staleThresholdSec());
  const observed = await gateway.readObserved();

  // Identité d'abord: aucune décision sur le mauvais compte.
  const check = checkCampaign(observed, { ...scope, customerId: scope.accountId, cpcCeilingMicros: cfg.cpcCeilingMicros });
  if (observed.account.customerId !== scope.accountId || observed.campaign.id !== scope.campaignId) {
    if (writes) await alertOnce(deps, `identity:${scope.accountId}:${scope.campaignId}`, "Cible Google Ads incorrecte", check.violations.join("\n"));
    return result("blocked", `cible incorrecte: ${check.violations.join("; ")}`);
  }

  const health = assessHealth(snapshot, state.health, now);
  const month = localDate(now, observed.account.timeZone).slice(0, 7);
  const cost = await gateway.readCost(`${month}-01`, localDate(now, observed.account.timeZone));
  const spendRatio = cost / cfg.monthlyCapMicros;

  /* Décisions de sécurité ------------------------------------------- */
  const alerts: Array<[string, string, string]> = [];
  if (health.blocked) {
    alerts.push([health.state.incidentId!, "Catalogue non fiable: publicité gelée", `${health.reason}. Aucune création, modification, réactivation ni retrait en masse.`]);
  }
  if (spendRatio >= SPEND_ALERT_RATIO) {
    alerts.push([`spend80:${scope.campaignId}:${month}`, "Dépense Google Ads à 80 %", `${(cost / 1e6).toFixed(2)} CAD sur ${(cfg.monthlyCapMicros / 1e6).toFixed(2)} CAD (coûts retardés).`]);
  }
  if (check.violations.length > 0) {
    alerts.push([`config:${scope.campaignId}:${check.violations.join("|")}`, "Campagne Google Ads non conforme", check.violations.join("\n")]);
  }

  const softWarnings = [...check.warnings, capWarning(cfg.monthlyCapMicros)].filter((w): w is string => w !== null);
  if (softWarnings.length > 0) {
    alerts.push([`warn:${scope.campaignId}:${softWarnings.join("|")}`, "Google Ads: réglage à revoir", softWarnings.join("\n")]);
  }

  let pauseReason: "outage" | "spend" | "budget" | null = null;
  if (spendRatio >= SPEND_PAUSE_RATIO) pauseReason = "spend";
  else if (check.critical) pauseReason = "budget";
  else if (health.prolonged) pauseReason = "outage";

  const nextState: SafetyState = { ...state, health: health.state };
  if (pauseReason && writes && cfg.mode === "live") {
    nextState.safetyPause ??= { reason: pauseReason, at: iso, month: pauseReason === "spend" ? month : null };
  }

  /* Fiches publiques ------------------------------------------------ */
  const managedAds = new Map(managed.filter((m) => m.type === "ad").map((m) => [m.vehicleId, m]));
  const verdicts = evaluateAll(snapshot.records, {
    makes: cfg.makes,
    now,
    dealerName: cfg.dealerName,
    city: cfg.city,
    publicOrigin: cfg.publicOrigin,
    priceInAds: cfg.priceInAds,
  });
  const toCheck = verdicts.filter(
    (v) => (v.evaluation.eligible && v.content) || managedAds.has(v.record.vehicle.id),
  );
  // Par petits paquets, en renouvelant le bail: un site lent ne doit pas faire
  // perdre le droit d'écrire les pauses.
  for (let i = 0; i < toCheck.length; i += PAGE_CONCURRENCY) {
    await Promise.all(
      toCheck.slice(i, i + PAGE_CONCURRENCY).map(async (v) => {
        const id = v.record.vehicle.id;
        v.page = await deps.checkPage(`${cfg.publicOrigin}/vehicule/${encodeURIComponent(id)}`, id);
      }),
    );
    if (writes) await store.renewLease(LEASE, owner, LEASE_TTL_MS, deps.now());
  }

  // Groupe « camions cube »: vérifié s'il a du stock ou s'il existe déjà.
  const boxInStock = cfg.genericGroup && snapshot.records.some((r) => r.status === "online" && isUsedBoxTruck(r.vehicle));
  let genericPage: PageResult | null = null;
  if (boxInStock || managedAds.has(GENERIC_PAGE_ID)) {
    genericPage = await deps.checkPage(genericUrl(cfg.publicOrigin), GENERIC_PAGE_ID);
  }

  // Catalogue illisible: on ne sait rien, les délais déjà ouverts continuent.
  const doubts: Record<string, string> = snapshot.records.length === 0 ? { ...state.doubts } : {};
  const goneSince: Record<string, string> = snapshot.records.length === 0 ? { ...state.goneSince } : {};
  for (const v of verdicts) {
    const id = v.record.vehicle.id;
    const doubtful = v.page?.kind === "uncertain" || (!v.evaluation.eligible && v.evaluation.category === "incomplete");
    if (doubtful && managedAds.has(id)) {
      doubts[id] = state.doubts[id] ?? iso;
      alerts.push([`doubt:${id}:${doubts[id]}`, "Fiche douteuse", `Véhicule ${id}: ${v.page?.kind === "uncertain" ? v.page.detail : "fiche incomplète"}. Annonce conservée au plus ${cfg.maxDoubtHours} h.`]);
    }
    const unavailable = v.page?.kind === "withdrawn" || v.page?.kind === "invalid";
    if (unavailable && managedAds.has(id)) goneSince[id] = state.goneSince[id] ?? iso;
  }
  nextState.doubts = doubts;
  nextState.goneSince = goneSince;

  const byId = new Map(verdicts.map((v) => [v.record.vehicle.id, v]));
  const pauseCause = (vehicleId: string, key: string): PauseCause | null => {
    if (vehicleId === GENERIC_PAGE_ID) {
      if (snapshot.records.length > 0 && !boxInStock) return { reason: "vehicle_withdrawn", detail: "plus aucun camion cube usagé en ligne" };
      if (genericPage?.kind === "withdrawn" || genericPage?.kind === "invalid") {
        return { reason: "destination_unavailable", detail: `page filtrée indisponible (${genericPage.detail})` };
      }
      // Panne passagère de la page ou catalogue illisible: on garde.
      return null;
    }
    const v = byId.get(vehicleId);
    if (!v) return { reason: "vehicle_withdrawn", detail: "annonce absente du catalogue" };
    if (v.record.status === "sold") return { reason: "vehicle_withdrawn", detail: "annonce retirée de LesPAC" };
    if (v.page?.kind === "withdrawn") return { reason: "destination_unavailable", detail: `fiche indisponible (${v.page.detail})` };
    if (v.page?.kind === "invalid") return { reason: "destination_unavailable", detail: `destination refusée (${v.page.detail})` };
    if (!v.evaluation.eligible && v.evaluation.category === "excluded") return { reason: "not_eligible", detail: v.evaluation.reason };
    if (doubts[vehicleId]) {
      const hours = (now.getTime() - Date.parse(doubts[vehicleId])) / 3_600_000;
      if (hours < cfg.maxDoubtHours) return null;
      return { reason: "destination_unavailable", detail: `fiche douteuse depuis plus de ${cfg.maxDoubtHours} h` };
    }
    if (!v.content) return { reason: "not_eligible", detail: "annonce conforme impossible à composer" };
    if (v.evaluation.eligible && key !== adKeyOf(v.evaluation.candidate.familyKey, vehicleId)) {
      return { reason: "not_eligible", detail: "modèle corrigé sur LesPAC" };
    }
    return { reason: "capacity", detail: "plus de place dans le groupe" };
  };

  const occupiedSlots = new Map<string, number>();
  const heldKeys = new Set<string>();
  for (const prior of managed.filter((m) => m.type === "ad")) {
    const ad = observed.ads.find((a) => a.resourceName === prior.resourceName);
    const handPaused = ad?.status === "PAUSED" && (prior.manualHold || prior.appliedStatus === "ENABLED");
    const refused = ad?.status === "PAUSED" && ad.approvalStatus === "DISAPPROVED";
    if (!ad || ad.status === "REMOVED" || handPaused || refused) heldKeys.add(prior.key);
    if (ad?.status !== "ENABLED" || !prior.vehicleId || !doubts[prior.vehicleId]) continue;
    const group = managed.find((m) => m.type === "ad_group" && m.resourceName === ad.adGroupResourceName);
    if (group && !pauseCause(prior.vehicleId, prior.key)) occupiedSlots.set(group.key, (occupiedSlots.get(group.key) ?? 0) + 1);
  }

  const enabledKeys = new Set(
    managed
      .filter((m) => m.type === "ad" && observed.ads.some((a) => a.resourceName === m.resourceName && a.status === "ENABLED"))
      .map((m) => m.key),
  );
  const desired = buildDesiredState({
    verdicts,
    enabledKeys,
    occupiedSlots,
    heldKeys,
    generic: boxInStock
      ? {
          content: buildGenericContent({ dealerName: cfg.dealerName, city: cfg.city, publicOrigin: cfg.publicOrigin, priceInAds: false }),
          page: genericPage,
        }
      : null,
    inheritedSuffix: observed.campaign.finalUrlSuffix ?? observed.account.finalUrlSuffix,
  });

  /* Journal: ce qui est de nous, ce qui reste à réconcilier ---------- */
  const journaledKeys = new Set(journal.filter((j) => j.status !== "failed").map((j) => `${j.type}:${j.key}`));
  const uncertainKeys = new Set(
    journal
      .filter((j) => (j.status === "uncertain" || j.status === "pending") && now.getTime() - Date.parse(j.at) < UNCERTAIN_HOLD_MS)
      .map((j) => `${j.type}:${j.key}`),
  );

  const statusIntents = new Map<string, { status: "ENABLED" | "PAUSED"; at: string }>();
  const writtenHashes = new Set<string>();
  for (const j of journal) {
    if (j.status === "failed") continue;
    if (j.contentHash) writtenHashes.add(j.contentHash);
    const action = j.operationId.split(":")[0];
    if (action === "pause" || action === "enable") {
      statusIntents.set(`${j.type}:${j.key}`, { status: action === "pause" ? "PAUSED" : "ENABLED", at: j.at });
    }
  }

  const activate =
    intent === "activate" ||
    (cfg.mode === "live" && cfg.allowEnable && state.pilotActivatedAt !== null);

  const { plan, records } = buildPlan({
    desired,
    observed,
    managed,
    campaignResourceName: observed.campaign.resourceName,
    activate,
    pauseCause,
    uncertainKeys,
    journaledKeys,
    statusIntents,
    writtenHashes,
  });

  /* Blocages -------------------------------------------------------- */
  const block = (predicate: (op: PlanOperation) => boolean, reason: string) => {
    const kept: PlanOperation[] = [];
    for (const op of plan.operations) {
      if (predicate(op)) plan.blocked.push({ operation: op, reason });
      else kept.push(op);
    }
    plan.operations = kept;
  };

  if (health.blocked) {
    // Retraits en masse suspendus; une fiche isolée AVÉRÉE retirée cesse quand
    // même de recevoir des clics.
    const gone = plan.operations.filter(
      (op) => op.action === "pause" && op.type === "ad" && byId.get(op.vehicleId ?? "")?.page?.kind === "withdrawn",
    );
    const isolated = gone.length <= Math.max(1, Math.ceil(enabledKeys.size * MASS_DROP_RATIO) - 1);
    // En masse, on attend; mais une destination retirée depuis trop longtemps
    // ne doit plus recevoir de clics, gel ou pas.
    const overdue = (op: PlanOperation) =>
      op.action === "pause" && op.type === "ad" &&
      now.getTime() - Date.parse(goneSince[op.vehicleId ?? ""] ?? iso) >= CONFIRMED_GONE_MAX_HOLD_MS;
    const allowed = new Set([...(isolated ? gone : []), ...plan.operations.filter(overdue)].map((op) => op.id));
    block((op) => !allowed.has(op.id), health.reason!);
  }
  if (check.violations.length > 0) block((op) => op.action === "create" || op.action === "enable", "campagne non conforme");
  if (nextState.safetyPause) block((op) => op.action === "create" || op.action === "enable", `arrêt de sécurité (${nextState.safetyPause.reason}): reprise explicite requise`);
  if (managed.length === 0 && observed.adGroups.some((g) => g.status !== "REMOVED" && !g.marker)) {
    block(() => true, "la campagne n'est pas dédiée (elle contient des groupes non gérés)");
  }
  if (intent === "activate" && observed.campaign.status !== "PAUSED" && !state.pilotActivatedAt) {
    block((op) => op.action === "enable" || op.status === "ENABLED", "la première activation exige une campagne en pause");
  }
  // Un prix affiché périmé qu'on ne peut pas corriger: suspendre l'annonce.
  if (cfg.priceInAds && !health.blocked) {
    for (const { operation } of plan.blocked) {
      if (operation.type !== "ad" || operation.action !== "update") continue;
      const ad = observed.ads.find((a) => a.adResourceName === operation.adResourceName);
      if (ad?.status === "ENABLED") plan.operations.push(pricePause(operation, ad.resourceName));
    }
  }

  // Jamais réactiver une annonce dont la correction n'a pas passé.
  const stuck = new Set(plan.blocked.filter((b) => b.operation.action === "update").map((b) => b.operation.key));
  block((op) => op.action === "enable" && op.type === "ad" && stuck.has(op.key), "correction de l'annonce en attente");

  const nowDay = iso.slice(0, 10);
  const usedToday = state.opsDay.date === nowDay ? state.opsDay.count : 0;
  const budgetLeft = Math.max(0, Math.min(cfg.maxOpsPerRun, cfg.maxOpsPerDay - usedToday));
  // Les pauses passent toujours: elles sont la protection.
  let counted = 0;
  const deferred = new Set<string>();
  for (const op of sortOperations(plan.operations)) {
    if (op.action === "pause") continue;
    if (++counted > budgetLeft) deferred.add(op.id);
  }
  block((op) => deferred.has(op.id), "limite de mutations atteinte: reporté au prochain passage");
  const late = new Set(plan.blocked.filter((b) => b.operation.action === "update").map((b) => b.operation.key));
  block((op) => op.action === "enable" && op.type === "ad" && late.has(op.key), "correction de l'annonce en attente");
  plan.operations = sortOperations(plan.operations);

  const campaignPause =
    cfg.mode === "live" && nextState.safetyPause !== null && observed.campaign.status === "ENABLED";

  const base = { plan, verdicts };
  if (intent === "plan") return result("ok", "simulation: aucune mutation", base);

  const policy: WritePolicy = {
    mode: intent === "validate" ? "validate" : cfg.mode,
    allowEnable: cfg.allowEnable,
    customerId: scope.accountId,
    campaignResourceName: observed.campaign.resourceName,
  };
  const units = buildUnits(plan.operations, observed);

  if (!writes) {
    const validated: string[] = [];
    const notValidatable: string[] = [];
    const errors: RunResult["errors"] = [];
    for (const unit of units) {
      try {
        guardMutations(unit.mutations, policy, true);
        await gateway.mutate(unit.mutations, { validateOnly: true });
        validated.push(...unit.operations.map((o) => o.id));
      } catch (err) {
        errors.push(describe(unit.operations[0].id, err));
      }
    }
    for (const b of plan.blocked) notValidatable.push(`${b.operation.id} (${b.reason})`);
    return result(errors.length ? "partial" : "ok", "validation à blanc: aucune écriture", {
      ...base,
      errors,
      validation: { validated, notValidatable },
    });
  }

  /* Écritures ------------------------------------------------------- */
  const run: RunRecord = {
    id: runId,
    mode: cfg.mode,
    cycleId: snapshot.cycleId,
    startedAt: iso,
    finishedAt: null,
    status: "running",
    counts: {},
    plan: { operations: plan.operations.map(({ id, reason }) => ({ id, reason })), blocked: plan.blocked.length, conflicts: plan.conflicts },
    error: null,
  };
  await store.saveRun(scope, run);
  const rows = new Map(records.map((r) => [`${r.type}:${r.key}`, r]));
  for (const row of rows.values()) await store.saveResource(row);

  const applied: string[] = [];
  const errors: RunResult["errors"] = [];
  let mutationCount = 0;

  if (campaignPause) {
    const pause: MutationOp = { kind: "setStatus", target: "campaign", resourceName: observed.campaign.resourceName, status: "PAUSED" };
    try {
      guardMutations([pause], policy, false);
      // Mémorisé AVANT: une panne juste après ne doit pas effacer le blocage.
      await store.saveState(scope, { ...state, safetyPause: nextState.safetyPause });
      await gateway.mutate([pause], { validateOnly: false });
      applied.push("pause:campaign");
      await alertOnce(deps, `safety:${nextState.safetyPause!.reason}:${nextState.safetyPause!.at}`, "Campagne Google Ads suspendue par sécurité", `Motif: ${nextState.safetyPause!.reason}. Vérifier dans Google Ads que la campagne est en pause.`);
      if ((await gateway.readObserved()).campaign.status !== "PAUSED") {
        alerts.push([`safety-unconfirmed:${iso.slice(0, 13)}`, "URGENT: pause non confirmée", "Suspendre la campagne à la main dans Google Ads."]);
      }
    } catch (err) {
      errors.push(describe("pause:campaign", err));
      alerts.push([`safety-failed:${iso.slice(0, 13)}`, "URGENT: pause Google Ads impossible", "Suspendre la campagne à la main dans Google Ads."]);
    }
  }

  const phases = [units.filter((u) => u.pause), units.filter((u) => !u.pause)];
  let lost = false;
  const failedUpdates = new Set<string>();
  for (const [index, phase] of phases.entries()) {
    if (phase.length === 0 || lost) continue;
    // Revérification juste avant chaque lot: identité et budget ont pu changer.
    const fresh = await gateway.readObserved();
    const again = checkCampaign(fresh, { customerId: scope.accountId, campaignId: scope.campaignId, cpcCeilingMicros: cfg.cpcCeilingMicros });
    if (fresh.account.customerId !== scope.accountId || fresh.campaign.id !== scope.campaignId) break;
    if (index === 1 && again.violations.length > 0) {
      for (const u of phase) {
        errors.push({ operationId: u.operations[0].id, kind: "guard", message: "campagne devenue non conforme" });
      }
      continue;
    }
    for (const unit of phase) {
      if (!(await store.renewLease(LEASE, owner, LEASE_TTL_MS, deps.now()))) {
        errors.push({ operationId: unit.operations[0].id, kind: "lease", message: "verrou perdu: arrêt des écritures" });
        lost = true;
        break;
      }
      const enabling = unit.operations.some((o) => o.action === "enable" || o.status === "ENABLED");
      if (unit.operations.some((o) => o.action === "enable" && o.type === "ad" && failedUpdates.has(o.key))) continue;
      // `ads:pause` a pu passer pendant ce passage.
      if (enabling && (await store.loadState(scope)).safetyPause) continue;
      const at = deps.now().toISOString();
      const entries: JournalEntry[] = unit.operations.map((o) => ({
        id: randomUUID(), runId, operationId: o.id, type: o.type, key: o.key, status: "pending", contentHash: o.contentHash ?? null, error: null, requestId: null, at,
      }));
      let sent = false;
      try {
        guardMutations(unit.mutations, policy, false);
        for (const e of entries) await store.saveOperation(scope, e);
        sent = true;
        mutationCount += unit.mutations.length;
        const res = await gateway.mutate(unit.mutations, { validateOnly: false });
        for (const e of entries) await store.saveOperation(scope, { ...e, status: "confirmed", requestId: res.requestId });
        for (const [i, o] of unit.operations.entries()) {
          await persist(store, scope, rows, o, res.resourceNames[i] ?? o.resourceName!, at);
          applied.push(o.id);
        }
      } catch (err) {
        const failure = describe(unit.operations[0].id, err);
        errors.push(failure);
        for (const o of unit.operations) if (o.action === "update") failedUpdates.add(o.key);
        if (sent) {
          const unknown = !(err instanceof AdsError) || err.outcomeUnknown;
          for (const e of entries) {
            await store.saveOperation(scope, {
              ...e,
              status: unknown ? "uncertain" : "failed",
              error: failure.message,
              requestId: err instanceof AdsError ? err.requestId : null,
            }).catch(() => undefined);
          }
        }
        if (err instanceof AdsError && (err.kind === "quota" || err.kind === "auth" || err.kind === "access")) {
          lost = true;
          alerts.push([`${err.kind}:${nowDay}`, `Google Ads: erreur de ${err.kind === "quota" ? "quota" : "accès"}`, failure.message]);
          break;
        }
        if (err instanceof AdsError && err.kind === "policy") {
          alerts.push([`policy:${unit.operations[0].id}`, "Google Ads: refus de politique", failure.message]);
        }
        // Prix périmé qu'on n'a pas pu corriger: suspendre.
        const op = unit.operations[0];
        if (cfg.priceInAds && op.type === "ad" && op.action === "update" && !unit.pause) {
          const ad = fresh.ads.find((a) => a.adResourceName === op.adResourceName);
          if (ad?.status === "ENABLED") {
            const pause = pricePause(op, ad.resourceName);
            try {
              const m: MutationOp = { kind: "setStatus", target: "ad", resourceName: ad.resourceName, status: "PAUSED" };
              guardMutations([m], policy, false);
              await gateway.mutate([m], { validateOnly: false });
              await persist(store, scope, rows, pause, ad.resourceName, at);
              applied.push(pause.id);
            } catch (pauseError) {
              errors.push(describe(pause.id, pauseError));
            }
          }
        }
      }
    }
  }

  const activationBlocked = plan.blocked.some((b) => b.operation.action === "enable" || b.operation.status === "ENABLED");
  if (intent === "activate" && errors.length === 0 && !activationBlocked && !health.blocked) {
    nextState.pilotActivatedAt ??= iso;
  }
  nextState.opsDay = { date: nowDay, count: usedToday + mutationCount };
  nextState.lastRun = {
    at: iso,
    lastReliableSync: health.blocked ? (state.lastRun?.lastReliableSync ?? null) : snapshot.cycleId,
    exclusions: [...plan.exclusions, ...plan.queued].map((e) => ({ vehicleId: e.vehicleId, reason: e.reason })),
    paused: [...rows.values()].filter((r) => r.type === "ad" && r.observedStatus === "PAUSED" && r.pauseReason).map((r) => `${r.vehicleId}: ${r.pauseReason}`),
  };
  // `ads:pause` ou `ads:resume` ont pu écrire pendant ce passage: leur décision
  // prime, sauf si ce passage vient de poser son propre arrêt.
  const latest = await store.loadState(scope);
  const raisedHere = state.safetyPause === null && nextState.safetyPause !== null;
  if (!raisedHere) nextState.safetyPause = latest.safetyPause;
  await store.saveState(scope, nextState);
  for (const [key, subject, body] of alerts) await alertOnce(deps, key, subject, body);

  run.finishedAt = deps.now().toISOString();
  run.status = errors.length ? (applied.length ? "partial" : "failed") : plan.blocked.length ? "blocked" : "ok";
  run.counts = { applied: applied.length, errors: errors.length, blocked: plan.blocked.length, conflicts: plan.conflicts.length };
  run.error = errors.length ? errors.map((e) => `${e.operationId}: ${e.message}`).join("; ").slice(0, 500) : null;
  await store.saveRun(scope, run);

  return result(run.status, `${applied.length} opération(s) appliquée(s)`, { ...base, applied, errors });
}

function pricePause(op: PlanOperation, resourceName: string): PlanOperation {
  return { id: `pause:ad:${op.key}`, action: "pause", type: "ad", key: op.key, vehicleId: op.vehicleId, groupKey: op.groupKey, status: "PAUSED", resourceName, pauseReason: "price_stale", reason: "prix affiché périmé" };
}

function describe(operationId: string, err: unknown) {
  const kind = err instanceof AdsError ? err.kind : err instanceof GuardError ? "guard" : "internal";
  return { operationId, kind, message: redact(err instanceof Error ? err.message : String(err)) };
}

async function alertOnce(deps: Deps, key: string, subject: string, body: string) {
  if (!(await deps.store.claimAlert(key, deps.now()))) return;
  try {
    await deps.alert(subject, body);
  } catch (err) {
    await deps.store.releaseAlert(key);
    deps.log(`[google-ads] alerte non envoyée: ${redact((err as Error).message)}`);
  }
}

interface Unit {
  /** Opérations du plan, alignées une à une sur `mutations`. */
  operations: PlanOperation[];
  mutations: MutationOp[];
  pause: boolean;
}

/**
 * Lots atomiques. Un groupe neuf part avec ses mots-clés et ses annonces dans la
 * même requête: aucun orphelin sans marqueur, et `validateOnly` couvre le tout.
 */
export function buildUnits(operations: PlanOperation[], observed: ObservedState): Unit[] {
  const units: Unit[] = [];
  const newGroups = new Map<string, Unit>();
  const groups = new Map<string, string>();

  for (const op of operations) {
    if (op.action === "create" && op.type === "ad_group") {
      const unit: Unit = {
        pause: false,
        operations: [op],
        mutations: [{
          kind: "createAdGroup", ref: `tmp:${op.key}`, campaignResourceName: observed.campaign.resourceName,
          name: op.group!.name, status: op.status!, marker: op.key, finalUrlSuffix: op.group!.finalUrlSuffix,
        }],
      };
      newGroups.set(op.key, unit);
      units.push(unit);
    }
  }

  for (const op of operations) {
    if (op.action === "create" && op.type === "ad_group") continue;
    const parent = op.groupKey ? newGroups.get(op.groupKey) : undefined;
    const adGroupRef = parent ? `tmp:${op.groupKey}` : (op.resourceName ?? groups.get(op.groupKey ?? "") ?? "");
    let mutation: MutationOp;
    if (op.action === "create" && op.type === "keyword") {
      mutation = { kind: "createKeyword", adGroupRef, keyword: op.keyword!, status: op.status! };
    } else if (op.action === "create" && op.type === "ad") {
      mutation = { kind: "createAd", adGroupRef, status: op.status!, marker: op.key, content: op.content! };
    } else if (op.action === "create") {
      mutation = { kind: "createNegative", campaignResourceName: observed.campaign.resourceName, keyword: op.keyword! };
    } else if (op.action === "update" && op.type === "ad") {
      mutation = { kind: "updateAd", adResourceName: op.adResourceName!, content: op.content! };
    } else if (op.action === "update") {
      mutation = { kind: "updateAdGroup", resourceName: op.resourceName!, finalUrlSuffix: op.group!.finalUrlSuffix };
    } else {
      const target = op.type === "ad_group" ? "adGroup" : op.type === "ad" ? "ad" : "keyword";
      mutation = { kind: "setStatus", target, resourceName: op.resourceName!, status: op.status! };
    }
    if (parent) {
      parent.operations.push(op);
      parent.mutations.push(mutation);
    } else {
      units.push({ operations: [op], mutations: [mutation], pause: op.action === "pause" });
    }
  }
  return units;
}

async function persist(
  store: Store,
  scope: Scope,
  rows: Map<string, ManagedResource>,
  op: PlanOperation,
  resourceName: string,
  at: string,
) {
  const key = `${op.type}:${op.key}`;
  const prior = rows.get(key);
  const status = op.status ?? prior?.appliedStatus ?? "PAUSED";
  const row: ManagedResource = {
    accountId: scope.accountId,
    campaignId: scope.campaignId,
    type: op.type,
    key: op.key,
    vehicleId: op.vehicleId ?? prior?.vehicleId ?? null,
    resourceName: op.action === "update" ? (prior?.resourceName ?? resourceName) : resourceName,
    contentHash: op.contentHash ?? prior?.contentHash ?? null,
    appliedStatus: status,
    observedStatus: status,
    pauseReason: op.action === "pause" ? (op.pauseReason ?? null) : op.action === "enable" ? null : (prior?.pauseReason ?? null),
    manualHold: prior?.manualHold ?? false,
    lastOperationAt: at,
  };
  rows.set(key, row);
  await store.saveResource(row);
}
