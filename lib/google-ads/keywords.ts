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

/** Mots-clés communs à un groupe marque + modèle. Aucune requête large. */
export function groupKeywords(familyLabel: string): Keyword[] {
  const f = familyLabel.toLocaleLowerCase("fr-CA");
  return dedupeKeywords(
    [`${f} à vendre`, `${f} usagé`].flatMap((text) =>
      MATCH_TYPES.map((matchType) => ({ text, matchType })),
    ),
  );
}

/**
 * Exclusions de campagne (expression). Volontairement étroites: « achat camion
 * après location » doit rester admissible.
 */
export const NEGATIVE_KEYWORDS: Keyword[] = [
  "offre emploi",
  "offre d'emploi",
  "emploi chauffeur",
  "manuel atelier",
  "manuel d'atelier",
  "pièces détachées",
  "pièces usagées",
  "camion miniature",
  "camion jouet",
  "location de camion",
  "camion à louer",
].map((text) => ({ text, matchType: "PHRASE" as const }));

/**
 * Règle de Google pour une exclusion « expression »: la suite de mots exacte,
 * dans l'ordre, sans variantes proches.
 */
export function negativeBlocks(query: string, negatives: Keyword[] = NEGATIVE_KEYWORDS): boolean {
  const words = (s: string) => ` ${s.toLocaleLowerCase("fr-CA").split(/\s+/).join(" ")} `;
  const q = words(query);
  return negatives.some((n) => q.includes(words(n.text)));
}

/** Proposées dans le rapport seulement, faute de page de destination filtrée. */
export const GENERIC_PROPOSALS = [
  "camion cube 20 pieds",
  "camion fourgon usagé saguenay",
  "camion commercial usagé chicoutimi",
];
