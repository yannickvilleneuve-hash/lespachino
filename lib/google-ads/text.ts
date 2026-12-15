import { DESCRIPTION_MAX, HEADLINE_MAX, PATH_MAX } from "./constants";
import type { AdContent, Candidate } from "./types";

/**
 * Annonces bâties à partir de gabarits et de champs validés seulement. Le titre
 * et la description LesPAC ne sont JAMAIS recopiés: aucune promesse de
 * garantie, financement, livraison ou inspection ne peut se glisser ici.
 *
 * Règle de longueur: un gabarit trop long est écarté au profit du suivant.
 * Rien n'est tronqué.
 */

/** Google compte les caractères pleine chasse (CJK et assimilés) pour deux. */
export function adLength(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6);
    n += wide ? 2 : 1;
  }
  return n;
}

/** Retire contrôles, emojis et signes refusés par la politique éditoriale. */
export function cleanField(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[\p{C}\p{Extended_Pictographic}!<>{}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export const PRICE_PREFIX = "Prix : ";

export function formatPrice(priceCad: number): string {
  const digits = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 0 })
    .format(priceCad)
    .replace(/\s/g, " ");
  return `${digits} $`;
}

export function buildFitted(candidates: Array<string | null>, max: number, count: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!c) continue;
    const s = cleanField(c);
    const key = s.toLocaleLowerCase("fr-CA");
    if (!s || adLength(s) > max || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length === count) break;
  }
  return out;
}

export interface TextOptions {
  dealerName: string;
  city: string;
  publicOrigin: string;
  priceInAds: boolean;
}

export function vehicleUrl(origin: string, id: string): string {
  return `${origin}/vehicule/${encodeURIComponent(id)}`;
}

/** Null quand on ne peut pas composer au moins 3 titres et 2 descriptions. */
export function buildAdContent(c: Candidate, o: TextOptions): AdContent | null {
  const model = cleanField(c.familyLabel);
  const city = cleanField(o.city);
  const dealer = cleanField(o.dealerName);

  const headlines = buildFitted(
    [
      `${model} ${c.year} usagé`,
      o.priceInAds ? `${PRICE_PREFIX}${formatPrice(c.priceCad)}` : null,
      c.boxFeet ? `Fourgon de ${c.boxFeet} pieds` : null,
      dealer,
      `Camion à ${city}`,
      "Voir les photos et le prix",
      // Réserves, quand un gabarit plus haut est absent ou trop long.
      `${model} usagé à ${city}`,
      "Demandez une soumission",
      "Camion usagé à voir",
    ],
    HEADLINE_MAX,
    5,
  );

  const descriptions = buildFitted(
    [
      `Consultez les photos et les détails de ce ${model} à ${city}.`,
      "Demandez une soumission ou appelez notre équipe pour vérifier la disponibilité.",
      `${model} ${c.year} usagé présenté par ${dealer}, à ${city}.`,
      "Photos, prix et détails sur la fiche du camion. Contactez notre équipe.",
    ],
    DESCRIPTION_MAX,
    3,
  );

  if (headlines.length < 3 || descriptions.length < 2) return null;

  const [path1] = buildFitted([c.make], PATH_MAX, 1);
  const [path2] = buildFitted([c.model], PATH_MAX, 1);

  return {
    headlines,
    descriptions,
    path1: path1 ?? "",
    path2: path2 ?? "",
    finalUrl: vehicleUrl(o.publicOrigin, c.id),
  };
}
