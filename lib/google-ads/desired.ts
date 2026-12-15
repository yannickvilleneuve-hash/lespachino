import { createHash } from "node:crypto";
import { MAX_ENABLED_RSA_PER_GROUP } from "./constants";
import { GENERIC_AD_KEY, GENERIC_GROUP_KEY, GENERIC_PAGE_ID } from "./generic";
import { GENERIC_KEYWORDS, groupKeywords, NEGATIVE_KEYWORDS } from "./keywords";
import type { PageResult } from "./page-check";
import { evaluateVehicle, type Evaluation } from "./selection";
import { buildAdContent, type TextOptions } from "./text";
import type { AdContent, Candidate, CatalogRecord, DesiredState, Exclusion } from "./types";

export function contentHash(c: AdContent): string {
  return createHash("sha256")
    .update(JSON.stringify([c.headlines, c.descriptions, c.path1, c.path2, c.finalUrl]))
    .digest("hex")
    .slice(0, 32);
}

/** Paramètres de suivi, avec les ValueTrack de Google. Aucune donnée personnelle. */
export const TRACKING_PARAMS =
  "utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&gads_ag={adgroupid}&gads_ad={creative}";

/**
 * Le suffixe posé sur NOS groupes remplace celui de la campagne ou du compte:
 * on le reprend pour ne rien perdre.
 */
export function finalUrlSuffix(inherited: string | null): string {
  const kept = (inherited ?? "")
    .split("&")
    .filter((p) => p && !/^(utm_source|utm_medium|utm_campaign|gads_ag|gads_ad)=/.test(p));
  return [...kept, TRACKING_PARAMS].join("&");
}

export const groupKeyOf = (familyKey: string) => `grp-${familyKey}`;
/** La famille fait partie de la clé: un modèle corrigé change d'annonce et de groupe. */
export const adKeyOf = (familyKey: string, vehicleId: string) => `ad-${familyKey}-${vehicleId}`;

export interface VehicleVerdict {
  record: CatalogRecord;
  evaluation: Evaluation;
  page: PageResult | null;
  content: AdContent | null;
}

/** Évalue chaque véhicule; la page n'est consultée que pour les admissibles. */
export function evaluateAll(
  records: CatalogRecord[],
  opts: TextOptions & { makes: string[]; now: Date },
): VehicleVerdict[] {
  return records.map((record) => {
    const evaluation = evaluateVehicle(record, opts);
    const content = evaluation.eligible ? buildAdContent(evaluation.candidate, opts) : null;
    return { record, evaluation, content, page: null };
  });
}

export interface DesiredInput {
  verdicts: VehicleVerdict[];
  inheritedSuffix: string | null;
  /** Annonces gérées actuellement activées: elles gardent leur place. */
  enabledKeys: Set<string>;
  /** Places déjà prises par des annonces conservées (fiche douteuse), par groupe. */
  occupiedSlots?: Map<string, number>;
  /** Annonces retenues à la main (suspendues ou supprimées): sans place. */
  heldKeys?: Set<string>;
  /** Groupe « camions cube »: null si aucun camion cube usagé en ligne. */
  generic?: { content: AdContent | null; page: PageResult | null } | null;
}

export function buildDesiredState(input: DesiredInput): DesiredState {
  const exclusions: Exclusion[] = [];
  const ready: Array<{ candidate: Candidate; content: AdContent }> = [];

  for (const v of input.verdicts) {
    const { vehicle, status } = v.record;
    const reject = (reason: string) => exclusions.push({ vehicleId: vehicle.id, title: vehicle.title, reason });
    if (!v.evaluation.eligible) {
      // Les retraits passés n'encombrent pas la liste des exclusions.
      if (status === "online") reject(v.evaluation.reason);
    } else if (!v.content) {
      reject("impossible de composer 3 titres et 2 descriptions conformes");
    } else if (v.page && v.page.kind !== "ok") {
      reject(`fiche publique: ${v.page.detail}`);
    } else {
      ready.push({ candidate: v.evaluation.candidate, content: v.content });
    }
  }

  const byFamily = new Map<string, typeof ready>();
  for (const r of ready) {
    const list = byFamily.get(r.candidate.familyKey) ?? [];
    list.push(r);
    byFamily.set(r.candidate.familyKey, list);
  }

  const state: DesiredState = { groups: [], ads: [], negatives: NEGATIVE_KEYWORDS, exclusions, queued: [] };
  const suffix = finalUrlSuffix(input.inheritedSuffix);

  for (const familyKey of [...byFamily.keys()].sort()) {
    const members = byFamily.get(familyKey)!;
    const key = (c: Candidate) => adKeyOf(familyKey, c.id);
    const enabled = (c: Candidate) => (input.enabledKeys.has(key(c)) ? 0 : 1);
    members.sort(
      (a, b) =>
        enabled(a.candidate) - enabled(b.candidate) ||
        a.candidate.firstSeenAt.localeCompare(b.candidate.firstSeenAt) ||
        a.candidate.id.localeCompare(b.candidate.id),
    );
    const label = members[0].candidate.familyLabel;
    const groupKey = groupKeyOf(familyKey);
    state.groups.push({ key: groupKey, name: `pacman · ${label}`, finalUrlSuffix: suffix, keywords: groupKeywords(label) });

    const free = MAX_ENABLED_RSA_PER_GROUP - (input.occupiedSlots?.get(groupKey) ?? 0);
    let used = 0;
    members.forEach(({ candidate, content }) => {
      const held = input.heldKeys?.has(key(candidate)) ?? false;
      if (!held && used++ >= free) {
        state.queued.push({
          vehicleId: candidate.id,
          title: `${label} ${candidate.year}`,
          reason: `en attente: ${MAX_ENABLED_RSA_PER_GROUP} annonces activées au maximum par groupe`,
        });
        return;
      }
      state.ads.push({
        key: key(candidate),
        vehicleId: candidate.id,
        groupKey,
        content,
        hash: contentHash(content),
      });
    });
  }
  const generic = input.generic;
  if (generic) {
    const title = "Page « camions cube »";
    if (!generic.content) {
      exclusions.push({ vehicleId: GENERIC_PAGE_ID, title, reason: "annonce conforme impossible à composer" });
    } else if (generic.page?.kind !== "ok") {
      exclusions.push({ vehicleId: GENERIC_PAGE_ID, title, reason: `page filtrée: ${generic.page?.detail ?? "non vérifiée"}` });
    } else {
      state.groups.push({ key: GENERIC_GROUP_KEY, name: "pacman · Camions cube", finalUrlSuffix: suffix, keywords: GENERIC_KEYWORDS });
      state.ads.push({ key: GENERIC_AD_KEY, vehicleId: GENERIC_PAGE_ID, groupKey: GENERIC_GROUP_KEY, content: generic.content, hash: contentHash(generic.content) });
    }
  }
  state.ads.sort((a, b) => a.key.localeCompare(b.key));
  return state;
}
