import type { CatalogVehicle } from "@/lib/catalog/types";
import type { SyncHealth } from "@/lib/catalog/read";

/* ---------------------------------------------------------------- */
/* Catalogue                                                         */
/* ---------------------------------------------------------------- */

export interface CatalogRecord {
  vehicle: CatalogVehicle;
  status: "online" | "sold";
  firstSeenAt: string;
  lastSeenAt: string;
  soldAt: string | null;
}

export interface CatalogSnapshot {
  /** `catalog_sync.ran_at`: identifiant du cycle de synchronisation terminé. */
  cycleId: string | null;
  health: SyncHealth;
  /** Faux si un cycle écrivait pendant la lecture. */
  stable: boolean;
  records: CatalogRecord[];
}

export interface Candidate {
  id: string;
  make: string;
  model: string;
  familyKey: string;
  familyLabel: string;
  year: number;
  priceCad: number;
  /** Longueur de fourgon écrite en toutes lettres dans le titre, sinon null. */
  boxFeet: number | null;
  firstSeenAt: string;
}

export interface Exclusion {
  vehicleId: string;
  title: string;
  reason: string;
}

/* ---------------------------------------------------------------- */
/* État désiré                                                       */
/* ---------------------------------------------------------------- */

export type MatchType = "EXACT" | "PHRASE";
export interface Keyword {
  text: string;
  matchType: MatchType;
}

export interface AdContent {
  headlines: string[];
  descriptions: string[];
  path1: string;
  path2: string;
  finalUrl: string;
}

export interface DesiredGroup {
  key: string;
  name: string;
  finalUrlSuffix: string;
  keywords: Keyword[];
}

export interface DesiredAd {
  key: string;
  vehicleId: string;
  groupKey: string;
  content: AdContent;
  hash: string;
}

export interface DesiredState {
  groups: DesiredGroup[];
  ads: DesiredAd[];
  negatives: Keyword[];
  exclusions: Exclusion[];
  /** Admissibles mais hors capacité du groupe. */
  queued: Exclusion[];
}

/* ---------------------------------------------------------------- */
/* État observé chez Google                                          */
/* ---------------------------------------------------------------- */

export type RemoteStatus = "ENABLED" | "PAUSED" | "REMOVED";

export interface ObservedAccount {
  customerId: string;
  currencyCode: string;
  timeZone: string;
  testAccount: boolean;
  finalUrlSuffix: string | null;
  autoTaggingEnabled: boolean;
}

export interface ObservedBudget {
  resourceName: string;
  amountMicros: number;
  explicitlyShared: boolean;
  referenceCount: number;
  period: string;
}

export interface ObservedCampaign {
  id: string;
  resourceName: string;
  status: RemoteStatus;
  channelType: string;
  targetGoogleSearch: boolean;
  targetSearchNetwork: boolean;
  targetContentNetwork: boolean;
  targetPartnerSearchNetwork: boolean;
  positiveGeoTargetType: string;
  geoTargets: string[];
  languages: string[];
  biddingStrategyType: string;
  cpcCeilingMicros: number | null;
  finalUrlSuffix: string | null;
  euPoliticalAdvertising: string;
  budget: ObservedBudget;
}

export interface ObservedAdGroup {
  resourceName: string;
  name: string;
  status: RemoteStatus;
  marker: string | null;
  finalUrlSuffix: string | null;
}

export interface ObservedAd {
  /** customers/C/adGroupAds/G~A */
  resourceName: string;
  /** customers/C/ads/A */
  adResourceName: string;
  adGroupResourceName: string;
  status: RemoteStatus;
  marker: string | null;
  content: AdContent;
  approvalStatus: string | null;
  reviewStatus: string | null;
  policyTopics: string[];
}

export interface ObservedKeyword {
  resourceName: string;
  adGroupResourceName: string;
  text: string;
  matchType: string;
  status: RemoteStatus;
}

export interface ObservedNegative {
  resourceName: string;
  text: string;
  matchType: string;
}

export interface ObservedState {
  account: ObservedAccount;
  campaign: ObservedCampaign;
  adGroups: ObservedAdGroup[];
  ads: ObservedAd[];
  keywords: ObservedKeyword[];
  negatives: ObservedNegative[];
}

/* ---------------------------------------------------------------- */
/* Décisions locales                                                 */
/* ---------------------------------------------------------------- */

export type ResourceType = "ad_group" | "ad" | "keyword" | "negative";

export type PauseReason =
  | "vehicle_withdrawn"
  | "destination_unavailable"
  | "not_eligible"
  | "price_stale"
  | "group_empty"
  | "capacity";

export interface ManagedResource {
  accountId: string;
  campaignId: string;
  type: ResourceType;
  key: string;
  vehicleId: string | null;
  resourceName: string;
  contentHash: string | null;
  /** Dernier statut écrit par le module (ou accepté). */
  appliedStatus: RemoteStatus;
  observedStatus: RemoteStatus;
  pauseReason: PauseReason | null;
  /** Décision manuelle à respecter: ni réactivation, ni réécriture. */
  manualHold: boolean;
  lastOperationAt: string;
}

/* ---------------------------------------------------------------- */
/* Plan                                                              */
/* ---------------------------------------------------------------- */

export type PlanAction = "pause" | "update" | "create" | "enable";

export interface PlanOperation {
  /** Stable d'un passage à l'autre: action:type:clé. */
  id: string;
  action: PlanAction;
  type: ResourceType;
  key: string;
  vehicleId: string | null;
  groupKey: string | null;
  reason: string;
  pauseReason?: PauseReason;
  /** Statut visé (création et changements de statut). */
  status?: "ENABLED" | "PAUSED";
  resourceName?: string;
  adResourceName?: string;
  content?: AdContent;
  contentHash?: string;
  keyword?: Keyword;
  group?: DesiredGroup;
}

export interface Conflict {
  key: string;
  type: ResourceType;
  reason: string;
}

export interface Plan {
  operations: PlanOperation[];
  blocked: Array<{ operation: PlanOperation; reason: string }>;
  conflicts: Conflict[];
  exclusions: Exclusion[];
  queued: Exclusion[];
  notes: string[];
}
