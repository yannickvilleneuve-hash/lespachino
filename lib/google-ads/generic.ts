import type { CatalogVehicle } from "@/lib/catalog/types";
import { DESCRIPTION_MAX, HEADLINE_MAX, PATH_MAX } from "./constants";
import { buildFitted, cleanField, type TextOptions } from "./text";
import type { AdContent } from "./types";

/**
 * Groupe « camions cube »: les requêtes génériques (« camion cube 20 pieds »,
 * environ 210 recherches/mois au Québec) mènent à une page filtrée plutôt qu'à
 * une fiche. Il existe tant qu'au moins un camion cube usagé est en ligne.
 */

/** Identifiant de la page dans le marqueur `data-vehicle-id`, et segment d'URL. */
export const GENERIC_PAGE_ID = "camions-cube";
export const GENERIC_GROUP_KEY = "grp-generique-cube";
export const GENERIC_AD_KEY = "ad-generique-cube";

const BOX = /\b(fourgon|cube|box)\b/i;
const NOT_A_TRUCK = /(remorque|pour pi[eè]ces|bo[iî]te seule|fourgon seul)/i;

/** Partagé avec app/vehicule/camions-cube: la page et l'annonce disent la même chose. */
export function isUsedBoxTruck(v: CatalogVehicle): boolean {
  return v.isVehicle && !v.isNew && BOX.test(v.title) && !NOT_A_TRUCK.test(v.title);
}

export function genericUrl(origin: string): string {
  return `${origin}/vehicule/${GENERIC_PAGE_ID}`;
}

/** Sans marque, sans prix, sans promesse: la page peut montrer toute marque. */
export function buildGenericContent(o: TextOptions): AdContent | null {
  const city = cleanField(o.city);
  const dealer = cleanField(o.dealerName);
  const headlines = buildFitted(
    [
      "Camions cube usagés",
      "Camion cube à vendre",
      dealer,
      `Camion à ${city}`,
      "Voir les camions disponibles",
      "Fourgons usagés en inventaire",
      "Demandez une soumission",
    ],
    HEADLINE_MAX,
    5,
  );
  const descriptions = buildFitted(
    [
      `Camions cube et fourgons usagés en inventaire à ${city}. Photos et prix en ligne.`,
      "Demandez une soumission ou appelez notre équipe pour vérifier la disponibilité.",
      `Camions commerciaux usagés présentés par ${dealer}, à ${city}.`,
    ],
    DESCRIPTION_MAX,
    3,
  );
  if (headlines.length < 3 || descriptions.length < 2) return null;
  const [path1] = buildFitted(["camions"], PATH_MAX, 1);
  const [path2] = buildFitted(["cube"], PATH_MAX, 1);
  return { headlines, descriptions, path1: path1 ?? "", path2: path2 ?? "", finalUrl: genericUrl(o.publicOrigin) };
}
