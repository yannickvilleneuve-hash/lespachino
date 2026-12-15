// @vitest-environment node
/** Défauts trouvés en revue: chacun reproduit ici avant d'être corrigé. */
import { describe, expect, it, vi } from "vitest";
import { pauseCampaign } from "@/lib/google-ads/emergency";
import { fixtureRecord, fixtureWorld, type FixtureWorld } from "@/lib/google-ads/fixtures";
import { AdsError } from "@/lib/google-ads/gateway";
import { runGoogleAds } from "@/lib/google-ads/run";
import { main } from "@/worker/google-ads";

const LIVE = { GOOGLE_ADS_MODE: "live", GOOGLE_ADS_ALLOW_ENABLE: "true" };
const A = "900000001";
const B = "900000002";
const NPR = "900000003";

async function pilot(env: Record<string, string> = {}): Promise<FixtureWorld> {
  const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", ...LIVE, ...env });
  await runGoogleAds(w.deps, "activate");
  w.gateway.state.campaign.status = "ENABLED";
  return w;
}
const sync = async (w: FixtureWorld, minutes = 30) => {
  w.nextCycle(minutes);
  return runGoogleAds(w.deps, "sync");
};
const adsOf = (w: FixtureWorld, id: string) => w.gateway.state.ads.filter((a) => a.marker!.endsWith(`-${id}`));
const ad = (w: FixtureWorld, id: string) => adsOf(w, id)[0];
const record = (w: FixtureWorld, id: string) => w.catalog.records.find((r) => r.vehicle.id === id)!;
function sell(w: FixtureWorld, ...ids: string[]) {
  for (const id of ids) {
    record(w, id).status = "sold";
    record(w, id).soldAt = w.catalog.sync.ran_at;
    w.pages.set(id, { kind: "withdrawn", detail: "retirée" });
  }
}
const scope = { accountId: "1111111111", campaignId: "222222" };

describe("notre propre écriture, réponse perdue", () => {
  it("n'est pas prise pour une pause manuelle: le camion peut revenir", async () => {
    const w = await pilot();
    sell(w, A);
    w.gateway.failNext = { error: new AdsError("transport", "perdue"), applied: true };
    await sync(w);
    await sync(w);
    record(w, A).status = "online";
    record(w, A).soldAt = null;
    w.pages.delete(A);
    await sync(w);
    expect(ad(w, A).status).toBe("ENABLED");
  });

  it("une pause jamais appliquée ne masque pas une vraie pause manuelle ensuite", async () => {
    const w = await pilot();
    sell(w, A);
    w.gateway.failNext = { error: new AdsError("transport", "jamais partie"), applied: false };
    await sync(w);
    record(w, A).status = "online";
    record(w, A).soldAt = null;
    w.pages.delete(A);
    await sync(w);
    ad(w, A).status = "PAUSED";
    await sync(w);
    await sync(w);
    expect(ad(w, A).status).toBe("PAUSED");
  });

  it("n'est pas prise pour un texte modifié à la main", async () => {
    const w = await pilot({ GOOGLE_ADS_PRICE_IN_ADS: "true" });
    record(w, A).vehicle.priceCad = 45_000;
    w.gateway.failNext = { error: new AdsError("transport", "perdue"), applied: true };
    await sync(w);
    record(w, A).vehicle.priceCad = 44_000;
    const r = await sync(w);
    expect(r.plan!.conflicts).toEqual([]);
    expect(ad(w, A).content.headlines).toContain("Prix : 44 000 $");
  });
});

