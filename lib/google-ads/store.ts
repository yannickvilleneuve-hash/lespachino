import { EMPTY_HEALTH, type HealthState } from "./health";
import type { ManagedResource, ResourceType } from "./types";

export interface SafetyState {
  health: HealthState;
  /** Arrêt de sécurité: reprise explicite (`ads:resume`) obligatoire. */
  safetyPause: { reason: "outage" | "spend" | "budget" | "manual_command"; at: string; month: string | null } | null;
  /** Posé par la commande d'activation: les nouveaux éléments naissent activés. */
  pilotActivatedAt: string | null;
  /** Fiches douteuses: véhicule → depuis quand. */
  doubts: Record<string, string>;
  /** Destinations avérées indisponibles: véhicule → depuis quand. */
  goneSince: Record<string, string>;
  opsDay: { date: string; count: number };
  /** Dernier passage, pour le rapport hebdomadaire. */
  lastRun: { at: string; lastReliableSync: string | null; exclusions: Array<{ vehicleId: string; reason: string }>; paused: string[] } | null;
}

export const emptyState = (): SafetyState => ({
  health: { ...EMPTY_HEALTH },
  safetyPause: null,
  pilotActivatedAt: null,
  doubts: {},
  goneSince: {},
  opsDay: { date: "", count: 0 },
  lastRun: null,
});

export interface JournalEntry {
  id: string;
  runId: string;
  /** « create:ad:ad-123 » */
  operationId: string;
  type: ResourceType | "campaign";
  key: string;
  status: "pending" | "confirmed" | "failed" | "uncertain";
  /** Empreinte que l'écriture visait, pour la reconnaître après une panne. */
  contentHash: string | null;
  error: string | null;
  requestId: string | null;
  at: string;
}

export interface RunRecord {
  id: string;
  mode: string;
  cycleId: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "ok" | "partial" | "failed" | "blocked";
  counts: Record<string, number>;
  plan: unknown;
  error: string | null;
}

export interface LeadStats {
  leads: Array<{ vehicleId: string }>;
  phoneClicks: Array<{ vehicleId: string }>;
}

export interface Scope {
  accountId: string;
  campaignId: string;
}

export interface Store {
  acquireLease(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean>;
  /** Faux = bail perdu: toute écriture doit cesser. */
  renewLease(name: string, owner: string, ttlMs: number, now: Date): Promise<boolean>;
  releaseLease(name: string, owner: string): Promise<void>;

  loadState(scope: Scope): Promise<SafetyState>;
  saveState(scope: Scope, state: SafetyState): Promise<void>;

  listResources(scope: Scope): Promise<ManagedResource[]>;
  saveResource(resource: ManagedResource): Promise<void>;

  saveRun(scope: Scope, run: RunRecord): Promise<void>;
  saveOperation(scope: Scope, entry: JournalEntry): Promise<void>;
  listOperations(scope: Scope): Promise<JournalEntry[]>;

  /** Vrai la première fois seulement pour une clé donnée. */
  claimAlert(key: string, now: Date): Promise<boolean>;
  releaseAlert(key: string): Promise<void>;

  claimReport(scope: Scope, weekStart: string, now: Date): Promise<boolean>;
  markReportSent(scope: Scope, weekStart: string, now: Date): Promise<void>;
  releaseReport(scope: Scope, weekStart: string): Promise<void>;

  leadStats(fromIso: string, toIso: string): Promise<LeadStats>;
  purgeMeasurement(beforeIso: string): Promise<void>;
}

export class MemoryStore implements Store {
  leases = new Map<string, { owner: string; until: number }>();
  states = new Map<string, SafetyState>();
  resources = new Map<string, ManagedResource>();
  runs = new Map<string, RunRecord>();
  operations = new Map<string, JournalEntry>();
  alerts = new Set<string>();
  reports = new Map<string, "sending" | "sent">();
  stats: LeadStats = { leads: [], phoneClicks: [] };
  purgedBefore: string | null = null;

  private key(s: Scope) {
    return `${s.accountId}:${s.campaignId}`;
  }

  async acquireLease(name: string, owner: string, ttlMs: number, now: Date) {
    const held = this.leases.get(name);
    if (held && held.owner !== owner && held.until > now.getTime()) return false;
    this.leases.set(name, { owner, until: now.getTime() + ttlMs });
    return true;
  }
  async renewLease(name: string, owner: string, ttlMs: number, now: Date) {
    const held = this.leases.get(name);
    if (!held || held.owner !== owner || held.until <= now.getTime()) return false;
    held.until = now.getTime() + ttlMs;
    return true;
  }
  async releaseLease(name: string, owner: string) {
    if (this.leases.get(name)?.owner === owner) this.leases.delete(name);
  }
  async loadState(scope: Scope) {
    return structuredClone(this.states.get(this.key(scope)) ?? emptyState());
  }
  async saveState(scope: Scope, state: SafetyState) {
    this.states.set(this.key(scope), structuredClone(state));
  }
  async listResources(scope: Scope) {
    return [...this.resources.values()]
      .filter((r) => r.accountId === scope.accountId && r.campaignId === scope.campaignId)
      .map((r) => ({ ...r }));
  }
  async saveResource(r: ManagedResource) {
    const key = `${r.accountId}:${r.campaignId}:${r.type}:${r.key}`;
    for (const [other, v] of this.resources) {
      if (other !== key && v.resourceName === r.resourceName) {
        throw new Error("ressource Google déjà rattachée à une autre clé");
      }
    }
    this.resources.set(key, { ...r });
  }
  async saveRun(_scope: Scope, run: RunRecord) {
    this.runs.set(run.id, structuredClone(run));
  }
  async saveOperation(_scope: Scope, entry: JournalEntry) {
    this.operations.set(entry.id, { ...entry });
  }
  async listOperations() {
    return [...this.operations.values()].sort((a, b) => a.at.localeCompare(b.at));
  }
  async claimAlert(key: string) {
    if (this.alerts.has(key)) return false;
    this.alerts.add(key);
    return true;
  }
  async releaseAlert(key: string) {
    this.alerts.delete(key);
  }
  async claimReport(scope: Scope, weekStart: string) {
    const key = `${this.key(scope)}:${weekStart}`;
    if (this.reports.has(key)) return false;
    this.reports.set(key, "sending");
    return true;
  }
  async markReportSent(scope: Scope, weekStart: string) {
    this.reports.set(`${this.key(scope)}:${weekStart}`, "sent");
  }
  async releaseReport(scope: Scope, weekStart: string) {
    this.reports.delete(`${this.key(scope)}:${weekStart}`);
  }
  async leadStats() {
    return structuredClone(this.stats);
  }
  async purgeMeasurement(beforeIso: string) {
    this.purgedBefore = beforeIso;
  }
}
