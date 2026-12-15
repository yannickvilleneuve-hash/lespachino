"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { cleanId, measurementConfig, type Attribution } from "@/lib/google-ads/measurement";

/**
 * Clic sur un numéro de téléphone (événement secondaire, pas un appel confirmé).
 * Server Action, donc servie par la fiche elle-même: aucune route à ouvrir dans
 * le tunnel public.
 */

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
let windowStart = 0;
let used = 0;

export async function recordPhoneClick(vehicleId: string, attribution: Attribution): Promise<void> {
  if (!measurementConfig()) return;
  const campaignId = cleanId(attribution?.campaignId);
  if (!campaignId || !cleanId(vehicleId)) return;
  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    used = 0;
  }
  if (++used > MAX_PER_WINDOW) return;
  try {
    await createAdminClient().from("google_ads_phone_clicks").insert({
      vehicle_id: vehicleId,
      campaign_id: campaignId,
      ad_group_id: cleanId(attribution.adGroupId),
      ad_id: cleanId(attribution.adId),
    });
  } catch {
    console.error("[google-ads] clic téléphonique non enregistré");
  }
}
