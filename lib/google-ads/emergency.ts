import { localDate } from "./budget";
import { requireTarget, type AdsConfig } from "./config";
import { guardMutations, type AdsGateway, type MutationOp } from "./gateway";
import { redact } from "./redact";
import type { Store } from "./store";

/** Arrêt d'urgence et reprise. La reprise n'active JAMAIS la campagne. */

export interface EmergencyDeps {
  config: AdsConfig;
  gateway: AdsGateway;
  store: Store;
  now: () => Date;
  log: (line: string) => void;
}

export async function pauseCampaign(deps: EmergencyDeps): Promise<{ confirmed: boolean; message: string }> {
  const { customerId, campaignId } = requireTarget(deps.config);
  const observed = await deps.gateway.readObserved();
  if (observed.account.customerId !== customerId || observed.campaign.id !== campaignId) {
    return { confirmed: false, message: "Identité de la campagne non vérifiée: suspendre à la main dans Google Ads." };
  }
  const op: MutationOp = { kind: "setStatus", target: "campaign", resourceName: observed.campaign.resourceName, status: "PAUSED" };
  guardMutations([op], { mode: "pause", allowEnable: false, customerId, campaignResourceName: observed.campaign.resourceName }, false);
  await deps.gateway.mutate([op], { validateOnly: false });
  const confirmed = (await deps.gateway.readObserved()).campaign.status === "PAUSED";

  // Le blocage de reprise est mémorisé même si la base est en panne: on le dit.
  let memorized = true;
  try {
    const scope = { accountId: customerId, campaignId };
    const state = await deps.store.loadState(scope);
    state.safetyPause = { reason: "manual_command", at: deps.now().toISOString(), month: null };
    await deps.store.saveState(scope, state);
  } catch (err) {
    memorized = false;
    deps.log(`blocage de reprise non enregistré: ${redact((err as Error).message)}`);
  }
  return {
    confirmed,
    message: confirmed
      ? `Campagne ${campaignId} en pause (confirmé).${memorized ? " Reprise: pnpm ads:resume puis réactiver dans Google Ads." : " ARRÊTER aussi le processus pacman-google-ads."}`
      : "Pause NON confirmée: suspendre à la main dans Google Ads.",
  };
}

export async function resumeCampaign(deps: EmergencyDeps): Promise<{ ok: boolean; message: string }> {
  const { customerId, campaignId } = requireTarget(deps.config);
  const scope = { accountId: customerId, campaignId };
  const state = await deps.store.loadState(scope);
  if (!state.safetyPause) return { ok: true, message: "Aucun arrêt de sécurité en cours." };
  if (state.safetyPause.reason === "spend") {
    const observed = await deps.gateway.readObserved();
    const month = localDate(deps.now(), observed.account.timeZone).slice(0, 7);
    if (state.safetyPause.month === month) {
      return { ok: false, message: `Pause de dépense: reprise possible seulement après ${month}.` };
    }
  }
  state.safetyPause = null;
  await deps.store.saveState(scope, state);
  return { ok: true, message: "Blocage levé. La campagne reste en pause: la réactiver à la main dans Google Ads après vérification." };
}
