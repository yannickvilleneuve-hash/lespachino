import { truncationReason } from "@/lib/catalog/quality";
import type { Candidate, CatalogRecord } from "./types";

/**
 * Admissibilité au pilote. Le titre LesPAC sert uniquement à RECONNAÎTRE le
 * modèle (et la longueur d'un fourgon écrite en toutes lettres); il n'est jamais
 * recopié dans une annonce.
 */

const MODEL_PATTERNS: Record<string, RegExp> = {
  hino: /\b(155|195|238|258|268|338|358|XL7|XL8|L6|L7|L8)(?:DC|H)?\b/gi,
  isuzu: /\b(NPR|NQR|NRR|FTR|FVR)(?:[- ]?(?:HD|XD))?\b/gi,
};

const NOT_A_TRUCK = /(remorque|pour pi[eè]ces|bo[iî]te seule|fourgon seul|\bpi[eè]ces\b)/i;
const PRICE_MIN = 5_000;
const PRICE_MAX = 500_000;

export function recognizeModel(title: string, make: string): string[] {
  const pattern = MODEL_PATTERNS[make.toLowerCase()];
  if (!pattern) return [];
  return [...new Set([...title.matchAll(pattern)].map((m) => m[1].toUpperCase()))];
}

export function boxFeet(title: string): number | null {
  const m = title.match(/\bfourgon\s+(?:de\s+)?(\d{2})\s*(?:pieds|pi\b|')/i);
  const n = m ? Number(m[1]) : NaN;
  return n >= 10 && n <= 30 ? n : null;
}

export type Evaluation =
  | { eligible: true; candidate: Candidate }
  | {
      eligible: false;
      /**
       * `withdrawn`: retrait explicite. `incomplete`: donnée manquante, peut-être
       * passagère. `excluded`: hors du pilote.
       */
      category: "withdrawn" | "incomplete" | "excluded";
      reason: string;
    };

export function evaluateVehicle(
  record: CatalogRecord,
  opts: { makes: string[]; now: Date },
): Evaluation {
  const v = record.vehicle;
  const no = (category: "withdrawn" | "incomplete" | "excluded", reason: string): Evaluation => ({
    eligible: false,
    category,
    reason,
  });

  if (record.status === "sold") return no("withdrawn", "annonce retirée de LesPAC");
  if (!v.isVehicle) return no("excluded", "pas un véhicule (catégorie pièces, boîte ou remorque)");
  if (NOT_A_TRUCK.test(v.title)) return no("excluded", "le titre désigne des pièces ou un équipement seul");
  if (v.isNew) return no("excluded", "véhicule neuf");

  const make = opts.makes.find((m) => m.toLowerCase() === v.make.trim().toLowerCase());
  if (!make) return no("excluded", `marque hors pilote (${v.make || "inconnue"})`);

  const fromTitle = recognizeModel(v.title, make);
  if (fromTitle.length === 0) return no("excluded", "modèle non reconnu dans le titre");
  if (fromTitle.length > 1) return no("excluded", `fiche ambiguë: plusieurs modèles (${fromTitle.join(", ")})`);
  const model = fromTitle[0];
  const fromAttr = recognizeModel(v.model, make);
  if (fromAttr.length > 0 && !fromAttr.includes(model)) {
    return no("excluded", `fiche ambiguë: titre ${model} mais champ modèle ${fromAttr.join(", ")}`);
  }
  const truncated = truncationReason(v);
  if (truncated) return no("excluded", `fiche ambiguë: ${truncated}`);

  const year = v.year;
  if (year === null || !Number.isInteger(year) || year < 1995 || year > opts.now.getUTCFullYear() + 1) {
    return no("incomplete", "année absente ou invraisemblable");
  }
  if (v.photoUrls.length === 0) return no("incomplete", "aucune photo");
  if (v.priceCad === null) return no("excluded", "prix à discuter");
  if (!Number.isFinite(v.priceCad) || v.priceCad < PRICE_MIN || v.priceCad > PRICE_MAX) {
    return no("excluded", `prix non fiable (${v.priceCad})`);
  }
  if (!/^\d+$/.test(v.id)) return no("excluded", "identifiant LesPAC invalide");

  return {
    eligible: true,
    candidate: {
      id: v.id,
      make,
      model,
      familyKey: `${make}-${model}`.toLowerCase(),
      familyLabel: `${make} ${model}`,
      year,
      priceCad: v.priceCad,
      boxFeet: boxFeet(v.title),
      firstSeenAt: record.firstSeenAt,
    },
  };
}
