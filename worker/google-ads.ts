/**
 * worker/google-ads.ts — commandes et boucle de la campagne Google Ads.
 *
 * Processus indépendant du bot Facebook et du catalogue. Désactivé par défaut
 * (GOOGLE_ADS_MODE=off).
 *
 *   plan [--fixture|--real] [--json] [--second-pass]
 *   validate
 *   stage --confirm-campaign <id>
 *   sync --once --confirm-campaign <id>
 *   activate --confirm-campaign <id>
 *   resume --confirm-campaign <id>
 *   pause --confirm-campaign <id>
 *   report --preview [--fixture] | report --send --confirm-campaign <id>
 *   loop
 */
import { staleThresholdSec } from "@/lib/catalog/read";
import type { CatalogVehicle } from "@/lib/catalog/types";
import { sendGraphEmail } from "@/lib/graph/mail";
import { supabaseCatalogReader } from "@/lib/google-ads/catalog-source";
import { loadAdsConfig, requireCredentials, requireTarget, type AdsConfig } from "@/lib/google-ads/config";
import { fixtureWorld } from "@/lib/google-ads/fixtures";
import type { AdsGateway } from "@/lib/google-ads/gateway";
import { measurementConfig } from "@/lib/google-ads/measurement";
import { createPageChecker } from "@/lib/google-ads/page-check";
import { pauseCampaign, resumeCampaign } from "@/lib/google-ads/emergency";
import { redact } from "@/lib/google-ads/redact";
import { renderResult } from "@/lib/google-ads/render";
import { composeReport, sendWeeklyReport, type ReportDeps } from "@/lib/google-ads/report";
import { createRestClient } from "@/lib/google-ads/rest-client";
import { createRestGateway } from "@/lib/google-ads/rest-gateway";
import { runGoogleAds, type Deps, type Intent, type RunResult } from "@/lib/google-ads/run";
import { supabaseStore } from "@/lib/google-ads/supabase-store";
import { createAdminClient } from "@/lib/supabase/admin";

const log = (line: string) => console.log(line);

function restGateway(cfg: AdsConfig): AdsGateway {
  const target = requireTarget(cfg);
  return createRestGateway(
    createRestClient({ credentials: requireCredentials(cfg), apiVersion: cfg.apiVersion, customerId: target.customerId }),
    target,
  );
}

function realDeps(cfg: AdsConfig): Deps {
  const supabase = createAdminClient();
  return {
    config: cfg,
    now: () => new Date(),
    catalog: supabaseCatalogReader(supabase),
    gateway: restGateway(cfg),
    store: supabaseStore(supabase),
    checkPage: createPageChecker({ allowedOrigin: cfg.publicOrigin }),
    alert: async (subject, body) => {
      if (!cfg.reportTo) throw new Error("GOOGLE_ADS_REPORT_TO absent");
      const esc = body.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      await sendGraphEmail({ to: cfg.reportTo, subject: `[Google Ads] ${subject}`, html: `<pre>${esc}</pre>` });
    },
    log,
  };
}

function reportDeps(cfg: AdsConfig, deps: Deps): ReportDeps {
  return {
    config: cfg,
    now: deps.now,
    gateway: deps.gateway,
    store: deps.store,
    measurementEnabled: measurementConfig() !== null,
    vehicleLabels: async () =>
      new Map(
        (await deps.catalog.readRecords()).map(({ vehicle }: { vehicle: CatalogVehicle }) => [
          vehicle.id,
          `${vehicle.make} ${vehicle.model} ${vehicle.year ?? ""} (${vehicle.id})`,
        ]),
      ),
    send: (to, report) => sendGraphEmail({ to, subject: report.subject, html: report.html }),
    log,
  };
}

/** Les commandes qui écrivent refusent toute cible ambiguë. */
function confirmTarget(cfg: AdsConfig, args: string[]): void {
  const { campaignId } = requireTarget(cfg);
  const given = args[args.indexOf("--confirm-campaign") + 1];
  if (!args.includes("--confirm-campaign") || given !== campaignId) {
    throw new Error(`ajouter --confirm-campaign ${campaignId} (la valeur de GOOGLE_ADS_CAMPAIGN_ID)`);
  }
}

function print(result: RunResult, json: boolean) {
  log(json ? JSON.stringify({ status: result.status, message: result.message, plan: result.plan, errors: result.errors }, null, 2) : renderResult(result));
}

async function fixturePlan(args: string[]) {
  const json = args.includes("--json");
  if (!args.includes("--second-pass")) {
    print(await runGoogleAds(fixtureWorld().deps, "plan"), json);
    return;
  }
  // Applique le premier plan à un Google Ads SIMULÉ, puis recalcule.
  const world = fixtureWorld({ GOOGLE_ADS_MODE: "stage" });
  const first = await runGoogleAds(world.deps, "stage");
  log(`Premier passage (simulé): ${first.applied.length} opération(s) appliquée(s).`);
  world.nextCycle();
  print(await runGoogleAds(world.deps, "plan"), json);
}

async function cycle(cfg: AdsConfig, deps: Deps) {
  const result = await runGoogleAds(deps, "sync");
  log(`[google-ads] ${new Date().toISOString()} ${result.status}: ${result.message}; erreurs=${result.errors.length}`);
  for (const e of result.errors) log(`[google-ads] ${e.operationId} [${e.kind}] ${e.message}`);
  const retention = Number(process.env.GOOGLE_ADS_RETENTION_DAYS) || 180;
  await deps.store.purgeMeasurement(new Date(Date.now() - retention * 86_400_000).toISOString());
}

