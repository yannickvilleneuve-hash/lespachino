/** Critère 8: formulaire, consentement, balise et clic téléphonique. */
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let ip = 0;
const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
let leadError: { message: string } | null = null;
let attributionThrows = false;
const sendMail = vi.fn<(m: unknown) => Promise<void>>(async () => {});

vi.mock("next/headers", () => ({ headers: async () => new Map([["x-forwarded-for", `10.1.0.${ip}`]]) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (table !== "lead" && attributionThrows) throw new Error("table absente");
        if (table === "lead" && leadError) return { error: leadError };
        inserts.push({ table, row });
        return { error: null };
      },
    }),
    auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
  }),
}));
vi.mock("@/lib/graph/mail", () => ({ sendGraphEmail: (m: unknown) => sendMail(m) }));
vi.mock("next/script", () => ({ default: (p: { id?: string; src?: string }) => createElement("script", { "data-testid": p.id ?? "gtag", "data-src": p.src }) }));

import { AdMeasurement } from "@/app/vehicule/[id]/AdMeasurement";
import { Tracking } from "@/app/vehicule/Tracking";
import { recordPhoneClick } from "@/app/vehicule/[id]/actions";
import { fireLeadConversion, writeAdConsent } from "@/app/vehicule/[id]/adConsent";
import { submitLead, type LeadState } from "@/lib/leads/actions";
import { measurementConfig } from "@/lib/google-ads/measurement";

const ENV = { GOOGLE_ADS_MEASUREMENT: "true", GOOGLE_ADS_CONVERSION_ID: "AW-123456789", GOOGLE_ADS_LEAD_LABEL: "lead_x", GOOGLE_ADS_PHONE_LABEL: "tel_x" };
const enable = () => Object.entries(ENV).forEach(([k, v]) => vi.stubEnv(k, v));
const S0: LeadState = { ok: false, message: "" };
const form = (extra: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ unit: "900000001", name: "Personne Fictive", message: "Dispo?", ...extra })) f.set(k, v);
  return f;
};
const consented = { ad_consent: "granted", ad_campaign: "222222", ad_group: "33", ad_creative: "44" };

beforeEach(() => {
  ip++;
  inserts.length = 0;
  leadError = null;
  attributionThrows = false;
  sendMail.mockReset();
  window.sessionStorage.clear();
  window.localStorage.clear();
  delete window.dataLayer;
  delete window.gtag;
  delete window.pacmanAds;
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.history.replaceState({}, "", "/");
});

