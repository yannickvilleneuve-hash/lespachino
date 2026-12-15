import { randomUUID } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * Mesure publicitaire côté serveur. Désactivée par défaut. Rien n'est conservé
 * sans consentement, et aucun gclid, coordonnée ou message n'est enregistré ici.
 */

export interface MeasurementConfig {
  conversionId: string;
  leadLabel: string;
  phoneLabel: string | null;
}

/** Null = désactivé: aucune balise, aucune bannière, aucune écriture. */
export function measurementConfig(env: Record<string, string | undefined> = process.env): MeasurementConfig | null {
  if (env.GOOGLE_ADS_MEASUREMENT?.trim() !== "true") return null;
  const conversionId = env.GOOGLE_ADS_CONVERSION_ID?.trim() ?? "";
  const leadLabel = env.GOOGLE_ADS_LEAD_LABEL?.trim() ?? "";
  const phoneLabel = env.GOOGLE_ADS_PHONE_LABEL?.trim() ?? "";
  const label = /^[A-Za-z0-9_-]{1,64}$/;
  if (!/^AW-\d{5,20}$/.test(conversionId) || !label.test(leadLabel)) return null;
  return { conversionId, leadLabel, phoneLabel: label.test(phoneLabel) ? phoneLabel : null };
}

export interface Attribution {
  campaignId: string | null;
  adGroupId: string | null;
  adId: string | null;
}

/** Identifiants numériques Google seulement; tout le reste est ignoré. */
export function cleanId(value: unknown): string | null {
  return typeof value === "string" && /^\d{1,20}$/.test(value) ? value : null;
}

export function readAttribution(field: (name: string) => string | undefined): Attribution | null {
  if (field("ad_consent") !== "granted") return null;
  return {
    campaignId: cleanId(field("ad_campaign")),
    adGroupId: cleanId(field("ad_group")),
    adId: cleanId(field("ad_creative")),
  };
}

type SupabaseLike = ReturnType<typeof createAdminClient>;

/**
 * Après une insertion CONFIRMÉE de la demande. Retourne l'identifiant opaque de
 * déduplication de la conversion. Ne lève jamais: le formulaire a réussi.
 */
export async function recordLeadAttribution(
  db: SupabaseLike,
  leadId: string,
  vehicleId: string,
  attribution: Attribution,
): Promise<string> {
  const conversionId = randomUUID();
  // Sans paramètre d'annonce, la demande n'est pas « attribuée ».
  if (!attribution.campaignId) return conversionId;
  try {
    const { error } = await db.from("google_ads_lead_attribution").insert({
      lead_id: leadId,
      vehicle_id: vehicleId,
      campaign_id: attribution.campaignId,
      ad_group_id: attribution.adGroupId,
      ad_id: attribution.adId,
      conversion_uid: conversionId,
    });
    if (error) console.error("[lead] attribution publicitaire non enregistrée");
  } catch {
    console.error("[lead] attribution publicitaire non enregistrée");
  }
  return conversionId;
}
