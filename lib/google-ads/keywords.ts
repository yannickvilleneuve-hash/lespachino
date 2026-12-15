import type { Keyword, MatchType } from "./types";

/** Comparaison de texte: casse et espaces ignorés, accents conservés. */
export function keywordKey(k: { text: string; matchType: string }): string {
  return `${k.matchType}|${k.text.toLocaleLowerCase("fr-CA").replace(/\s+/g, " ").trim()}`;
}

export function dedupeKeywords(list: Keyword[]): Keyword[] {
  const seen = new Set<string>();
  return list.filter((k) => {
    const key = keywordKey(k);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const MATCH_TYPES: MatchType[] = ["EXACT", "PHRASE"];

/**
 * Mots-clés d'un groupe marque + modèle. Aucune requête large. Le nom de modèle
 * seul porte le volume (planificateur 2026-12-15: « hino 195 » 210/mois contre
 * ~10 pour « hino 195 à vendre »); les exclusions écartent pièces et neuf.
 */
export function groupKeywords(familyLabel: string): Keyword[] {
  const f = familyLabel.toLocaleLowerCase("fr-CA");
  return dedupeKeywords(
    [f, `${f} à vendre`, `${f} usagé`].flatMap((text) =>
      MATCH_TYPES.map((matchType) => ({ text, matchType })),
    ),
  );
}

/**
 * Exclusions de campagne (expression). Le nom de modèle seul attire pièces,
 * fiches techniques et camions neufs: on les écarte. « achat camion après
 * location » doit rester admissible (d'où « location camion », pas « location »).
 */
export const NEGATIVE_KEYWORDS: Keyword[] = [
  // Pièces et atelier
  "pièce",
  "pièces",
  "piece",
  "pieces",
  "parts",
  "manuel",
  "manual",
  "fiche technique",
  "spécifications",
  "specs",
  "filtre",
  "fusible",
  "voyant",
  "code erreur",
  "rappel",
  "recall",
  // Neuf (le pilote ne vise que l'occasion)
  "neuf",
  "new",
  // Location
  "location camion",
  "location de camion",
  "camion à louer",
  "louer",
  "u-haul",
  "uhaul",
  // Emploi et jouets
  "emploi",
  "jouet",
  "miniature",
  "lego",
].map((text) => ({ text, matchType: "PHRASE" as const }));

/** Groupe « camions cube »: requêtes génériques, vers la page filtrée. */
export const GENERIC_KEYWORDS: Keyword[] = dedupeKeywords([
  ...["camion cube", "camion fourgon", "camion commercial usagé"].map((text) => ({ text, matchType: "PHRASE" as const })),
  ...["camion cube", "camion cube usagé", "camion cube à vendre", "camion cube 16 pieds", "camion cube 20 pieds"].map(
    (text) => ({ text, matchType: "EXACT" as const }),
  ),
]);

/**
 * Règle de Google pour une exclusion « expression »: la suite de mots exacte,
 * dans l'ordre, sans variantes proches.
 */
export function negativeBlocks(query: string, negatives: Keyword[] = NEGATIVE_KEYWORDS): boolean {
  const words = (s: string) => ` ${s.toLocaleLowerCase("fr-CA").split(/\s+/).join(" ")} `;
  const q = words(query);
  return negatives.some((n) => q.includes(words(n.text)));
}

/** Proposées dans le rapport seulement (volume quasi nul au planificateur). */
export const GENERIC_PROPOSALS = ["camion usagé saguenay", "camion commercial usagé chicoutimi"];
