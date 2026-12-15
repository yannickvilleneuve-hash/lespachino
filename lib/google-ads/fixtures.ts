import type { CatalogVehicle } from "@/lib/catalog/types";
import type { CatalogReader } from "./catalog-source";
import { loadAdsConfig, type AdsConfig } from "./config";
import { emptyObserved, FakeGateway } from "./fake-gateway";
import type { PageChecker } from "./page-check";
import { MemoryStore } from "./store";
import type { CatalogRecord } from "./types";
import type { Deps } from "./run";

/** Données entièrement FICTIVES, pour la simulation hors ligne et les tests. */

export const FIXTURE_NOW = new Date("2026-12-14T14:00:00.000Z");
export const FIXTURE_CYCLE = "2026-12-14T13:55:00.000Z";

export function fixtureVehicle(over: Partial<CatalogVehicle> & { id: string }): CatalogVehicle {
  return {
    title: "Hino 195 2020 avec Fourgon de 20 pieds",
    description: "Texte LesPAC fictif. Garantie, financement et livraison: jamais recopiés.",
    priceCad: 49_900,
    year: 2020,
    make: "Hino",
    model: "195",
    km: 150_000,
    isNew: false,
    isVehicle: true,
    bodyStyle: "TRUCK",
    exteriorColor: "Blanc",
    transmission: "AUTOMATIC",
    fuelType: "DIESEL",
    photoUrls: ["https://cdn.lespac.com/fictif/1.jpg"],
    ...over,
  };
}

export function fixtureRecord(
  over: Partial<CatalogVehicle> & { id: string },
  meta: Partial<Omit<CatalogRecord, "vehicle">> = {},
): CatalogRecord {
  return {
    vehicle: fixtureVehicle(over),
    status: "online",
    firstSeenAt: "2026-11-01T00:00:00.000Z",
    lastSeenAt: FIXTURE_CYCLE,
    soldAt: null,
    ...meta,
  };
}

/** Deux Hino 195, un Isuzu NPR, et des fiches à écarter. */
export function fixtureRecords(): CatalogRecord[] {
  return [
    fixtureRecord({ id: "900000001" }),
    fixtureRecord({ id: "900000002", title: "Hino 195 2019 avec Fourgon de 18 pieds", year: 2019 }, { firstSeenAt: "2026-11-05T00:00:00.000Z" }),
    fixtureRecord({ id: "900000003", title: "Isuzu NPR 2021", make: "Isuzu", model: "NPR", year: 2021, priceCad: 62_500 }),
    fixtureRecord({ id: "900000004", title: "Ford Transit 2022", make: "Ford", model: "Transit" }),
    fixtureRecord({ id: "900000005", title: "Hino L6 2027 neuf", model: "L6", year: 2027, isNew: true }),
    fixtureRecord({ id: "900000006", title: "Fourgon de 20 pieds seul", isVehicle: false, make: "Autre", model: "" }),
    fixtureRecord({ id: "900000007", title: "Isuzu NRR 2018", make: "Isuzu", model: "NRR", priceCad: null, year: 2018 }),
  ];
}

export interface FixtureCatalog extends CatalogReader {
  records: CatalogRecord[];
  sync: { ran_at: string; ok: boolean; count: number; error: string | null };
}

export function fixtureCatalog(records = fixtureRecords()): FixtureCatalog {
  const catalog: FixtureCatalog = {
    records,
    sync: { ran_at: FIXTURE_CYCLE, ok: true, count: records.length, error: null },
    async readSync() {
      return { ...catalog.sync };
    },
    async readRecords() {
      return structuredClone(catalog.records);
    },
  };
  return catalog;
}

export const FIXTURE_ENV = {
  GOOGLE_ADS_CUSTOMER_ID: "1111111111",
  GOOGLE_ADS_CAMPAIGN_ID: "222222",
  GOOGLE_ADS_REPORT_TO: "rapports@exemple.invalid",
  GOOGLE_ADS_PUBLIC_ORIGIN: "https://feeds.hinochicoutimi.com",
};

export const okPages: PageChecker = async (url) => ({ kind: "ok", finalUrl: url });

export interface FixtureWorld {
  deps: Deps;
  config: AdsConfig;
  gateway: FakeGateway;
  store: MemoryStore;
  catalog: FixtureCatalog;
  clock: { now: Date };
  alerts: Array<{ subject: string; body: string }>;
  pages: Map<string, Awaited<ReturnType<PageChecker>>>;
  /** Avance l'horloge et publie un nouveau cycle complet du catalogue. */
  nextCycle(minutes?: number): void;
}

export function fixtureWorld(env: Record<string, string> = {}): FixtureWorld {
  const config = loadAdsConfig({ ...FIXTURE_ENV, GOOGLE_ADS_MODE: "plan", ...env });
  const gateway = new FakeGateway(emptyObserved({ customerId: config.customerId!, campaignId: config.campaignId! }));
  const store = new MemoryStore();
  const catalog = fixtureCatalog();
  const clock = { now: FIXTURE_NOW };
  const alerts: FixtureWorld["alerts"] = [];
  const pages: FixtureWorld["pages"] = new Map();
  return {
    config,
    gateway,
    store,
    catalog,
    clock,
    alerts,
    pages,
    deps: {
      config,
      now: () => clock.now,
      catalog,
      gateway,
      store,
      checkPage: async (url, id) => pages.get(id) ?? { kind: "ok", finalUrl: url },
      alert: async (subject, body) => {
        alerts.push({ subject, body });
      },
      log: () => {},
    },
    nextCycle(minutes = 30) {
      clock.now = new Date(clock.now.getTime() + minutes * 60_000);
      const stamp = new Date(clock.now.getTime() - 60_000).toISOString();
      catalog.sync = { ...catalog.sync, ran_at: stamp };
      for (const r of catalog.records) if (r.status === "online") r.lastSeenAt = stamp;
    },
  };
}