describe("prix affiché périmé", () => {
  it("mise à jour refusée deux fois: l'annonce n'est pas réactivée entre-temps", async () => {
    const w = await pilot({ GOOGLE_ADS_PRICE_IN_ADS: "true" });
    record(w, A).vehicle.priceCad = 45_000;
    const mutate = w.gateway.mutate.bind(w.gateway);
    w.gateway.mutate = async (ops, o) => {
      if (ops.some((x) => x.kind === "updateAd")) throw new AdsError("validation", "refus");
      return mutate(ops, o);
    };
    await sync(w);
    await sync(w);
    expect(ad(w, A).status).toBe("PAUSED");
  });

  it("texte modifié à la main puis prix changé: suspendue, pas réécrite", async () => {
    const w = await pilot({ GOOGLE_ADS_PRICE_IN_ADS: "true" });
    ad(w, A).content.headlines[0] = "Texte écrit à la main";
    record(w, A).vehicle.priceCad = 45_000;
    await sync(w);
    expect(ad(w, A).status).toBe("PAUSED");
    expect(ad(w, A).content.headlines[0]).toBe("Texte écrit à la main");
  });
});

describe("destinations retirées pendant un gel du catalogue", () => {
  it("un retrait en masse confirmé par les fiches cesse après le délai maximal", async () => {
    const w = await pilot();
    w.catalog.sync.ok = false;
    for (const id of [A, B, NPR]) w.pages.set(id, { kind: "withdrawn", detail: "HTTP 404" });
    expect((await sync(w)).applied).toEqual([]);
    await sync(w, 150);
    expect(w.gateway.state.ads.every((a) => a.status === "PAUSED")).toBe(true);
  });
});

describe("arrêt d'urgence pendant un passage", () => {
  it("le blocage de reprise n'est pas effacé et rien n'est activé", async () => {
    const w = await pilot();
    w.catalog.records.push(fixtureRecord({ id: "900000031", title: "Isuzu NQR 2020", make: "Isuzu", model: "NQR" }));
    let paused = false;
    const check = w.deps.checkPage;
    w.deps.checkPage = async (url, id) => {
      if (!paused) {
        paused = true;
        await pauseCampaign({ config: w.config, gateway: w.gateway, store: w.store, now: () => w.clock.now, log: () => {} });
      }
      return check(url, id);
    };
    await sync(w);
    expect((await w.store.loadState(scope)).safetyPause?.reason).toBe("manual_command");
    expect(ad(w, "900000031")?.status ?? "PAUSED").toBe("PAUSED");
  });
});

describe("modèle corrigé sur LesPAC", () => {
  it("le camion change de groupe au lieu de disparaître", async () => {
    const w = await pilot();
    record(w, A).vehicle.title = "Hino 258 2020";
    record(w, A).vehicle.model = "258";
    await sync(w);
    await sync(w);
    const enabled = adsOf(w, A).filter((a) => a.status === "ENABLED");
    expect(enabled).toHaveLength(1);
    const group = w.gateway.state.adGroups.find((g) => g.resourceName === enabled[0].adGroupResourceName)!;
    expect(group.marker).toBe("grp-hino-258");
    expect(group.status).toBe("ENABLED");
  });
});

describe("places occupées", () => {
  it("une annonce suspendue à la main libère sa place pour le camion suivant", async () => {
    const w = await pilot();
    w.catalog.records.push(fixtureRecord({ id: "900000011" }), fixtureRecord({ id: "900000012" }, { firstSeenAt: "2026-12-02T00:00:00.000Z" }));
    await sync(w);
    ad(w, A).status = "PAUSED";
    await sync(w);
    await sync(w);
    expect(ad(w, "900000012")?.status).toBe("ENABLED");
    expect(ad(w, A).status).toBe("PAUSED");
  });
});

describe("stage ne contourne pas le mode configuré", () => {
  it.each(["plan", "validate", "pause"])("mode %s: aucune écriture", async (mode) => {
    vi.stubEnv("GOOGLE_ADS_MODE", mode);
    vi.stubEnv("GOOGLE_ADS_CUSTOMER_ID", "1111111111");
    vi.stubEnv("GOOGLE_ADS_CAMPAIGN_ID", "222222");
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await main(["stage", "--confirm-campaign", "222222"])).toBe(1);
    expect(out.mock.calls.join(" ")).toContain("stage exige");
    out.mockRestore();
    vi.unstubAllEnvs();
  });
});

