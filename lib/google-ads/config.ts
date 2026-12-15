import { DEFAULT_API_VERSION } from "./constants";

export const MODES = ["off", "plan", "validate", "stage", "live", "pause"] as const;
export type AdsMode = (typeof MODES)[number];

export interface AdsCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Optionnel: les jetons développeur sont abolis depuis le 2026-09-09. */
  developerToken: string | null;
  loginCustomerId: string | null;
}

export interface AdsConfig {
  mode: AdsMode;
  apiVersion: string;
  customerId: string | null;
  campaignId: string | null;
  credentials: AdsCredentials | null;
  reportTo: string | null;
  allowEnable: boolean;
  publicOrigin: string;
  dealerName: string;
  city: string;
  makes: string[];
  priceInAds: boolean;
  /** Groupe « camions cube » vers la page filtrée. */
  genericGroup: boolean;
  cpcCeilingMicros: number;
  monthlyCapMicros: number;
  intervalSec: number;
  maxOpsPerRun: number;
  maxOpsPerDay: number;
  /** Heures avant de suspendre une annonce dont la fiche reste douteuse. */
  maxDoubtHours: number;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function text(env: Env, key: string): string | null {
  const v = env[key]?.trim();
  return v ? v : null;
}

function bool(env: Env, key: string): boolean {
  const v = text(env, key);
  if (v === null || v === "false") return false;
  if (v === "true") return true;
  throw new ConfigError(`${key} doit valoir "true" ou "false"`);
}

function positive(env: Env, key: string, fallback: number): number {
  const v = text(env, key);
  if (v === null) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new ConfigError(`${key} doit être un nombre positif`);
  return n;
}

/** « 123-456-7890 » → « 1234567890 ». */
function accountId(env: Env, key: string): string | null {
  const v = text(env, key);
  if (v === null) return null;
  const digits = v.replace(/-/g, "");
  if (!/^\d+$/.test(digits)) throw new ConfigError(`${key} doit être numérique`);
  return digits;
}

export function parseMode(raw: string | undefined): AdsMode {
  const v = raw?.trim();
  if (!v) return "off";
  if ((MODES as readonly string[]).includes(v)) return v as AdsMode;
  throw new ConfigError(`GOOGLE_ADS_MODE inconnu: "${v}" (attendu: ${MODES.join(", ")})`);
}

/** Origine publique des fiches: même réglage que les courriels de lead et les feeds. */
/**
 * Origine des URL finales des annonces. Volontairement distincte de
 * FEED_ORIGIN: celle-ci peut passer par une redirection vers un autre domaine
 * (ex. camion-hino.ca/stock → feeds.hinochicoutimi.com), ce que Google Ads
 * refuse. Ici, l'adresse qui sert la fiche directement, sans chemin.
 */
export function publicOriginFrom(env: Env): string {
  const raw = text(env, "GOOGLE_ADS_PUBLIC_ORIGIN") ?? "https://feeds.hinochicoutimi.com";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("GOOGLE_ADS_PUBLIC_ORIGIN n'est pas une URL valide");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new ConfigError("GOOGLE_ADS_PUBLIC_ORIGIN doit être une origine HTTPS sans identifiants");
  }
  if (url.pathname.replace(/\/+$/, "") !== "" || url.search || url.hash) {
    throw new ConfigError("GOOGLE_ADS_PUBLIC_ORIGIN doit être une origine seule (sans chemin): l'adresse qui sert /vehicule/<id> sans redirection");
  }
  return url.origin;
}

export function loadAdsConfig(env: Env): AdsConfig {
  const mode = parseMode(env.GOOGLE_ADS_MODE);

  const clientId = text(env, "GOOGLE_ADS_CLIENT_ID");
  const clientSecret = text(env, "GOOGLE_ADS_CLIENT_SECRET");
  const refreshToken = text(env, "GOOGLE_ADS_REFRESH_TOKEN");
  const credentials =
    clientId && clientSecret && refreshToken
      ? {
          clientId,
          clientSecret,
          refreshToken,
          developerToken: text(env, "GOOGLE_ADS_DEVELOPER_TOKEN"),
          loginCustomerId: accountId(env, "GOOGLE_ADS_LOGIN_CUSTOMER_ID"),
        }
      : null;

  const apiVersion = text(env, "GOOGLE_ADS_API_VERSION") ?? DEFAULT_API_VERSION;
  if (!/^v\d+$/.test(apiVersion)) {
    throw new ConfigError('GOOGLE_ADS_API_VERSION doit avoir la forme "v26"');
  }

  return {
    mode,
    apiVersion,
    customerId: accountId(env, "GOOGLE_ADS_CUSTOMER_ID"),
    campaignId: accountId(env, "GOOGLE_ADS_CAMPAIGN_ID"),
    credentials,
    reportTo: text(env, "GOOGLE_ADS_REPORT_TO"),
    allowEnable: bool(env, "GOOGLE_ADS_ALLOW_ENABLE"),
    publicOrigin: publicOriginFrom(env),
    dealerName: text(env, "DEALER_NAME") ?? "Centre du camion Hino",
    city: text(env, "DEALER_CITY") ?? "Chicoutimi",
    makes: (text(env, "GOOGLE_ADS_MAKES") ?? "Hino,Isuzu")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean),
    priceInAds: bool(env, "GOOGLE_ADS_PRICE_IN_ADS"),
    genericGroup: text(env, "GOOGLE_ADS_GENERIC_GROUP") === null || bool(env, "GOOGLE_ADS_GENERIC_GROUP"),
    cpcCeilingMicros: Math.round(positive(env, "GOOGLE_ADS_CPC_CEILING_CAD", 2.5) * 100) * 10_000,
    monthlyCapMicros: Math.round(positive(env, "GOOGLE_ADS_MONTHLY_CAP_CAD", 150) * 100) * 10_000,
    intervalSec: Math.max(900, positive(env, "GOOGLE_ADS_INTERVAL_SEC", 1800)),
    maxOpsPerRun: positive(env, "GOOGLE_ADS_MAX_OPS_PER_RUN", 60),
    maxOpsPerDay: positive(env, "GOOGLE_ADS_MAX_OPS_PER_DAY", 500),
    maxDoubtHours: positive(env, "GOOGLE_ADS_MAX_DOUBT_HOURS", 24),
  };
}

/** Exigé par tout mode qui parle à Google. */
export function requireTarget(cfg: AdsConfig): { customerId: string; campaignId: string } {
  if (!cfg.customerId || !cfg.campaignId) {
    throw new ConfigError("GOOGLE_ADS_CUSTOMER_ID et GOOGLE_ADS_CAMPAIGN_ID sont requis");
  }
  return { customerId: cfg.customerId, campaignId: cfg.campaignId };
}

export function requireCredentials(cfg: AdsConfig): AdsCredentials {
  if (!cfg.credentials) {
    throw new ConfigError(
      "GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET et GOOGLE_ADS_REFRESH_TOKEN sont requis",
    );
  }
  return cfg.credentials;
}
