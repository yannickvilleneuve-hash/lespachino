import { fixtureWorld } from "./fixtures";
import { composeReport, type Report } from "./report";
import { runGoogleAds } from "./run";

/** Rapport hebdomadaire entièrement fictif (aucun accès externe). */
export async function fixtureReport(): Promise<Report> {
  const world = fixtureWorld({ GOOGLE_ADS_MODE: "stage" });
  await runGoogleAds(world.deps, "stage");
  const ads = world.gateway.state.ads;
  const groups = new Map(world.gateway.state.adGroups.map((g) => [g.resourceName, g.name]));
  const metrics = (clicks: number) => ({
    costMicros: clicks * 1_850_000,
    impressions: clicks * 24,
    clicks,
    conversions: 0,
    phoneCalls: null,
  });
  const byAd = ads.map((a, i) => ({
    ...metrics(12 - i * 4),
    adGroupName: groups.get(a.adGroupResourceName)!,
    adResourceName: a.adResourceName,
  }));
  world.gateway.reportData = {
    week: metrics(byAd.reduce((n, r) => n + r.clicks, 0)),
    monthCostMicros: 92_500_000,
    byAd,
    searchTerms: [{ term: "camion cube 20 pieds (fictif)", costMicros: 7_400_000, clicks: 4, conversions: 0 }],
    disapprovals: [],
  };
  world.store.stats = {
    leads: [{ vehicleId: "900000001" }, { vehicleId: "900000003" }],
    phoneClicks: [{ vehicleId: "900000001" }],
  };
  return (
    await composeReport({
      config: world.config,
      now: world.deps.now,
      gateway: world.gateway,
      store: world.store,
      measurementEnabled: true,
      vehicleLabels: async () => new Map(world.catalog.records.map((r) => [r.vehicle.id, `${r.vehicle.make} ${r.vehicle.model} ${r.vehicle.year} (fictif ${r.vehicle.id})`])),
      send: async () => {},
      log: () => {},
    })
  ).report;
}
