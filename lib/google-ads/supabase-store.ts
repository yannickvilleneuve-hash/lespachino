import type { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/types";
import { emptyState, type JournalEntry, type SafetyState, type Store } from "./store";
import type { ManagedResource } from "./types";

/** Persistance Supabase (service_role seulement, voir la migration 20261214). */

type SupabaseLike = ReturnType<typeof createAdminClient>;

function check(what: string, error: { message: string } | null) {
  if (error) throw new Error(`${what}: ${error.message}`);
}

const DUPLICATE = "23505";

export function supabaseStore(db: SupabaseLike): Store {
  async function claim(what: string, error: { code?: string; message: string } | null) {
    if (error?.code === DUPLICATE) return false;
    check(what, error);
    return true;
  }

  return {
    async acquireLease(name, owner, ttlMs) {
      const { data, error } = await db.rpc("google_ads_acquire_lease", { p_name: name, p_owner: owner, p_ttl_ms: ttlMs });
      check("verrou", error);
      return data === true;
    },
    async renewLease(name, owner, ttlMs) {
      const { data, error } = await db.rpc("google_ads_renew_lease", { p_name: name, p_owner: owner, p_ttl_ms: ttlMs });
      check("renouvellement du verrou", error);
      return data === true;
    },
    async releaseLease(name, owner) {
      const { error } = await db.from("google_ads_leases").delete().eq("name", name).eq("owner", owner);
      check("libération du verrou", error);
    },

    async loadState(scope) {
      const { data, error } = await db
        .from("google_ads_state")
        .select("state")
        .eq("account_id", scope.accountId)
        .eq("campaign_id", scope.campaignId)
        .maybeSingle();
      check("lecture de l'état", error);
      return { ...emptyState(), ...((data?.state ?? {}) as unknown as Partial<SafetyState>) };
    },
    async saveState(scope, state) {
      const { error } = await db.from("google_ads_state").upsert({
        account_id: scope.accountId,
        campaign_id: scope.campaignId,
        state: state as unknown as Json,
        updated_at: new Date().toISOString(),
      });
      check("écriture de l'état", error);
    },

    async listResources(scope) {
      const { data, error } = await db
        .from("google_ads_resources")
        .select("*")
        .eq("account_id", scope.accountId)
        .eq("campaign_id", scope.campaignId);
      check("lecture des ressources", error);
      return (data ?? []).map(
        (r): ManagedResource => ({
          accountId: r.account_id,
          campaignId: r.campaign_id,
          type: r.resource_type as ManagedResource["type"],
          key: r.business_key,
          vehicleId: r.vehicle_id,
          resourceName: r.resource_name,
          contentHash: r.content_hash,
          appliedStatus: r.applied_status as ManagedResource["appliedStatus"],
          observedStatus: r.observed_status as ManagedResource["observedStatus"],
          pauseReason: r.pause_reason as ManagedResource["pauseReason"],
          manualHold: r.manual_hold,
          lastOperationAt: r.last_operation_at,
        }),
      );
    },
    async saveResource(r) {
      const { error } = await db.from("google_ads_resources").upsert(
        {
          account_id: r.accountId,
          campaign_id: r.campaignId,
          resource_type: r.type,
          business_key: r.key,
          vehicle_id: r.vehicleId,
          resource_name: r.resourceName,
          content_hash: r.contentHash,
          applied_status: r.appliedStatus,
          observed_status: r.observedStatus,
          pause_reason: r.pauseReason,
          manual_hold: r.manualHold,
          last_operation_at: r.lastOperationAt,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "account_id,campaign_id,resource_type,business_key" },
      );
      check("écriture d'une ressource", error);
    },

    async saveRun(scope, run) {
      const { error } = await db.from("google_ads_runs").upsert({
        id: run.id,
        account_id: scope.accountId,
        campaign_id: scope.campaignId,
        mode: run.mode,
        source_cycle: run.cycleId,
        started_at: run.startedAt,
        finished_at: run.finishedAt,
        status: run.status,
        counts: run.counts,
        plan: run.plan as Json,
        error: run.error,
      });
      check("écriture du passage", error);
    },
    async saveOperation(scope, e) {
      const { error } = await db.from("google_ads_operations").upsert({
        id: e.id,
        run_id: e.runId,
        account_id: scope.accountId,
        campaign_id: scope.campaignId,
        operation_id: e.operationId,
        resource_type: e.type,
        business_key: e.key,
        status: e.status,
        content_hash: e.contentHash,
        error: e.error,
        request_id: e.requestId,
        at: e.at,
      });
      check("écriture du journal", error);
    },
    async listOperations(scope) {
      const out: JournalEntry[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db
          .from("google_ads_operations")
          .select("*")
          .eq("account_id", scope.accountId)
          .eq("campaign_id", scope.campaignId)
          .order("at")
          .order("id")
          .range(from, from + 999);
        check("lecture du journal", error);
        for (const r of data ?? []) {
          out.push({
            id: r.id,
            runId: r.run_id,
            operationId: r.operation_id,
            type: r.resource_type as JournalEntry["type"],
            key: r.business_key,
            status: r.status as JournalEntry["status"],
            contentHash: r.content_hash,
            error: r.error,
            requestId: r.request_id,
            at: r.at,
          });
        }
        if ((data ?? []).length < 1000) return out;
      }
    },

    async claimAlert(key) {
      const { error } = await db.from("google_ads_alerts").insert({ dedupe_key: key });
      return claim("alerte", error);
    },
    async releaseAlert(key) {
      const { error } = await db.from("google_ads_alerts").delete().eq("dedupe_key", key);
      check("alerte", error);
    },

    async claimReport(scope, weekStart) {
      const { error } = await db
        .from("google_ads_reports")
        .insert({ account_id: scope.accountId, campaign_id: scope.campaignId, week_start: weekStart });
      return claim("rapport", error);
    },
    async markReportSent(scope, weekStart, now) {
      const { error } = await db
        .from("google_ads_reports")
        .update({ sent_at: now.toISOString() })
        .eq("account_id", scope.accountId)
        .eq("campaign_id", scope.campaignId)
        .eq("week_start", weekStart);
      check("rapport", error);
    },
    async releaseReport(scope, weekStart) {
      const { error } = await db
        .from("google_ads_reports")
        .delete()
        .eq("account_id", scope.accountId)
        .eq("campaign_id", scope.campaignId)
        .eq("week_start", weekStart)
        .is("sent_at", null);
      check("rapport", error);
    },

    async leadStats(fromIso, toIso) {
      const leads = await db.from("google_ads_lead_attribution").select("vehicle_id").gte("created_at", fromIso).lt("created_at", toIso);
      check("demandes attribuées", leads.error);
      const clicks = await db.from("google_ads_phone_clicks").select("vehicle_id").gte("clicked_at", fromIso).lt("clicked_at", toIso);
      check("clics téléphoniques", clicks.error);
      return {
        leads: (leads.data ?? []).map((r) => ({ vehicleId: r.vehicle_id })),
        phoneClicks: (clicks.data ?? []).map((r) => ({ vehicleId: r.vehicle_id })),
      };
    },
    async purgeMeasurement(beforeIso) {
      const a = await db.from("google_ads_lead_attribution").delete().lt("created_at", beforeIso);
      check("purge des attributions", a.error);
      const c = await db.from("google_ads_phone_clicks").delete().lt("clicked_at", beforeIso);
      check("purge des clics", c.error);
    },
  };
}
