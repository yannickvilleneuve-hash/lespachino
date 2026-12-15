// @vitest-environment node
/** Ciblage revu après le planificateur (2026-12-15): modèles seuls + groupe « camions cube ». */
import { describe, expect, it } from "vitest";
import { fixtureRecord, fixtureVehicle, fixtureWorld, type FixtureWorld } from "@/lib/google-ads/fixtures";
import { GENERIC_KEYWORDS, groupKeywords, negativeBlocks } from "@/lib/google-ads/keywords";
import { runGoogleAds } from "@/lib/google-ads/run";
import { GENERIC_AD_KEY, GENERIC_GROUP_KEY, GENERIC_PAGE_ID, isUsedBoxTruck } from "@/lib/google-ads/generic";

const LIVE = { GOOGLE_ADS_MODE: "live", GOOGLE_ADS_ALLOW_ENABLE: "true" };
const texts = (list: { text: string; matchType: string }[]) => list.map((k) => `${k.matchType}:${k.text}`);
const genericAd = (w: FixtureWorld) => w.gateway.state.ads.find((a) => a.marker === GENERIC_AD_KEY);

describe("mots-clés", () => {
  it("le nom de modèle seul est ciblé (exact et expression)", () => {
    const k = texts(groupKeywords("Isuzu NPR"));
    expect(k).toContain("EXACT:isuzu npr");
    expect(k).toContain("PHRASE:isuzu npr");
    expect(k).toContain("PHRASE:isuzu npr usagé");
  });

  it.each([
    "pièces isuzu npr",
    "isuzu npr pieces",
    "isuzu npr neuf 2027",
    "manuel hino 195",
    "isuzu npr fiche technique",
    "location camion cube",
    "louer camion cube",
    "camion cube jouet",
    "hino 195 parts",
  ])("« %s » est exclu", (q) => expect(negativeBlocks(q)).toBe(true));

  it.each([
    "hino 195",
    "isuzu nrr à vendre",
    "camion cube 20 pieds",
    "camion cube usagé",
    "achat camion après location",
    "camion fourgon à vendre",
  ])("« %s » reste admissible", (q) => expect(negativeBlocks(q)).toBe(false));

  it("aucun mot-clé générique n'est bloqué par nos propres exclusions", () => {
    for (const k of GENERIC_KEYWORDS) expect(negativeBlocks(k.text), k.text).toBe(false);
  });
});

describe("camion cube usagé", () => {
  it.each([
    ["Hino 195 2020 avec Fourgon de 20 pieds", false, true],
    ["Isuzu NRR 2019 avec Fourgon Réfrigéré", false, true],
    ["Camion cube Ford E-450", false, true],
    ["Hino L8 2027 avec Fourgon 26 pieds", true, false],
    ["Ford Transit 2025 AWD", false, false],
  ])("%s (neuf=%s) → %s", (title, isNew, expected) => {
    expect(isUsedBoxTruck(fixtureVehicle({ id: "1", title, isNew }))).toBe(expected);
  });

  it("une boîte seule (pas un véhicule) ne compte pas", () => {
    expect(isUsedBoxTruck(fixtureVehicle({ id: "1", title: "Fourgon de 20 pieds seul", isVehicle: false }))).toBe(false);
  });
});

describe("groupe « camions cube »", () => {
  it("créé avec une annonce vers la page filtrée, puis 0 opération au 2e passage", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_MODE: "stage" });
    const first = await runGoogleAds(w.deps, "stage");
    expect(first.errors).toEqual([]);
    const group = w.gateway.state.adGroups.find((g) => g.marker === GENERIC_GROUP_KEY)!;
    expect(group).toBeDefined();
    const ad = genericAd(w)!;
    expect(ad.content.finalUrl).toBe(`${w.config.publicOrigin}/vehicule/${GENERIC_PAGE_ID}`);
    expect(ad.content.headlines.length).toBeGreaterThanOrEqual(3);
    expect(ad.content.headlines.join(" ")).not.toMatch(/\$|garantie|financement/i);
    const kw = w.gateway.state.keywords.filter((k) => k.adGroupResourceName === group.resourceName).map((k) => k.text);
    expect(kw).toContain("camion cube");
    w.nextCycle(30);
    expect((await runGoogleAds(w.deps, "stage")).plan!.operations).toEqual([]);
  });

  it("GOOGLE_ADS_GENERIC_GROUP=false: pas de groupe", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_MODE: "stage", GOOGLE_ADS_GENERIC_GROUP: "false" });
    await runGoogleAds(w.deps, "stage");
    expect(w.gateway.state.adGroups.some((g) => g.marker === GENERIC_GROUP_KEY)).toBe(false);
    expect(() => fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "peut-être" })).toThrow();
  });

  it("aucun camion cube en stock: pas de groupe", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_MODE: "stage" });
    w.catalog.records = [fixtureRecord({ id: "900000003", title: "Isuzu NPR 2021", make: "Isuzu", model: "NPR" })];
    await runGoogleAds(w.deps, "stage");
    expect(w.gateway.state.adGroups.some((g) => g.marker === GENERIC_GROUP_KEY)).toBe(false);
  });

  it("page filtrée indisponible: pas de création", async () => {
    const w = fixtureWorld({ GOOGLE_ADS_MODE: "stage" });
    w.pages.set(GENERIC_PAGE_ID, { kind: "uncertain", detail: "marqueur de fiche absent" });
    const r = await runGoogleAds(w.deps, "stage");
    expect(genericAd(w)).toBeUndefined();
    expect(r.plan!.exclusions.some((e) => e.vehicleId === GENERIC_PAGE_ID)).toBe(true);
  });

  it("le dernier camion cube vendu: annonce et groupe génériques suspendus", async () => {
    const w = fixtureWorld(LIVE);
    w.catalog.records = [fixtureRecord({ id: "900000001" }), fixtureRecord({ id: "900000003", title: "Isuzu NPR 2021", make: "Isuzu", model: "NPR" })];
    await runGoogleAds(w.deps, "activate");
    w.gateway.state.campaign.status = "ENABLED";
    expect(genericAd(w)!.status).toBe("ENABLED");
    const hino = w.catalog.records[0];
    hino.status = "sold";
    hino.soldAt = w.catalog.sync.ran_at;
    w.pages.set("900000001", { kind: "withdrawn", detail: "retirée" });
    w.pages.set(GENERIC_PAGE_ID, { kind: "withdrawn", detail: "fiche marquée retirée" });
    w.nextCycle(30);
    await runGoogleAds(w.deps, "sync");
    expect(genericAd(w)!.status).toBe("PAUSED");
    expect(w.gateway.state.adGroups.find((g) => g.marker === GENERIC_GROUP_KEY)!.status).toBe("PAUSED");
    expect(w.gateway.state.ads.find((a) => a.marker!.endsWith("-900000003"))!.status).toBe("ENABLED");
  });

  it("pause manuelle de l'annonce générique respectée", async () => {
    const w = fixtureWorld(LIVE);
    await runGoogleAds(w.deps, "activate");
    w.gateway.state.campaign.status = "ENABLED";
    genericAd(w)!.status = "PAUSED";
    w.nextCycle(30);
    await runGoogleAds(w.deps, "sync");
    w.nextCycle(30);
    await runGoogleAds(w.deps, "sync");
    expect(genericAd(w)!.status).toBe("PAUSED");
  });
});