describe("les commandes respectent le mode configuré", () => {
  const run = async (mode: string, argv: string[]) => {
    for (const [k, v] of Object.entries({
      GOOGLE_ADS_MODE: mode,
      GOOGLE_ADS_ALLOW_ENABLE: "true",
      GOOGLE_ADS_CUSTOMER_ID: "1111111111",
      GOOGLE_ADS_CAMPAIGN_ID: "222222",
      GOOGLE_ADS_CLIENT_ID: "fictif",
      GOOGLE_ADS_CLIENT_SECRET: "fictif",
      GOOGLE_ADS_REFRESH_TOKEN: "fictif",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_SERVICE_ROLE_KEY: "fictif",
    })) vi.stubEnv(k, v);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("réseau interdit"));
    const code = await main([...argv, "--confirm-campaign", "222222"]);
    const text = out.mock.calls.join(" ");
    const calls = network.mock.calls.length;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    return { code, text, calls };
  };

  it.each(["plan", "validate", "stage", "pause"])("activate en mode %s: rien", async (mode) => {
    const r = await run(mode, ["activate"]);
    expect(r).toMatchObject({ code: 1, calls: 0 });
  });

  it.each(["plan", "validate"])("sync en mode %s: rien", async (mode) => {
    const r = await run(mode, ["sync", "--once"]);
    expect(r.calls).toBe(0);
    expect(r.text).toContain("aucune écriture");
  });

  it("resume en mode off: aucune communication", async () => {
    expect(await run("off", ["resume"])).toMatchObject({ code: 1, calls: 0 });
  });
});

describe("bail, doutes et pannes", () => {
  it("des fiches lentes ne font pas expirer le verrou", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.catalog.records.push(...Array.from({ length: 30 }, (_, i) => fixtureRecord({ id: `9100000${String(i).padStart(2, "0")}` })));
    w.deps.checkPage = async (url) => {
      w.clock.now = new Date(w.clock.now.getTime() + 15_000);
      return { kind: "ok", finalUrl: url };
    };
    const r = await runGoogleAds(w.deps, "stage");
    expect(r.errors).toEqual([]);
    expect(w.gateway.state.ads.length).toBeGreaterThan(0);
  });

  it("fiche douteuse: alerte, et un catalogue illisible ne remet pas le délai à zéro", async () => {
    const w = await pilot();
    w.pages.set(A, { kind: "uncertain", detail: "HTTP 503" });
    await sync(w);
    expect(w.alerts.filter((a) => a.subject.includes("douteuse"))).toHaveLength(1);
    w.nextCycle(20 * 60);
    record(w, B).lastSeenAt = new Date(w.clock.now.getTime() + 3_600_000).toISOString();
    await runGoogleAds(w.deps, "sync");
    await sync(w, 5 * 60);
    expect(ad(w, A).status).toBe("PAUSED");
  });

  it("une seule mauvaise lecture après un long arrêt du processus n'arrête pas la campagne", async () => {
    const w = await pilot();
    w.nextCycle(30 * 60);
    record(w, A).lastSeenAt = new Date(w.clock.now.getTime() + 3_600_000).toISOString();
    await runGoogleAds(w.deps, "sync");
    expect(w.gateway.state.campaign.status).toBe("ENABLED");
  });

  it("pause de sécurité: mémorisée et signalée même si la relecture échoue", async () => {
    const w = await pilot();
    w.gateway.cost = 290_000_000;
    const read = w.gateway.readObserved.bind(w.gateway);
    w.gateway.readObserved = async () => {
      if (w.gateway.state.campaign.status === "PAUSED") throw new AdsError("transport", "coupure");
      return read();
    };
    await sync(w).catch(() => undefined);
    expect((await w.store.loadState(scope)).safetyPause?.reason).toBe("spend");
    expect(w.alerts.some((a) => a.subject.includes("suspendue par sécurité"))).toBe(true);
  });
});
