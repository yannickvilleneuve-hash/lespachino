import { MASS_DROP_MIN_BASE, MASS_DROP_RATIO, OUTAGE_PAUSE_MS } from "./constants";
import type { CatalogSnapshot } from "./types";

/** Mémoire du disjoncteur catalogue, persistée entre les passages. */
export interface HealthState {
  /** Nombre de véhicules en ligne du dernier cycle jugé fiable. */
  trustedCount: number | null;
  pendingDrop: { count: number; cycleId: string } | null;
  lastGoodAt: string | null;
  unhealthySince: string | null;
  incidentId: string | null;
}

export const EMPTY_HEALTH: HealthState = {
  trustedCount: null,
  pendingDrop: null,
  lastGoodAt: null,
  unhealthySince: null,
  incidentId: null,
};

export interface HealthVerdict {
  /** Créations, modifications, réactivations et retraits suspendus. */
  blocked: boolean;
  reason: string | null;
  /** Panne de plus de 24 h: pause de sécurité de la campagne. */
  prolonged: boolean;
  state: HealthState;
}

const HEALTH_FR = {
  stale: "synchronisation périmée",
  failing: "synchronisation en échec",
  unknown: "état de synchronisation inconnu",
} as const;

export function assessHealth(
  snapshot: CatalogSnapshot,
  previous: HealthState,
  now: Date,
): HealthVerdict {
  const online = snapshot.records.filter((r) => r.status === "online").length;
  const iso = now.toISOString();

  const bad = !snapshot.stable
    ? "lecture incohérente: un cycle écrivait"
    : snapshot.health !== "fresh"
      ? HEALTH_FR[snapshot.health]
      : online === 0
        ? "catalogue vide"
        : null;

  if (bad) {
    // Depuis la panne OBSERVÉE. Un catalogue périmé prouve son propre âge; un
    // long arrêt du processus, lui, ne prouve rien sur le catalogue.
    const since =
      previous.unhealthySince ??
      (snapshot.health === "stale" && snapshot.cycleId ? snapshot.cycleId : iso);
    return {
      blocked: true,
      reason: bad,
      prolonged: now.getTime() - Date.parse(since) > OUTAGE_PAUSE_MS,
      state: { ...previous, unhealthySince: since, incidentId: previous.incidentId ?? `catalogue:${since}` },
    };
  }

  const cycleId = snapshot.cycleId!;
  const base = previous.trustedCount;
  const massive =
    base !== null && base >= MASS_DROP_MIN_BASE && base - online >= base * MASS_DROP_RATIO;

  if (massive) {
    const pending = previous.pendingDrop;
    // Confirmée seulement par un AUTRE cycle complet montrant la même baisse.
    const confirmed = pending !== null && pending.cycleId !== cycleId && Math.abs(pending.count - online) <= 1;
    if (!confirmed) {
      return {
        blocked: true,
        reason: `baisse massive à confirmer (${base} → ${online} véhicules)`,
        prolonged: false,
        state: {
          ...previous,
          pendingDrop: pending && pending.cycleId === cycleId ? pending : { count: online, cycleId },
          incidentId: previous.incidentId ?? `baisse:${cycleId}`,
          unhealthySince: null,
          lastGoodAt: iso,
        },
      };
    }
  }

  return {
    blocked: false,
    reason: null,
    prolonged: false,
    state: {
      trustedCount: online,
      pendingDrop: null,
      lastGoodAt: iso,
      unhealthySince: null,
      incidentId: null,
    },
  };
}
