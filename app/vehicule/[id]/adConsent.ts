"use client";

import { useSyncExternalStore } from "react";

/**
 * Consentement à la mesure publicitaire (Meta et Google).
 * Le choix (accepter/refuser) est mémorisé dans le navigateur 6 mois, pour ne
 * pas redemander à chaque fiche ouverte dans un nouvel onglet. L'attribution
 * (campagne, annonce) reste dans l'onglet courant seulement.
 * Rien n'est transmis tant que le visiteur n'a pas accepté.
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
const CHOICE_KEY = "pacman.adConsentChoice.v1";
const CHOICE_TTL_MS = 6 * 30 * 24 * 60 * 60 * 1000;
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

let choiceCache: { raw: string | null; value: AdConsent | null } = { raw: null, value: null };

function readRememberedChoice(): AdConsent | null {
  try {
    const raw = window.localStorage.getItem(CHOICE_KEY);
    if (raw === choiceCache.raw) return choiceCache.value;
    const value = parseRememberedChoice(raw);
    choiceCache = { raw, value };
    return value;
  } catch {
    return null;
  }
}

function parseRememberedChoice(raw: string | null): AdConsent | null {
  try {
    if (!raw) return null;
    const { consent, ts } = JSON.parse(raw) as { consent?: string; ts?: number };
    if ((consent !== "granted" && consent !== "denied") || typeof ts !== "number") return null;
    if (Date.now() - ts > CHOICE_TTL_MS) {
      window.localStorage.removeItem(CHOICE_KEY);
      return null;
    }
    return { consent, campaignId: null, adGroupId: null, adId: null, googleArrival: false };
  } catch {
    return null;
  }
}

export function readAdConsent(): AdConsent | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw !== cache.raw) cache = { raw, value: raw ? (JSON.parse(raw) as AdConsent) : null };
    return cache.value ?? readRememberedChoice();
  } catch {
    return null;
  }
}

export function writeAdConsent(value: AdConsent): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(value));
    window.localStorage.setItem(CHOICE_KEY, JSON.stringify({ consent: value.consent, ts: Date.now() }));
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
