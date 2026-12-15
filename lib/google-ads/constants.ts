/**
 * Valeurs vérifiées dans la documentation officielle le 2026-12-14.
 * Sources et détails: docs/google-ads.md, section « Version testée ».
 */
export const DEFAULT_API_VERSION = "v26";
export const API_BASE = "https://googleads.googleapis.com";
export const OAUTH_TOKEN_URL = "https://www.googleapis.com/oauth2/v3/token";

/** geotargets-2026-10-06.csv: "20123","Quebec","Quebec,Canada", Province. */
export const QUEBEC_GEO_TARGET = "geoTargetConstants/20123";
/** Codes de langue Google Ads: français = 1002. */
export const FRENCH_LANGUAGE = "languageConstants/1002";

/** « 3 enabled responsive search ads per ad group » (support.google.com/google-ads/answer/6372658). */
export const MAX_ENABLED_RSA_PER_GROUP = 3;
export const HEADLINE_MAX = 30;
export const DESCRIPTION_MAX = 90;
export const PATH_MAX = 15;

/** Budget quotidien moyen imposé: 9,86 CAD (≈ 299,74 CAD sur 30,4 jours). */
export const DAILY_BUDGET_MICROS = 9_860_000;

export const SPEND_ALERT_RATIO = 0.8;
export const SPEND_PAUSE_RATIO = 0.95;

/** Chute « massive »: au moins 40 % des véhicules sur une base d'au moins cinq. */
export const MASS_DROP_RATIO = 0.4;
export const MASS_DROP_MIN_BASE = 5;
export const OUTAGE_PAUSE_MS = 24 * 3600 * 1000;

/** Fiche avérée retirée: au-delà, suspendre même si le catalogue est gelé. */
export const CONFIRMED_GONE_MAX_HOLD_MS = 2 * 3600 * 1000;
export const PAGE_CONCURRENCY = 5;

/** Délai pendant lequel une création au sort inconnu bloque toute nouvelle tentative. */
export const UNCERTAIN_HOLD_MS = 10 * 60 * 1000;

/** Clé du paramètre d'URL personnalisé qui marque la propriété du module (max 16 car.). */
export const OWNER_PARAM = "pm";

export const REPORT_TIME_ZONE = "America/Toronto";
export const REPORT_HOUR = 8;
