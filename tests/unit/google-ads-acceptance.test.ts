// @vitest-environment node
/**
 * Critères d'acceptation 1 à 7 et 10 de la mission. Tout est simulé: aucune
 * requête réseau, aucune base, aucun courriel.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadAdsConfig } from "@/lib/google-ads/config";
import { resumeCampaign, pauseCampaign } from "@/lib/google-ads/emergency";
import { FIXTURE_ENV, fixtureRecord, fixtureWorld, type FixtureWorld } from "@/lib/google-ads/fixtures";
import { AdsError, guardMutations, type MutationOp } from "@/lib/google-ads/gateway";
import { negativeBlocks } from "@/lib/google-ads/keywords";
import { createPageChecker } from "@/lib/google-ads/page-check";
import { renderResult } from "@/lib/google-ads/render";
import { runGoogleAds } from "@/lib/google-ads/run";
import { adLength, buildAdContent } from "@/lib/google-ads/text";
import { main } from "@/worker/google-ads";

const LIVE = { GOOGLE_ADS_MODE: "live", GOOGLE_ADS_ALLOW_ENABLE: "true" };
const HINO_A = "900000001";
const HINO_B = "900000002";
const NPR = "900000003";

/** Campagne préparée puis activée; la campagne parente est activée « à la main ». */
async function pilot(env: Record<string, string> = {}): Promise<FixtureWorld> {
  const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", ...LIVE, ...env });
  expect((await runGoogleAds(w.deps, "activate")).errors).toEqual([]);
  w.gateway.state.campaign.status = "ENABLED";
  w.nextCycle();
  return w;
}

const sync = async (w: FixtureWorld) => {
  w.nextCycle();
  return runGoogleAds(w.deps, "sync");
};
const ad = (w: FixtureWorld, id: string) => w.gateway.state.ads.find((a) => a.marker!.endsWith(`-${id}`))!;
const group = (w: FixtureWorld, key: string) => w.gateway.state.adGroups.find((g) => g.marker === key)!;
const record = (w: FixtureWorld, id: string) => w.catalog.records.find((r) => r.vehicle.id === id)!;
const mutations = (w: FixtureWorld) => w.gateway.calls.filter((c) => !c.validateOnly).flatMap((c) => c.ops);

function sell(w: FixtureWorld, ...ids: string[]) {
  for (const id of ids) {
    const r = record(w, id);
    r.status = "sold";
    r.soldAt = w.catalog.sync.ran_at;
    w.pages.set(id, { kind: "withdrawn", detail: "fiche marquée retirée" });
  }
}
function relist(w: FixtureWorld, id: string) {
  const r = record(w, id);
  r.status = "online";
  r.soldAt = null;
  w.pages.delete(id);
}

describe("1. installation sans secrets, off et simulation hors ligne", () => {
  it("se configure sans aucune variable et reste désactivé", () => {
    const cfg = loadAdsConfig({});
    expect(cfg.mode).toBe("off");
    expect(cfg.credentials).toBeNull();
    expect(cfg.allowEnable).toBe(false);
  });

  it("refuse une valeur de mode inconnue", () => {
    expect(() => loadAdsConfig({ GOOGLE_ADS_MODE: "on" })).toThrow(/inconnu/);
  });

  it("off: aucune communication Google", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "off" });
    for (const intent of ["plan", "validate", "stage", "sync", "activate"] as const) {
      expect((await runGoogleAds(w.deps, intent)).status).toBe("skipped");
    }
    expect(w.gateway.reads).toBe(0);
    expect(w.gateway.calls).toEqual([]);
  });

  it("plan --fixture ne fait aucune requête réseau", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("réseau interdit"));
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await main(["plan", "--fixture"])).toBe(0);
    expect(network).not.toHaveBeenCalled();
    expect(out.mock.calls.join("\n")).toContain("Opérations (");
    network.mockRestore();
    out.mockRestore();
  });

  it("les composants client n'importent ni configuration ni client Google", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
    const clients = walk("app").filter((f) => /\.tsx?$/.test(f) && readFileSync(f, "utf8").startsWith('"use client"'));
    expect(clients.length).toBeGreaterThan(2);
    for (const file of clients) {
      const source = readFileSync(file, "utf8");
      // Seul un import de TYPE depuis la mesure est permis.
      expect(source.match(/^import (?!type).*google-ads.*$/gm), file).toBeNull();
      expect(source, file).not.toMatch(/process\.env\.GOOGLE_ADS/);
    }
  });
});

