import { describe, expect, it } from "vitest";
import { capWarning, checkCampaign } from "@/lib/google-ads/budget";
import { DAILY_BUDGET_MICROS } from "@/lib/google-ads/constants";
import { emptyObserved } from "@/lib/google-ads/fake-gateway";

const expected = { customerId: "1", campaignId: "2", cpcCeilingMicros: 2_500_000 };
const observed = () => emptyObserved({ customerId: "1", campaignId: "2", cpcCeilingMicros: 2_500_000 });

describe("checkCampaign: langue", () => {
  it("aucune langue (toutes): ni blocage ni avertissement", () => {
    const o = observed();
    o.campaign.languages = [];
    const c = checkCampaign(o, expected);
    expect(c.violations).toEqual([]);
    expect(c.warnings).toEqual([]);
  });

  it("une langue autre que le français: avertissement seulement", () => {
    const o = observed();
    o.campaign.languages = ["languageConstants/1000"];
    const c = checkCampaign(o, expected);
    expect(c.violations).toEqual([]);
    expect(c.critical).toBe(false);
    expect(c.warnings).toHaveLength(1);
  });
});

describe("checkCampaign: message de budget", () => {
  it("cite le budget attendu depuis la constante", () => {
    const o = observed();
    o.campaign.budget.amountMicros = 9_860_000;
    const c = checkCampaign(o, expected);
    expect(c.violations.join()).toContain(`${(DAILY_BUDGET_MICROS / 1e6).toFixed(2)} attendu`);
    expect(c.critical).toBe(true);
  });
});

describe("capWarning", () => {
  it("plafond cohérent avec le budget quotidien: rien", () => {
    expect(capWarning(150_000_000)).toBeNull();
  });
  it("ancien plafond de 300 $: avertit", () => {
    expect(capWarning(300_000_000)).toContain("GOOGLE_ADS_MONTHLY_CAP_CAD");
  });
});
