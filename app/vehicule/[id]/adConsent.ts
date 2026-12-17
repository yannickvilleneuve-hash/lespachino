"use client";

import { useSyncExternalStore } from "react";

/**
 * Consentement à la mesure publicitaire (Meta et Google), pour l'onglet courant seulement.
 * Rien n'est enregistré ni transmis tant que le visiteur n'a pas accepté.
 */

export interface AdConsent {
  consent: "granted" | "denied";
  campaignId: string | null;
  adGroupId: string | null;
  adId: string | null;
  /** Arrivé d'une annonce Google: seul cas où la balise Google se charge. */
  googleArrival?: boolean;
}

const KEY = "pacman.adConsent.v2";
const FIRED = "pacman.adConversions";
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: AdConsent | null } = { raw: null, value: null };

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    pacmanAds?: { conversionId: string; leadLabel: string };
  }
}

export function readAdConsent(): AdConsent | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw !== cache.raw) cache = { raw, value: raw ? (JSON.parse(raw) as AdConsent) : null };
    return cache.value;
  } catch {
    return null;
  }
}

export function writeAdConsent(value: AdConsent): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    return;
  }
  listeners.forEach((l) => l());
}

export function useAdConsent(): AdConsent | null {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    readAdConsent,
    () => null,
  );
}

/** Une seule conversion par demande confirmée, même après un nouveau rendu. */
export function fireLeadConversion(transactionId: string): void {
  const ads = window.pacmanAds;
  if (!ads || !window.gtag || readAdConsent()?.consent !== "granted") return;
  try {
    const fired = JSON.parse(window.sessionStorage.getItem(FIRED) ?? "[]") as string[];
    if (fired.includes(transactionId)) return;
    window.sessionStorage.setItem(FIRED, JSON.stringify([...fired, transactionId]));
  } catch {
    // Stockage refusé: Google déduplique aussi sur transaction_id.
  }
  window.gtag("event", "conversion", {
    send_to: `${ads.conversionId}/${ads.leadLabel}`,
    transaction_id: transactionId,
  });
}