describe("2. construction et idempotence", () => {
  it("deux Hino 195 et un NPR: deux groupes, trois annonces, mots-clés uniques, aucun budget touché", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    const first = await runGoogleAds(w.deps, "stage");
    expect(first.errors).toEqual([]);
    const s = w.gateway.state;
    expect(s.adGroups.map((g) => g.marker).sort()).toEqual(["grp-hino-195", "grp-isuzu-npr"]);
    expect(s.ads).toHaveLength(3);
    expect([...s.adGroups, ...s.ads, ...s.keywords].every((r) => r.status === "PAUSED")).toBe(true);
    const keys = s.keywords.map((k) => `${k.adGroupResourceName}|${k.matchType}|${k.text}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(s.keywords.every((k) => ["EXACT", "PHRASE"].includes(k.matchType) && !/[[\]"]/.test(k.text))).toBe(true);
    expect(mutations(w).every((m) => !("amountMicros" in m))).toBe(true);
    expect(s.campaign.status).toBe("PAUSED");
  });

  it("un second passage ne produit aucune mutation", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    await runGoogleAds(w.deps, "stage");
    const calls = w.gateway.calls.length;
    const second = await sync(w);
    expect(second.plan!.operations).toEqual([]);
    expect(w.gateway.calls).toHaveLength(calls);
  });

  it("après activation aussi: zéro mutation", async () => {
    const w = await pilot();
    const calls = w.gateway.calls.length;
    expect((await sync(w)).plan!.operations).toEqual([]);
    expect(w.gateway.calls).toHaveLength(calls);
  });

  it("la première activation exige une campagne en pause", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", ...LIVE });
    w.gateway.state.campaign.status = "ENABLED";
    const r = await runGoogleAds(w.deps, "activate");
    expect(r.plan!.operations.filter((o) => o.status === "ENABLED")).toEqual([]);
    expect([...w.gateway.state.ads].some((a) => a.status === "ENABLED")).toBe(false);
  });

  it("le plan est déterministe et lisible, avec la longueur des textes", async () => {
    const a = await runGoogleAds(fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false" }).deps, "plan");
    const b = await runGoogleAds(fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false" }).deps, "plan");
    expect(a.plan).toEqual(b.plan);
    expect(renderResult(a)).toMatch(/titre \(\d+\/30\): Hino 195 2020 usagé/);
  });
});

describe("3. vie du stock", () => {
  it("retrait d'un Hino, puis du dernier: seuls l'annonce puis le groupe vide sont suspendus", async () => {
    const w = await pilot();
    sell(w, HINO_A);
    const one = await sync(w);
    expect(one.applied).toEqual([`pause:ad:ad-hino-195-${HINO_A}`]);
    expect(ad(w, HINO_B).status).toBe("ENABLED");
    expect(group(w, "grp-hino-195").status).toBe("ENABLED");

    sell(w, HINO_B);
    const two = await sync(w);
    expect(two.applied.sort()).toEqual([`pause:ad:ad-hino-195-${HINO_B}`, "pause:ad_group:grp-hino-195"]);
    expect(group(w, "grp-isuzu-npr").status).toBe("ENABLED");
    expect(ad(w, NPR).status).toBe("ENABLED");
  });

  it("retour en stock: réactive ce que le module avait suspendu", async () => {
    const w = await pilot();
    sell(w, HINO_A, HINO_B);
    await sync(w);
    relist(w, HINO_A);
    await sync(w);
    expect(ad(w, HINO_A).status).toBe("ENABLED");
    expect(group(w, "grp-hino-195").status).toBe("ENABLED");
    expect(ad(w, HINO_B).status).toBe("PAUSED");
    expect(w.gateway.state.ads).toHaveLength(3);
  });

  it("une pause manuelle n'est jamais défaite, même après un aller-retour du stock", async () => {
    const w = await pilot();
    ad(w, HINO_A).status = "PAUSED";
    const r = await sync(w);
    expect(r.applied).toEqual([]);
    expect(r.plan!.conflicts.map((c) => c.key)).toContain(`ad-hino-195-${HINO_A}`);
    sell(w, HINO_A);
    await sync(w);
    relist(w, HINO_A);
    await sync(w);
    expect(ad(w, HINO_A).status).toBe("PAUSED");
  });

  it("une ressource supprimée à la main n'est pas recréée", async () => {
    const w = await pilot();
    ad(w, NPR).status = "REMOVED";
    const r = await sync(w);
    expect(r.applied).toEqual([]);
    expect(w.gateway.state.ads).toHaveLength(3);
  });

  it("capacité dépassée: file d'attente, puis place comblée", async () => {
    const w = await pilot();
    w.catalog.records.push(
      fixtureRecord({ id: "900000011" }, { firstSeenAt: "2026-12-01T00:00:00.000Z" }),
      fixtureRecord({ id: "900000012" }, { firstSeenAt: "2026-12-02T00:00:00.000Z" }),
    );
    const r = await sync(w);
    expect(ad(w, "900000011").status).toBe("ENABLED");
    expect(ad(w, "900000012")).toBeUndefined();
    expect(r.plan!.queued.map((q) => q.vehicleId)).toEqual(["900000012"]);

    sell(w, HINO_A);
    await sync(w);
    await sync(w);
    expect(ad(w, "900000012").status).toBe("ENABLED");
    const hino = group(w, "grp-hino-195").resourceName;
    expect(w.gateway.state.ads.filter((a) => a.adGroupResourceName === hino && a.status === "ENABLED")).toHaveLength(3);
    expect(w.gateway.state.adGroups).toHaveLength(2);
  });

  it("réapparition sous un autre identifiant: nouvelle annonce, aucune fusion", async () => {
    const w = await pilot();
    sell(w, NPR);
    w.catalog.records.push(fixtureRecord({ id: "900000099", title: "Isuzu NPR 2021", make: "Isuzu", model: "NPR", year: 2021 }));
    await sync(w);
    expect(ad(w, NPR).status).toBe("PAUSED");
    expect(ad(w, "900000099").status).toBe("ENABLED");
  });

  it("annonce refusée: signalée, ni recréée ni réactivée", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", ...LIVE });
    w.config.allowEnable = true;
    await runGoogleAds({ ...w.deps, config: { ...w.config, mode: "stage" } }, "stage");
    ad(w, NPR).approvalStatus = "DISAPPROVED";
    w.nextCycle();
    const r = await runGoogleAds(w.deps, "activate");
    expect(ad(w, NPR).status).toBe("PAUSED");
    expect(r.plan!.conflicts.some((c) => c.reason.startsWith("refusée par Google"))).toBe(true);
    expect(w.gateway.state.ads).toHaveLength(3);
  });
});

describe("4. prix, textes et destinations", () => {
  it("prix changé sans prix dans le texte: aucune mutation", async () => {
    const w = await pilot();
    record(w, HINO_A).vehicle.priceCad = 45_000;
    expect((await sync(w)).plan!.operations).toEqual([]);
  });

  it("prix changé avec prix dans le texte: annonce modifiée en place", async () => {
    const w = await pilot({ GOOGLE_ADS_PRICE_IN_ADS: "true" });
    record(w, HINO_A).vehicle.priceCad = 45_000;
    const r = await sync(w);
    expect(r.applied).toEqual([`update:ad:ad-hino-195-${HINO_A}`]);
    expect(ad(w, HINO_A).content.headlines).toContain("Prix : 45 000 $");
    expect(w.gateway.state.ads).toHaveLength(3);
  });

  it("prix périmé impossible à corriger: annonce suspendue", async () => {
    const w = await pilot({ GOOGLE_ADS_PRICE_IN_ADS: "true" });
    record(w, HINO_A).vehicle.priceCad = 45_000;
    w.gateway.failNext = { error: new AdsError("validation", "refus simulé"), applied: false };
    await sync(w);
    expect(ad(w, HINO_A).status).toBe("PAUSED");
    expect(ad(w, HINO_A).content.headlines).toContain("Prix : 49 900 $");
    await sync(w);
    expect(ad(w, HINO_A).status).toBe("ENABLED");
    expect(ad(w, HINO_A).content.headlines).toContain("Prix : 45 000 $");
  });

  it("écarte les fiches incomplètes ou ambiguës, avec motif", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false" });
    w.catalog.records = [
      fixtureRecord({ id: "1", photoUrls: [] }),
      fixtureRecord({ id: "2", year: null }),
      fixtureRecord({ id: "3", title: "Hino 195 ou 268 2020" }),
      fixtureRecord({ id: "4", title: "Hino camion 2020", model: "" }),
      fixtureRecord({ id: "5", model: "268" }),
      fixtureRecord({ id: "6", priceCad: 1 }),
    ];
    const r = await runGoogleAds(w.deps, "plan");
    expect(r.plan!.exclusions.map((e) => e.vehicleId).sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(r.plan!.operations.filter((o) => o.type === "ad")).toEqual([]);
  });

  it("textes: longueurs, symboles, aucun texte LesPAC, aucune promesse", () => {
    const content = buildAdContent(
      { id: "7", make: "Hino", model: "195", familyKey: "hino-195", familyLabel: "Hino 195", year: 2020, priceCad: 49_900, boxFeet: 20, firstSeenAt: "" },
      { dealerName: "Centre du Camion Hino de Chicoutimi et du Saguenay–Lac-Saint-Jean!", city: "Chicoutimi 🚚", publicOrigin: "https://feeds.hinochicoutimi.com", priceInAds: false },
    )!;
    expect(content.headlines.length).toBeGreaterThanOrEqual(3);
    expect(content.descriptions.length).toBeGreaterThanOrEqual(2);
    for (const h of content.headlines) expect(adLength(h)).toBeLessThanOrEqual(30);
    for (const d of content.descriptions) expect(adLength(d)).toBeLessThanOrEqual(90);
    const all = [...content.headlines, ...content.descriptions].join(" ");
    expect(all).not.toMatch(/[!🚚]|garanti|financement|livraison|inspect|permis|imbattable/i);
    expect(new Set(content.headlines).size).toBe(content.headlines.length);
    // Le nom trop long est écarté, jamais coupé.
    expect(content.headlines.some((h) => h.startsWith("Centre du Camion Hino de"))).toBe(false);
  });

  it("les exclusions n'attrapent pas une recherche d'achat", () => {
    expect(negativeBlocks("achat camion après location")).toBe(false);
    expect(negativeBlocks("hino 195 à vendre")).toBe(false);
    expect(negativeBlocks("location de camion hino")).toBe(true);
    expect(negativeBlocks("pièces détachées isuzu")).toBe(true);
  });

  it("origine hostile refusée", () => {
    expect(() => loadAdsConfig({ GOOGLE_ADS_PUBLIC_ORIGIN: "http://feeds.hinochicoutimi.com" })).toThrow(/HTTPS/);
    expect(() => loadAdsConfig({ GOOGLE_ADS_PUBLIC_ORIGIN: "https://a:b@exemple.invalid" })).toThrow(/HTTPS/);
    // Un chemin (ex. /stock) passe par une redirection inter-domaine: refusé.
    expect(() => loadAdsConfig({ GOOGLE_ADS_PUBLIC_ORIGIN: "https://camion-hino.ca/stock" })).toThrow(/sans chemin/);
    // FEED_ORIGIN n'a plus d'effet sur les annonces.
    expect(loadAdsConfig({ FEED_ORIGIN: "https://camion-hino.ca/stock" }).publicOrigin).toBe("https://feeds.hinochicoutimi.com");
  });

  const origin = "https://feeds.hinochicoutimi.com";
  const page = (status: string, id = "5") => new Response(`<main data-vehicle-id="${id}" data-vehicle-status="${status}">`);
  const checker = (...responses: Array<Response | Error>) => {
    const fetch = vi.fn(async () => {
      const next = responses.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    return { run: () => createPageChecker({ allowedOrigin: origin, fetch })(`${origin}/vehicule/5`, "5"), fetch };
  };
  const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

  it("ne suit aucune redirection hors de l'origine", async () => {
    const c = checker(redirect("https://pirate.invalid/x"));
    expect((await c.run()).kind).toBe("invalid");
    expect(c.fetch).toHaveBeenCalledTimes(1);
  });

  it("suit une redirection sur la même origine", async () => {
    expect((await checker(redirect("/vehicule/5/"), page("online")).run()).kind).toBe("ok");
  });

  it("distingue retrait avéré, panne et mauvaise page", async () => {
    expect((await checker(page("sold")).run()).kind).toBe("withdrawn");
    expect((await checker(new Response("", { status: 404 })).run()).kind).toBe("withdrawn");
    for (const status of [500, 503, 429, 403]) {
      expect((await checker(new Response("", { status })).run()).kind).toBe("uncertain");
    }
    expect((await checker(new Error("timeout")).run()).kind).toBe("uncertain");
    expect((await checker(new Response("<html>défi anti-robot</html>")).run()).kind).toBe("uncertain");
    expect((await checker(page("online", "6")).run()).kind).toBe("invalid");
  });
});

describe("5. fiabilité du catalogue", () => {
  it("une ligne retenue (retainIds) n'est pas un retrait", async () => {
    const w = await pilot();
    w.nextCycle();
    record(w, HINO_A).lastSeenAt = "2026-12-01T00:00:00.000Z";
    expect((await runGoogleAds(w.deps, "sync")).plan!.operations).toEqual([]);
  });

  it("photo absente: grâce, puis suspension avec délai maximal", async () => {
    const w = await pilot();
    record(w, HINO_A).vehicle.photoUrls = [];
    expect((await sync(w)).applied).toEqual([]);
    w.nextCycle(25 * 60);
    expect((await runGoogleAds(w.deps, "sync")).applied).toEqual([`pause:ad:ad-hino-195-${HINO_A}`]);
  });

  it("erreur 5xx: l'annonce reste, puis est suspendue si le doute persiste", async () => {
    const w = await pilot();
    w.pages.set(HINO_A, { kind: "uncertain", detail: "HTTP 503" });
    expect((await sync(w)).applied).toEqual([]);
    expect(ad(w, HINO_A).status).toBe("ENABLED");
    w.nextCycle(25 * 60);
    await runGoogleAds(w.deps, "sync");
    expect(ad(w, HINO_A).status).toBe("PAUSED");
  });

  it("catalogue vide ou périmé: rien ne bouge, une seule alerte par incident", async () => {
    const w = await pilot();
    const records = w.catalog.records;
    w.catalog.records = [];
    for (let i = 0; i < 3; i++) expect((await sync(w)).applied).toEqual([]);
    expect(w.alerts.filter((a) => a.subject.startsWith("Catalogue"))).toHaveLength(1);
    w.catalog.records = records;
    w.catalog.sync.ok = false;
    sell(w, HINO_A, HINO_B, NPR);
    expect((await sync(w)).applied).toEqual([]);
  });

  it("lecture pendant un cycle en cours: bloquée", async () => {
    const w = await pilot();
    record(w, HINO_A).lastSeenAt = new Date(w.clock.now.getTime() + 3_600_000).toISOString();
    const r = await runGoogleAds(w.deps, "sync");
    expect(r.plan!.operations).toEqual([]);
  });

  it("fiche isolée avérée retirée: suspendue même si le catalogue est gelé", async () => {
    const w = await pilot();
    w.catalog.sync.ok = false;
    w.pages.set(HINO_A, { kind: "withdrawn", detail: "HTTP 404" });
    expect((await sync(w)).applied).toEqual([`pause:ad:ad-hino-195-${HINO_A}`]);
  });

  it("chute massive: confirmée seulement par un second cycle distinct", async () => {
    const w = await pilot();
    sell(w, HINO_A, HINO_B, "900000004", "900000005");
    expect((await sync(w)).applied).toEqual([]);
    // Même cycle relu: ne compte pas comme confirmation.
    expect((await runGoogleAds(w.deps, "sync")).applied).toEqual([]);
    expect((await sync(w)).applied).toContain(`pause:ad:ad-hino-195-${HINO_A}`);
    expect(ad(w, HINO_B).status).toBe("PAUSED");
  });

  it("panne de 24 h: pause de la campagne, reprise explicite, jamais de réactivation", async () => {
    const w = await pilot();
    await sync(w);
    w.catalog.sync.ok = false;
    await sync(w);
    w.nextCycle(25 * 60);
    await runGoogleAds(w.deps, "sync");
    expect(w.gateway.state.campaign.status).toBe("PAUSED");

    w.catalog.sync.ok = true;
    sell(w, HINO_A);
    await sync(w);
    relist(w, HINO_A);
    const blocked = await sync(w);
    expect(blocked.plan!.blocked.some((b) => b.reason.includes("reprise explicite"))).toBe(true);
    expect(ad(w, HINO_A).status).toBe("PAUSED");

    const deps = { config: w.config, gateway: w.gateway, store: w.store, now: () => w.clock.now, log: () => {} };
    expect((await resumeCampaign(deps)).ok).toBe(true);
    await sync(w);
    expect(ad(w, HINO_A).status).toBe("ENABLED");
    expect(w.gateway.state.campaign.status).toBe("PAUSED");
  });
});

describe("6. compte, budget et dépenses", () => {
  it("mauvais compte: rien n'est écrit, alerte", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.gateway.state.account.customerId = "9999999999";
    expect((await runGoogleAds(w.deps, "stage")).status).toBe("blocked");
    expect(w.gateway.calls).toEqual([]);
    expect(w.alerts).toHaveLength(1);
  });

  it.each([
    ["devise USD", (w: FixtureWorld) => (w.gateway.state.account.currencyCode = "USD")],
    ["budget partagé", (w: FixtureWorld) => (w.gateway.state.campaign.budget.referenceCount = 2)],
    ["budget modifié", (w: FixtureWorld) => (w.gateway.state.campaign.budget.amountMicros = 20_000_000)],
    ["Display activé", (w: FixtureWorld) => (w.gateway.state.campaign.targetContentNetwork = true)],
    ["autre zone", (w: FixtureWorld) => (w.gateway.state.campaign.geoTargets = ["geoTargetConstants/2124"])],
  ])("%s: mise en service bloquée", async (_name, mutate) => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    mutate(w);
    await runGoogleAds(w.deps, "stage");
    expect(mutations(w)).toEqual([]);
  });

  it("budget gonflé en service: pause de sécurité de la campagne", async () => {
    const w = await pilot();
    w.gateway.state.campaign.budget.amountMicros = 50_000_000;
    const r = await sync(w);
    expect(r.applied).toContain("pause:campaign");
    expect(w.gateway.state.campaign.status).toBe("PAUSED");
  });

  it("80 %: une alerte; 95 %: pause; reprise le mois suivant seulement", async () => {
    const w = await pilot();
    w.gateway.cost = 123_000_000;
    await sync(w);
    await sync(w);
    expect(w.alerts.filter((a) => a.subject.includes("80 %"))).toHaveLength(1);
    expect(w.gateway.state.campaign.status).toBe("ENABLED");

    w.gateway.cost = 143_000_000;
    await sync(w);
    expect(w.gateway.state.campaign.status).toBe("PAUSED");

    const deps = { config: w.config, gateway: w.gateway, store: w.store, now: () => w.clock.now, log: () => {} };
    expect((await resumeCampaign(deps)).ok).toBe(false);
    w.clock.now = new Date("2027-01-02T15:00:00Z");
    w.gateway.cost = 0;
    expect((await resumeCampaign(deps)).ok).toBe(true);
    expect(w.gateway.state.campaign.status).toBe("PAUSED");
  });

  it("campagne suspendue à la main: jamais réactivée", async () => {
    const w = await pilot();
    w.gateway.state.campaign.status = "PAUSED";
    w.catalog.records.push(fixtureRecord({ id: "900000021", title: "Isuzu NQR 2020", make: "Isuzu", model: "NQR" }));
    await sync(w);
    expect(w.gateway.state.campaign.status).toBe("PAUSED");
    expect(mutations(w).some((m) => m.kind === "setStatus" && m.target === "campaign")).toBe(false);
  });

  it("campagne non dédiée: aucune écriture sur les ressources étrangères", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.gateway.state.adGroups.push({ resourceName: "customers/1111111111/adGroups/1", name: "pacman · Hino 195", status: "ENABLED", marker: null, finalUrlSuffix: null });
    await runGoogleAds(w.deps, "stage");
    expect(mutations(w)).toEqual([]);
    expect(w.gateway.state.adGroups[0].status).toBe("ENABLED");
  });

  it("le garde-fou refuse d'activer la campagne ou de toucher un autre compte", () => {
    const policy = { mode: "live" as const, allowEnable: true, customerId: "1", campaignResourceName: "customers/1/campaigns/2" };
    const bad: MutationOp[] = [
      { kind: "setStatus", target: "campaign", resourceName: "customers/1/campaigns/2", status: "ENABLED" },
      { kind: "setStatus", target: "campaign", resourceName: "customers/1/campaigns/3", status: "PAUSED" },
      { kind: "setStatus", target: "ad", resourceName: "customers/9/adGroupAds/1~2", status: "PAUSED" },
      { kind: "setStatus", target: "ad", resourceName: "customers/1/adGroupAds/1~2", status: "REMOVED" },
    ];
    for (const op of bad) expect(() => guardMutations([op], policy, false)).toThrow(/refusée/);
  });

  it("arrêt d'urgence: pause confirmée et reprise bloquée", async () => {
    const w = await pilot();
    const deps = { config: w.config, gateway: w.gateway, store: w.store, now: () => w.clock.now, log: () => {} };
    expect((await pauseCampaign(deps)).confirmed).toBe(true);
    expect(w.gateway.state.campaign.status).toBe("PAUSED");
    expect((await w.store.loadState({ accountId: "1111111111", campaignId: "222222" })).safetyPause?.reason).toBe("manual_command");
  });
});

describe("7. concurrence et reprise après incident", () => {
  it("deux processus simultanés: un seul écrit", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    const results = await Promise.all([runGoogleAds(w.deps, "stage"), runGoogleAds(w.deps, "stage")]);
    expect(results.filter((r) => r.status === "skipped")).toHaveLength(1);
    expect(w.gateway.state.ads).toHaveLength(3);
  });

  it("verrou perdu: arrêt des écritures", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.store.renewLease = async () => false;
    const r = await runGoogleAds(w.deps, "stage");
    expect(r.errors[0].kind).toBe("lease");
    expect(mutations(w)).toEqual([]);
  });

  it("succès Google puis panne locale: récupération sans doublon", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    const save = w.store.saveResource.bind(w.store);
    w.store.saveResource = vi.fn().mockRejectedValueOnce(new Error("base indisponible")).mockImplementation(save);
    await runGoogleAds(w.deps, "stage");
    await sync(w);
    await sync(w);
    expect(w.gateway.state.adGroups).toHaveLength(2);
    expect(w.gateway.state.ads).toHaveLength(3);
    expect((await sync(w)).plan!.operations).toEqual([]);
  });

  it("réponse perdue après écriture: l'état distant est relu et adopté", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.gateway.failNext = { error: new AdsError("transport", "réponse perdue"), applied: true };
    const first = await runGoogleAds(w.deps, "stage");
    expect(first.errors[0].kind).toBe("transport");
    await sync(w);
    expect(w.gateway.state.adGroups).toHaveLength(2);
    expect(w.gateway.state.ads).toHaveLength(3);
    expect((await sync(w)).plan!.operations).toEqual([]);
  });

  it("sort inconnu et rien chez Google: attente avant de recréer", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.gateway.failNext = { error: new AdsError("transport", "réponse perdue"), applied: false };
    await runGoogleAds(w.deps, "stage");
    const before = w.gateway.state.adGroups.length;
    w.nextCycle(2);
    await runGoogleAds(w.deps, "sync");
    expect(w.gateway.state.adGroups).toHaveLength(before);
    w.nextCycle(15);
    await runGoogleAds(w.deps, "sync");
    expect(w.gateway.state.adGroups).toHaveLength(2);
    expect(w.gateway.state.ads).toHaveLength(3);
  });

  it("quota épuisé: arrêt du passage et alerte", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage" });
    w.gateway.failNext = { error: new AdsError("quota", "RESOURCE_EXHAUSTED"), applied: false };
    const r = await runGoogleAds(w.deps, "stage");
    expect(r.errors).toHaveLength(1);
    expect(w.gateway.calls).toHaveLength(1);
    expect(w.alerts.some((a) => a.subject.includes("quota"))).toBe(true);
  });

  it("limite de mutations par passage: le reste attend", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "stage", GOOGLE_ADS_MAX_OPS_PER_RUN: "1" });
    const r = await runGoogleAds(w.deps, "stage");
    expect(r.plan!.operations).toHaveLength(1);
    expect(r.plan!.blocked.length).toBeGreaterThan(0);
  });
});

describe("10. plan et validate ne peuvent rien modifier", () => {
  it("plan: aucune mutation, aucune persistance, aucun courriel", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false" });
    w.gateway.cost = 290_000_000;
    await runGoogleAds(w.deps, "plan");
    expect(w.gateway.calls).toEqual([]);
    expect(w.store.resources.size + w.store.runs.size + w.store.states.size + w.store.alerts.size).toBe(0);
    expect(w.alerts).toEqual([]);
  });

  it("validate: seulement validateOnly, aucun état changé", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "validate" });
    const before = structuredClone(w.gateway.state);
    const r = await runGoogleAds(w.deps, "validate");
    expect(w.gateway.calls.length).toBeGreaterThan(0);
    expect(w.gateway.calls.every((c) => c.validateOnly)).toBe(true);
    expect(w.gateway.state).toEqual(before);
    expect(w.store.resources.size + w.store.runs.size).toBe(0);
    expect(r.validation!.validated.length).toBeGreaterThan(0);
  });

  it("validate reste à blanc même si le mode configuré est live", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", ...LIVE });
    await runGoogleAds(w.deps, "validate");
    expect(w.gateway.calls.every((c) => c.validateOnly)).toBe(true);
  });

  it("stage et activation sont refusés hors des modes permis", async () => {
    for (const mode of ["plan", "validate", "pause"]) {
      const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: mode });
      expect((await runGoogleAds(w.deps, "stage")).status).toBe("skipped");
    }
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "live" });
    expect((await runGoogleAds(w.deps, "activate")).status).toBe("skipped");
  });

  it("live sans ALLOW_ENABLE: rien de diffusable", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "live" });
    await runGoogleAds(w.deps, "sync");
    expect(w.gateway.state.ads.every((a) => a.status === "PAUSED")).toBe(true);
  });

  it("les écritures en ligne de commande exigent la cible explicite", async () => {
    for (const [k, v] of Object.entries({ ...FIXTURE_ENV, GOOGLE_ADS_MODE: "stage" })) vi.stubEnv(k, v);
    await expect(main(["stage"])).rejects.toThrow(/--confirm-campaign 222222/);
    await expect(main(["pause", "--confirm-campaign", "1"])).rejects.toThrow(/--confirm-campaign/);
    await expect(main(["sync", "--confirm-campaign", "222222"])).rejects.toThrow(/--once/);
    vi.unstubAllEnvs();
  });
});
