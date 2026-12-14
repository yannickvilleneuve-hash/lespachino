import { contentHash } from "./desired";
import { keywordKey } from "./keywords";
import { PRICE_PREFIX } from "./text";
import type {
  DesiredGroup,
  DesiredState,
  ManagedResource,
  ObservedState,
  PauseReason,
  Plan,
  PlanOperation,
  RemoteStatus,
  ResourceType,
} from "./types";

/**
 * PUR: état désiré + état Google + décisions locales → plan trié et expliqué.
 *
 * Décisions locales respectées:
 *  - une ressource que nous avions créée et qui a disparu n'est jamais recréée;
 *  - une pause manuelle n'est jamais défaite;
 *  - un texte modifié à la main n'est jamais réécrit;
 *  - on n'active que ce que le module a lui-même mis en pause.
 */

export interface PauseCause {
  reason: PauseReason;
  detail: string;
}

export interface PlanInput {
  desired: DesiredState;
  observed: ObservedState;
  managed: ManagedResource[];
  campaignResourceName: string;
  /** Statut des nouveaux éléments, et autorisation d'activer les existants. */
  activate: boolean;
  /** Pourquoi une annonce gérée n'est plus désirée. Null = on la garde. */
  pauseCause: (vehicleId: string, key: string) => PauseCause | null;
  /** Créations à ne pas retenter tant qu'elles ne sont pas réconciliées. */
  uncertainKeys: Set<string>;
  /** Clés pour lesquelles le journal atteste une écriture de notre part. */
  journaledKeys: Set<string>;
  /** Changements de statut que nous avons tentés (hors refus explicites). */
  statusIntents: Map<string, { status: RemoteStatus; at: string }>;
  /** Empreintes que nous avons nous-mêmes tenté d'écrire. */
  writtenHashes: Set<string>;
}

export interface PlanOutput {
  plan: Plan;
  /** Lignes locales à écrire sans mutation Google (adoption, pause manuelle…). */
  records: ManagedResource[];
}

export const keywordResourceKey = (groupKey: string, k: { text: string; matchType: string }) =>
  `${groupKey}|${keywordKey(k)}`;

const ACTION_ORDER = { pause: 0, update: 1, create: 2, enable: 3 } as const;
const TYPE_ORDER = { ad_group: 0, ad: 1, keyword: 2, negative: 3 } as const;

export function sortOperations(ops: PlanOperation[]): PlanOperation[] {
  return [...ops].sort(
    (a, b) =>
      ACTION_ORDER[a.action] - ACTION_ORDER[b.action] ||
      TYPE_ORDER[a.type] - TYPE_ORDER[b.type] ||
      a.key.localeCompare(b.key),
  );
}