describe("8. demandes et conversions", () => {
  it("mesure désactivée par défaut", () => {
    expect(measurementConfig({})).toBeNull();
    expect(measurementConfig({ ...ENV, GOOGLE_ADS_CONVERSION_ID: "<script>" })).toBeNull();
  });

  it("désactivée: ni identifiant ni attribution, même avec des champs forgés", async () => {
    const r = await submitLead(S0, form(consented));
    expect(r.ok).toBe(true);
    expect(r.conversionId).toBeUndefined();
    expect(inserts.map((i) => i.table)).toEqual(["lead"]);
    expect(inserts[0].row).not.toHaveProperty("id");
  });

  it("consentement refusé ou absent: la demande passe, rien n'est attribué", async () => {
    enable();
    const r = await submitLead(S0, form({ ad_campaign: "222222" }));
    expect(r.ok).toBe(true);
    expect(r.conversionId).toBeUndefined();
    expect(inserts.map((i) => i.table)).toEqual(["lead"]);
  });

  it("consentement: attribution liée à la demande insérée, sans donnée personnelle", async () => {
    enable();
    const r = await submitLead(S0, form(consented));
    const [lead, attribution] = inserts;
    expect(attribution.table).toBe("google_ads_lead_attribution");
    expect(attribution.row).toEqual({
      lead_id: lead.row.id,
      vehicle_id: "900000001",
      campaign_id: "222222",
      ad_group_id: "33",
      ad_id: "44",
      conversion_uid: r.conversionId,
    });
  });

  it("formulaire rejeté, insertion en échec ou antipourriel: aucune conversion", async () => {
    enable();
    expect((await submitLead(S0, form({ ...consented, name: "" }))).conversionId).toBeUndefined();
    leadError = { message: "x" };
    const failed = await submitLead(S0, form(consented));
    expect(failed.ok).toBe(false);
    expect(failed.conversionId).toBeUndefined();
    leadError = null;
    for (let i = 0; i < 4; i++) await submitLead(S0, form(consented));
    const limited = await submitLead(S0, form(consented));
    expect(limited.ok).toBe(false);
    expect(limited.conversionId).toBeUndefined();
  });

  it("panne Graph ou de la mesure après insertion: la demande reste un succès", async () => {
    enable();
    attributionThrows = true;
    sendMail.mockRejectedValue(new Error("Graph 503"));
    const r = await submitLead(S0, form(consented));
    expect(r.ok).toBe(true);
    expect(inserts.map((i) => i.table)).toEqual(["lead"]);
  });

  it("une seule conversion par identifiant, même après un nouveau rendu", () => {
    const gtag = vi.fn();
    window.gtag = gtag;
    window.pacmanAds = { conversionId: "AW-1", leadLabel: "l" };
    fireLeadConversion("abc");
    expect(gtag).not.toHaveBeenCalled();
    writeAdConsent({ consent: "granted", campaignId: "1", adGroupId: null, adId: null });
    fireLeadConversion("abc");
    fireLeadConversion("abc");
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledWith("event", "conversion", { send_to: "AW-1/l", transaction_id: "abc" });
  });

  const config = { conversionId: "AW-123456789", leadLabel: "lead_x", phoneLabel: "tel_x" };
  const mount = (url: string) => {
    window.history.replaceState({}, "", url);
    return render(
      createElement("div", null, createElement("a", { href: "tel:+14185550000" }, "418 555-0000"), createElement(AdMeasurement, { config, vehicleId: "900000001" }), createElement(Tracking)),
    );
  };
  const ARRIVAL = "/vehicule/900000001?utm_source=google&utm_medium=cpc&utm_campaign=222222&gads_ag=33&gads_ad=44";

  it("visite ordinaire: bannière, et rien de chargé avant le choix", () => {
    mount("/vehicule/900000001");
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(screen.queryByTestId("gtag")).toBeNull();
    expect(screen.queryByTestId("meta-pixel")).toBeNull();
  });

  it("visite ordinaire acceptée: pixel Meta, pas de balise Google", () => {
    mount("/vehicule/900000001");
    fireEvent.click(screen.getByText("Accepter"));
    expect(screen.queryByTestId("meta-pixel")).not.toBeNull();
    expect(screen.queryByTestId("gtag")).toBeNull();
  });

  it("choix mémorisé: nouvel onglet sans bannière, refus comme accord", () => {
    mount("/vehicule/900000001");
    fireEvent.click(screen.getByText("Accepter"));
    cleanup();
    window.sessionStorage.clear();
    mount("/vehicule/900000001");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("meta-pixel")).not.toBeNull();
    cleanup();
    window.sessionStorage.clear();
    window.localStorage.setItem("pacman.adConsentChoice.v1", JSON.stringify({ consent: "denied", ts: Date.now() }));
    mount("/vehicule/900000001");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("meta-pixel")).toBeNull();
  });

  it("choix expiré après 6 mois: la bannière revient", () => {
    window.localStorage.setItem(
      "pacman.adConsentChoice.v1",
      JSON.stringify({ consent: "granted", ts: Date.now() - 7 * 30 * 24 * 60 * 60 * 1000 }),
    );
    mount("/vehicule/900000001");
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(screen.queryByTestId("meta-pixel")).toBeNull();
  });

  it("refus: pas de pixel Meta", () => {
    mount("/vehicule/900000001");
    fireEvent.click(screen.getByText("Refuser"));
    expect(screen.queryByTestId("meta-pixel")).toBeNull();
  });

  it("arrivée d'une annonce, refus: aucune balise, aucune trace publicitaire", async () => {
    mount(ARRIVAL);
    expect(screen.queryByTestId("gtag")).toBeNull();
    fireEvent.click(screen.getByText("Refuser"));
    expect(screen.queryByTestId("gtag")).toBeNull();
    expect(window.dataLayer).toBeUndefined();
    expect(window.sessionStorage.getItem("pacman.adConsent.v2")).not.toContain("222222");
    fireEvent.click(screen.getByText("418 555-0000"));
    await act(async () => {});
    expect(inserts).toEqual([]);
  });

  it("accord: balise chargée, clic téléphonique compté, numéro intact", async () => {
    enable();
    mount(ARRIVAL);
    fireEvent.click(screen.getByText("Accepter"));
    expect(screen.getByTestId("gtag").dataset.src).toContain("AW-123456789");
    const link = screen.getByText("418 555-0000");
    expect(link.getAttribute("href")).toBe("tel:+14185550000");
    fireEvent.click(link);
    await act(async () => {});
    expect(inserts).toEqual([
      { table: "google_ads_phone_clicks", row: { vehicle_id: "900000001", campaign_id: "222222", ad_group_id: "33", ad_id: "44" } },
    ]);
  });

  it("action serveur: rien si la mesure est désactivée ou les identifiants invalides", async () => {
    await recordPhoneClick("900000001", { campaignId: "222222", adGroupId: null, adId: null });
    enable();
    await recordPhoneClick("900000001", { campaignId: "abc", adGroupId: null, adId: null });
    await recordPhoneClick("x", { campaignId: "222222", adGroupId: null, adId: null });
    expect(inserts).toEqual([]);
  });
});