async function loop(cfg: AdsConfig) {
  const stop = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => stop.abort());
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      stop.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  const active = cfg.mode === "stage" || cfg.mode === "live";
  log(`[google-ads] démarré — mode=${cfg.mode} intervalle=${cfg.intervalSec}s catalogue périmé après ${staleThresholdSec()}s`);
  if (!active && cfg.mode !== "pause") log("[google-ads] mode sans écriture: le processus reste au repos.");
  const deps = active ? realDeps(cfg) : null;
  while (!stop.signal.aborted) {
    const started = Date.now();
    if (cfg.mode === "pause") {
      // Arrêt d'urgence configuré: vérifié à chaque passage.
      try {
        await emergencyStop(cfg);
      } catch (err) {
        log(`[google-ads] PAUSE IMPOSSIBLE, suspendre à la main: ${redact((err as Error).message)}`);
      }
    }
    if (deps) {
      try {
        await cycle(cfg, deps);
      } catch (err) {
        log(`[google-ads] passage en échec: ${redact((err as Error).message)}`);
        const key = `cycle:${new Date().toISOString().slice(0, 10)}`;
        try {
          if (await deps.store.claimAlert(key, new Date())) await deps.alert("Passage en échec", redact((err as Error).message));
        } catch {
          await deps.store.releaseAlert(key).catch(() => undefined);
        }
      }
      // Séparé: un rapport en échec ne rejoue aucune mutation.
      try {
        const outcome = await sendWeeklyReport(reportDeps(cfg, deps));
        if (outcome === "sent" || outcome === "failed") log(`[google-ads] rapport: ${outcome}`);
      } catch (err) {
        log(`[google-ads] rapport: ${redact((err as Error).message)}`);
      }
    }
    await sleep(Math.max(1000, cfg.intervalSec * 1000 - (Date.now() - started)));
  }
  log("[google-ads] arrêté proprement.");
}

async function emergencyStop(cfg: AdsConfig): Promise<boolean> {
  const supabase = createAdminClient();
  const outcome = await pauseCampaign({ config: cfg, gateway: restGateway(cfg), store: supabaseStore(supabase), now: () => new Date(), log });
  log(outcome.message);
  return outcome.confirmed;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command === "plan" && !args.includes("--real")) {
    await fixturePlan(args);
    return 0;
  }
  if (command === "report" && args.includes("--preview") && args.includes("--fixture")) {
    const { fixtureReport } = await import("@/lib/google-ads/fixture-report");
    log((await fixtureReport()).text);
    return 0;
  }

  const cfg = loadAdsConfig(process.env);
  switch (command) {
    case "plan": {
      // Lecture réelle sur option explicite; aucune écriture, aucun courriel.
      const result = await runGoogleAds({ ...realDeps(cfg), alert: async () => {} }, "plan");
      print(result, args.includes("--json"));
      return result.status === "ok" ? 0 : 1;
    }
    case "validate": {
      const result = await runGoogleAds(realDeps({ ...cfg }), "validate");
      print(result, args.includes("--json"));
      return result.errors.length ? 1 : 0;
    }
    case "stage":
    case "sync":
    case "activate": {
      if (command === "sync" && !args.includes("--once")) throw new Error("sync exige --once (sinon: loop)");
      if (command === "sync" && cfg.mode === "pause") {
        confirmTarget(cfg, args);
        return (await emergencyStop(cfg)) ? 0 : 1;
      }
      if (cfg.mode === "off") {
        log("GOOGLE_ADS_MODE=off: rien à faire.");
        return command === "sync" ? 0 : 1;
      }
      if (command === "stage" && cfg.mode !== "stage" && cfg.mode !== "live") {
        log(`stage exige GOOGLE_ADS_MODE=stage ou live (actuel: ${cfg.mode}): aucune écriture.`);
        return 1;
      }
      confirmTarget(cfg, args);
      const intent: Intent = command;
      const result = await runGoogleAds(realDeps(command === "stage" ? { ...cfg, mode: "stage" } : cfg), intent);
      print(result, args.includes("--json"));
      return result.status === "ok" || result.status === "blocked" ? 0 : 1;
    }
    case "pause": {
      // Arrêt d'urgence: fonctionne quel que soit le mode configuré.
      confirmTarget(cfg, args);
      return (await emergencyStop(cfg)) ? 0 : 1;
    }
    case "resume": {
      if (cfg.mode === "off") {
        log("GOOGLE_ADS_MODE=off: aucune communication Google.");
        return 1;
      }
      confirmTarget(cfg, args);
      const supabase = createAdminClient();
      const outcome = await resumeCampaign({ config: cfg, gateway: restGateway(cfg), store: supabaseStore(supabase), now: () => new Date(), log });
      log(outcome.message);
      return outcome.ok ? 0 : 1;
    }
    case "report": {
      if (cfg.mode === "off") {
        log("GOOGLE_ADS_MODE=off: aucune communication Google.");
        return 0;
      }
      const deps = reportDeps(cfg, realDeps(cfg));
      if (args.includes("--preview")) {
        log((await composeReport(deps)).report.text);
        return 0;
      }
      if (!args.includes("--send") || (cfg.mode !== "stage" && cfg.mode !== "live")) {
        throw new Error("report: --preview, ou --send en mode stage/live");
      }
      confirmTarget(cfg, args);
      const outcome = await sendWeeklyReport(deps);
      log(`rapport: ${outcome}`);
      return outcome === "failed" || outcome === "no-recipient" ? 1 : 0;
    }
    case "loop":
      await loop(cfg);
      return 0;
    default:
      log("commandes: plan, validate, stage, sync, activate, resume, pause, report, loop");
      return 2;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(redact(err instanceof Error ? err.message : String(err)));
      process.exitCode = 1;
    },
  );
}