export function buildPlan(input: PlanInput): PlanOutput {
  const { desired, observed, activate } = input;
  const operations: PlanOperation[] = [];
  const conflicts: Plan["conflicts"] = [];
  const notes: string[] = [];
  const records: ManagedResource[] = [];
  const newStatus = activate ? "ENABLED" : "PAUSED";

  const local = new Map(input.managed.map((m) => [`${m.type}:${m.key}`, m]));
  const known = (type: ResourceType, key: string) => local.get(`${type}:${key}`);

  const op = (
    o: Omit<PlanOperation, "id" | "vehicleId" | "groupKey"> &
      Partial<Pick<PlanOperation, "vehicleId" | "groupKey">>,
  ) => operations.push({ vehicleId: null, groupKey: null, ...o, id: `${o.action}:${o.type}:${o.key}` });

  /**
   * Rapproche la décision locale de ce que Google montre. Retourne la ligne à
   * jour; `manualHold` y traduit une intervention humaine.
   */
  const reconcile = (
    type: ResourceType,
    key: string,
    remote: { resourceName: string; status: RemoteStatus },
    vehicleId: string | null,
    contentHashNow: string | null,
  ): ManagedResource => {
    const prior = known(type, key);
    let row: ManagedResource;
    if (!prior) {
      const ours = input.journaledKeys.has(`${type}:${key}`);
      row = {
        accountId: observed.account.customerId,
        campaignId: observed.campaign.id,
        type,
        key,
        vehicleId,
        resourceName: remote.resourceName,
        contentHash: contentHashNow,
        appliedStatus: remote.status,
        observedStatus: remote.status,
        pauseReason: null,
        // Adoption sans trace au journal: on ne sait pas qui l'a mise en pause.
        manualHold: !ours && remote.status === "PAUSED",
        lastOperationAt: new Date(0).toISOString(),
      };
      if (row.manualHold) conflicts.push({ type, key, reason: "ressource marquée mais inconnue localement: laissée en pause" });
    } else {
      row = { ...prior, observedStatus: remote.status, resourceName: remote.resourceName };
      // Notre écriture, appliquée mais non enregistrée: ce n'est pas un humain.
      const intent = input.statusIntents.get(`${type}:${key}`);
      // Comparer des instants: Postgres et JavaScript n'écrivent pas les dates pareil.
      const fresh = intent !== undefined && Date.parse(intent.at) > Date.parse(prior.lastOperationAt);
      if (remote.status !== prior.appliedStatus && fresh && intent.status === remote.status) {
        row.appliedStatus = remote.status;
        row.lastOperationAt = intent.at;
      } else if (remote.status === prior.appliedStatus) {
        // Tentative jamais appliquée: périmée, elle ne doit pas servir plus tard
        // à faire passer une vraie pause manuelle pour la nôtre.
        if (fresh) row.lastOperationAt = intent.at;
      } else {
        if (remote.status === "PAUSED") {
          row.manualHold = true;
          row.appliedStatus = "PAUSED";
        } else if (remote.status === "ENABLED") {
          row.manualHold = false;
          row.appliedStatus = "ENABLED";
          row.pauseReason = null;
        }
      }
      if (row.manualHold) conflicts.push({ type, key, reason: "suspendue manuellement dans Google Ads: décision conservée" });
    }
    records.push(row);
    return row;
  };

  const goneByHand = (type: ResourceType, key: string): boolean => {
    if (!known(type, key)) return false;
    conflicts.push({ type, key, reason: "supprimée dans Google Ads: non recréée" });
    return true;
  };

  const pendingReconcile = (type: ResourceType, key: string): boolean => {
    if (!input.uncertainKeys.has(`${type}:${key}`)) return false;
    notes.push(`${type} ${key}: création au sort inconnu, réconciliation en attente`);
    return true;
  };

  /* Groupes et mots-clés -------------------------------------------- */

  const groupByMarker = new Map(
    observed.adGroups.filter((g) => g.marker && g.status !== "REMOVED").map((g) => [g.marker!, g]),
  );
  const groupByName = new Map(observed.adGroups.map((g) => [g.resourceName, g]));
  const findGroup = (key: string) => {
    const prior = known("ad_group", key);
    const byId = prior ? groupByName.get(prior.resourceName) : undefined;
    if (byId && byId.status !== "REMOVED") return byId;
    return groupByMarker.get(key);
  };

  const usableGroups = new Map<string, DesiredGroup>();
  for (const group of desired.groups) {
    const remote = findGroup(group.key);
    if (!remote) {
      if (goneByHand("ad_group", group.key) || pendingReconcile("ad_group", group.key)) continue;
      usableGroups.set(group.key, group);
      op({ action: "create", type: "ad_group", key: group.key, groupKey: group.key, group, status: newStatus, reason: "nouvelle famille en stock" });
      for (const keyword of group.keywords) {
        op({ action: "create", type: "keyword", key: keywordResourceKey(group.key, keyword), groupKey: group.key, keyword, status: newStatus, reason: "mot-clé du nouveau groupe" });
      }
      continue;
    }
    usableGroups.set(group.key, group);
    const row = reconcile("ad_group", group.key, remote, null, null);
    if (remote.finalUrlSuffix !== group.finalUrlSuffix) {
      op({ action: "update", type: "ad_group", key: group.key, groupKey: group.key, group, resourceName: remote.resourceName, reason: "suffixe de suivi à corriger" });
    }
    if (activate && !row.manualHold && remote.status === "PAUSED") {
      op({ action: "enable", type: "ad_group", key: group.key, groupKey: group.key, status: "ENABLED", resourceName: remote.resourceName, reason: "stock disponible" });
    }

    const remoteKeywords = new Map(
      observed.keywords
        .filter((k) => k.adGroupResourceName === remote.resourceName && k.status !== "REMOVED")
        .map((k) => [keywordKey(k), k]),
    );
    for (const keyword of group.keywords) {
      const key = keywordResourceKey(group.key, keyword);
      const found = remoteKeywords.get(keywordKey(keyword));
      if (!found) {
        if (goneByHand("keyword", key) || pendingReconcile("keyword", key)) continue;
        op({ action: "create", type: "keyword", key, groupKey: group.key, keyword, resourceName: remote.resourceName, status: newStatus, reason: "mot-clé manquant" });
        continue;
      }
      const kw = reconcile("keyword", key, found, null, null);
      if (activate && !kw.manualHold && found.status === "PAUSED") {
        op({ action: "enable", type: "keyword", key, groupKey: group.key, status: "ENABLED", resourceName: found.resourceName, reason: "activation du groupe" });
      }
    }
  }

  /* Annonces -------------------------------------------------------- */

  const adsByResource = new Map(observed.ads.map((a) => [a.resourceName, a]));
  const adsByMarker = new Map(
    observed.ads.filter((a) => a.marker && a.status !== "REMOVED").map((a) => [a.marker!, a]),
  );
  const findAd = (key: string) => {
    const prior = known("ad", key);
    const byId = prior ? adsByResource.get(prior.resourceName) : undefined;
    if (byId && byId.status !== "REMOVED") return byId;
    return adsByMarker.get(key);
  };

  const desiredAdKeys = new Set<string>();
  for (const ad of desired.ads) {
    desiredAdKeys.add(ad.key);
    const remote = findAd(ad.key);
    if (!remote) {
      if (!usableGroups.has(ad.groupKey)) continue;
      if (goneByHand("ad", ad.key) || pendingReconcile("ad", ad.key)) continue;
      const group = findGroup(ad.groupKey);
      op({ action: "create", type: "ad", key: ad.key, vehicleId: ad.vehicleId, groupKey: ad.groupKey, content: ad.content, contentHash: ad.hash, resourceName: group?.resourceName, status: newStatus, reason: "camion admissible sans annonce" });
      continue;
    }
    const remoteHash = contentHash(remote.content);
    const row = reconcile("ad", ad.key, remote, ad.vehicleId, remoteHash);
    // Contenu que nous avons écrit (ou voulu) sans pouvoir le noter: à nous.
    if (remoteHash === ad.hash || input.writtenHashes.has(remoteHash)) row.contentHash = remoteHash;
    const editedByHand = row.contentHash !== null && row.contentHash !== remoteHash;
    const shownPrice = remote.content.headlines.find((h) => h.startsWith(PRICE_PREFIX));
    const stalePrice = shownPrice !== undefined && !ad.content.headlines.includes(shownPrice);
    if (editedByHand) {
      conflicts.push({ type: "ad", key: ad.key, reason: "texte modifié dans Google Ads: non réécrit" });
      if (stalePrice && remote.status === "ENABLED") {
        op({ action: "pause", type: "ad", key: ad.key, vehicleId: ad.vehicleId, groupKey: ad.groupKey, status: "PAUSED", resourceName: remote.resourceName, pauseReason: "price_stale", reason: "prix affiché périmé" });
      }
    } else if (remoteHash !== ad.hash) {
      op({ action: "update", type: "ad", key: ad.key, vehicleId: ad.vehicleId, groupKey: ad.groupKey, content: ad.content, contentHash: ad.hash, resourceName: remote.resourceName, adResourceName: remote.adResourceName, reason: "contenu de l'annonce changé" });
    }
    if (remote.approvalStatus === "DISAPPROVED") {
      conflicts.push({ type: "ad", key: ad.key, reason: `refusée par Google (${remote.policyTopics.join(", ") || "motif non précisé"}): à corriger à la source, jamais contournée` });
    } else if (activate && !row.manualHold && !editedByHand && remote.status === "PAUSED") {
      op({ action: "enable", type: "ad", key: ad.key, vehicleId: ad.vehicleId, groupKey: ad.groupKey, status: "ENABLED", resourceName: remote.resourceName, reason: row.pauseReason ? "retour en stock" : "mise en service" });
    }
  }

  // Annonces gérées qui ne sont plus désirées.
  const enabledAfter = new Map<string, number>();
  for (const prior of input.managed.filter((m) => m.type === "ad")) {
    if (desiredAdKeys.has(prior.key)) continue;
    const remote = findAd(prior.key);
    if (!remote) continue;
    const row = reconcile("ad", prior.key, remote, prior.vehicleId, prior.contentHash);
    const cause = prior.vehicleId ? input.pauseCause(prior.vehicleId, prior.key) : null;
    if (!cause) {
      // Fiche douteuse, sous le délai de grâce: l'annonce reste.
      if (remote.status === "ENABLED") {
        enabledAfter.set(remote.adGroupResourceName, (enabledAfter.get(remote.adGroupResourceName) ?? 0) + 1);
      }
      continue;
    }
    if (remote.status === "ENABLED") {
      op({ action: "pause", type: "ad", key: prior.key, vehicleId: prior.vehicleId, status: "PAUSED", resourceName: remote.resourceName, pauseReason: cause.reason, reason: cause.detail });
    } else if (row.pauseReason !== cause.reason) {
      row.pauseReason = cause.reason;
    }
  }

  // Groupes gérés sans plus aucune annonce désirée.
  for (const prior of input.managed.filter((m) => m.type === "ad_group")) {
    if (usableGroups.has(prior.key) || desired.groups.some((g) => g.key === prior.key)) continue;
    const remote = findGroup(prior.key);
    if (!remote) continue;
    reconcile("ad_group", prior.key, remote, null, null);
    if (remote.status === "ENABLED" && !enabledAfter.get(remote.resourceName)) {
      op({ action: "pause", type: "ad_group", key: prior.key, groupKey: prior.key, status: "PAUSED", resourceName: remote.resourceName, pauseReason: "group_empty", reason: "dernier camion de la famille sorti" });
    }
  }

  /* Exclusions de campagne ------------------------------------------ */

  const remoteNegatives = new Set(observed.negatives.map(keywordKey));
  for (const n of desired.negatives) {
    const key = keywordKey(n);
    if (remoteNegatives.has(key)) continue;
    if (goneByHand("negative", key) || pendingReconcile("negative", key)) continue;
    op({ action: "create", type: "negative", key, keyword: n, reason: "exclusion de campagne" });
  }

  /* Ressources étrangères ------------------------------------------- */

  const managedGroupNames = new Set(records.filter((r) => r.type === "ad_group").map((r) => r.resourceName));
  const foreign = observed.adGroups.filter((g) => g.status !== "REMOVED" && !g.marker && !managedGroupNames.has(g.resourceName));
  if (foreign.length > 0) {
    notes.push(`${foreign.length} groupe(s) non géré(s) dans la campagne, laissés intacts: ${foreign.map((g) => g.name).join(", ")}`);
  }
  const managedKeywords = new Set(desired.groups.flatMap((g) => g.keywords.map(keywordKey)));
  const overlap = observed.keywords.filter(
    (k) => foreign.some((g) => g.resourceName === k.adGroupResourceName) && managedKeywords.has(keywordKey(k)),
  );
  if (overlap.length > 0) notes.push(`chevauchement de mots-clés avec des groupes non gérés: ${overlap.map((k) => k.text).join(", ")}`);

  return {
    records,
    plan: {
      operations: sortOperations(operations),
      blocked: [],
      conflicts,
      exclusions: desired.exclusions,
      queued: desired.queued,
      notes,
    },
  };
}
