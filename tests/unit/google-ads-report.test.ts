// @vitest-environment node
/** Critère 9: rapport hebdomadaire. */
import { describe, expect, it, vi } from "vitest";
import { fixtureReport } from "@/lib/google-ads/fixture-report";
import { fixtureWorld } from "@/lib/google-ads/fixtures";
import { buildReport, dueWeek, sendWeeklyReport, torontoMidnight, type ReportDeps } from "@/lib/google-ads/report";
import { emptyState } from "@/lib/google-ads/store";

const zero = { costMicros: 0, impressions: 0, clicks: 0, conversions: 0, phoneCalls: null };
const week = { start: "2026-12-07", end: "2026-12-13" };
const input = {
  week,
  ads: { week: zero, monthCostMicros: 0, byAd: [], searchTerms: [], disapprovals: [] },
  leads: { leads: [], phoneClicks: [] },
  measurementEnabled: true,
  resources: [],
  state: emptyState(),
  vehicleLabels: new Map<string, string>(),
};

function deps(over: Partial<ReportDeps> = {}) {
  const w = fixtureWorld({ GOOGLE_ADS_GENERIC_GROUP: "false", GOOGLE_ADS_MODE: "live" });
  w.gateway.reportData = input.ads;
  const send = vi.fn(async () => {});
  return {
    w,
    send,
    deps: {
      config: w.config,
      now: () => w.clock.now,
      gateway: w.gateway,
      store: w.store,
      measurementEnabled: true,
      vehicleLabels: async () => new Map(),
      send,
      log: () => {},
      ...over,
    } satisfies ReportDeps,
  };
}

describe("9. rapport hebdomadaire", () => {
  it("sans clic: les ratios sont « indisponible », pas zéro", () => {
    const { text } = buildReport(input);
    expect(text).toContain("CTR: indisponible");
    expect(text).toContain("CPC moyen: indisponible");
    expect(text).toContain("Coût par demande: indisponible");
    expect(text).toContain("Appels mesurés par Google: indisponible");
  });

  it("sources absentes et mesure désactivée: « indisponible »", () => {
    const { text } = buildReport({ ...input, ads: null, measurementEnabled: false });
    expect(text).toContain("Dépense: indisponible");
    expect(text).toContain("Demandes attribuées (formulaire, avec consentement): indisponible");
    expect(text).toContain("Clics sur le téléphone (pas des appels confirmés): indisponible");
  });

  it("agrège sans double compte et garde une ligne non attribuée", () => {
    const m = (costMicros: number) => ({ ...zero, costMicros, clicks: 1, impressions: 10 });
    const { text } = buildReport({
      ...input,
      ads: {
        ...input.ads,
        week: m(10_000_000),
        byAd: [
          { ...m(4_000_000), adGroupName: "pacman · Hino 195", adResourceName: "customers/1/ads/7" },
          { ...m(3_000_000), adGroupName: "pacman · Hino 195", adResourceName: "customers/1/ads/8" },
        ],
      },
      leads: { leads: [{ vehicleId: "1" }, { vehicleId: "99" }], phoneClicks: [] },
      resources: [
        { accountId: "1", campaignId: "2", type: "ad", key: "ad-1", vehicleId: "1", resourceName: "customers/1/adGroupAds/3~7", contentHash: null, appliedStatus: "ENABLED", observedStatus: "ENABLED", pauseReason: null, manualHold: false, lastOperationAt: "" },
      ],
    });
    expect(text).toContain("Modèle pacman · Hino 195: 7.00 $");
    expect(text).toContain("Fiche 1: 4.00 $, 1 clics, demandes: 1");
    // 3 $ d'une annonce inconnue + 3 $ hors annonces.
    expect(text).toContain("Non attribué: 6.00 $, demandes: 1");
    expect(text).toContain("Coût par demande: 5.00 $");
  });

  it("lundi 8 h, heure de l'Est, changements d'heure compris", () => {
    expect(dueWeek(new Date("2026-12-14T12:59:00Z"))).toEqual({ start: "2026-11-30", end: "2026-12-06" });
    expect(dueWeek(new Date("2026-12-14T13:00:00Z"))).toEqual(week);
    // Heure d'été: 8 h = 12 h UTC.
    expect(dueWeek(new Date("2027-03-15T11:59:00Z")).end).toBe("2027-03-07");
    expect(dueWeek(new Date("2027-03-15T12:00:00Z")).end).toBe("2027-03-14");
    expect(torontoMidnight("2027-03-14")).toBe("2027-03-14T05:00:00.000Z");
    expect(torontoMidnight("2027-03-15")).toBe("2027-03-15T04:00:00.000Z");
    expect(torontoMidnight("2026-11-02")).toBe("2026-11-02T05:00:00.000Z");
  });

  it("double exécution: un seul envoi, au seul destinataire interne", async () => {
    const d = deps();
    const results = await Promise.all([sendWeeklyReport(d.deps), sendWeeklyReport(d.deps)]);
    expect(results.sort()).toEqual(["already", "sent"]);
    expect(d.send).toHaveBeenCalledTimes(1);
    expect(d.send).toHaveBeenCalledWith("rapports@exemple.invalid", expect.anything());
  });

  it("panne puis redémarrage: rattrapage, sans aucune mutation", async () => {
    const d = deps();
    d.send.mockRejectedValueOnce(new Error("Graph 503"));
    expect(await sendWeeklyReport(d.deps)).toBe("failed");
    d.w.clock.now = new Date("2026-12-16T15:00:00Z");
    expect(await sendWeeklyReport(d.deps)).toBe("sent");
    expect(await sendWeeklyReport(d.deps)).toBe("already");
    expect(d.w.gateway.calls).toEqual([]);
  });

  it("le rapport fictif se compose hors ligne", async () => {
    const { text } = await fixtureReport();
    expect(text).toContain("Demandes attribuées (formulaire, avec consentement): 2");
    expect(text).toContain("fictif");
  });
});
