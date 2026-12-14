import { syncHealth, type SyncRow } from "@/lib/catalog/read";
import type { CatalogVehicle } from "@/lib/catalog/types";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { CatalogRecord, CatalogSnapshot } from "./types";

/**
 * Lecture cohérente de la copie Supabase du catalogue, sans seconde collecte
 * LesPAC et sans rien changer au worker catalogue.
 *
 * `runCatalogSync` estampille ses lignes (`last_seen_at`, `sold_at`) avec la même
 * heure qu'il écrit ensuite dans `catalog_sync.ran_at`, à la toute fin. Donc:
 * une ligne plus récente que `ran_at` = un cycle en cours d'écriture, lecture
 * rejetée.
 */

export interface CatalogRows {
  sync: SyncRow | null;
  records: CatalogRecord[];
}

export interface CatalogReader {
  readSync(): Promise<SyncRow | null>;
  readRecords(): Promise<CatalogRecord[]>;
}

export function isStable(sync: SyncRow, records: CatalogRecord[]): boolean {
  const ran = Date.parse(sync.ran_at);
  if (!Number.isFinite(ran)) return false;
  return records.every((r) => {
    const seen = Date.parse(r.lastSeenAt);
    const sold = r.soldAt ? Date.parse(r.soldAt) : 0;
    return !(seen > ran) && !(sold > ran);
  });
}

export async function readSnapshot(
  reader: CatalogReader,
  now: Date,
  staleSec: number,
): Promise<CatalogSnapshot> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await reader.readSync();
    const records = await reader.readRecords();
    const after = await reader.readSync();
    if (!before || !after) break;
    if (before.ran_at !== after.ran_at || !isStable(after, records)) continue;
    return {
      cycleId: after.ran_at,
      health: syncHealth(after, now, staleSec).health,
      stable: true,
      records,
    };
  }
  return { cycleId: null, health: "unknown", stable: false, records: [] };
}

type SupabaseLike = ReturnType<typeof createAdminClient>;

export function supabaseCatalogReader(supabase: SupabaseLike): CatalogReader {
  return {
    async readSync() {
      const { data, error } = await supabase
        .from("catalog_sync")
        .select("ran_at, ok, count, error")
        .eq("id", 1)
        .maybeSingle();
      if (error) throw new Error(`lecture catalog_sync: ${error.message}`);
      return data as SyncRow | null;
    },
    async readRecords() {
      // Toutes les lignes, y compris sans photo et retirées: `listOnlineVehicles`
      // cache les premières, ce qui les ferait passer pour des retraits.
      const out: CatalogRecord[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from("catalog_vehicle")
          .select("id, payload, status, first_seen_at, last_seen_at, sold_at")
          .order("id")
          .range(from, from + 999);
        if (error) throw new Error(`lecture catalog_vehicle: ${error.message}`);
        for (const row of data ?? []) {
          out.push({
            vehicle: row.payload as unknown as CatalogVehicle,
            status: row.status === "sold" ? "sold" : "online",
            firstSeenAt: row.first_seen_at,
            lastSeenAt: row.last_seen_at,
            soldAt: row.sold_at,
          });
        }
        if ((data ?? []).length < 1000) return out;
      }
    },
  };
}
