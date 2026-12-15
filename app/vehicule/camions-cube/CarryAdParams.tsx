"use client";

import { useEffect } from "react";

/** Seuls les paramètres de NOS annonces passent à la fiche (jamais de gclid). */
const KEPT = ["utm_source", "utm_medium", "utm_campaign", "gads_ag", "gads_ad"];

/**
 * Un visiteur venu d'une annonce « camions cube » garde son attribution en
 * ouvrant une fiche: la fiche décide ensuite, avec son consentement, de mesurer.
 */
export function CarryAdParams() {
  useEffect(() => {
    const from = new URLSearchParams(window.location.search);
    const carried = new URLSearchParams();
    for (const k of KEPT) {
      const v = from.get(k);
      if (v) carried.set(k, v);
    }
    if (!carried.has("utm_source")) return;
    for (const a of document.querySelectorAll<HTMLAnchorElement>('main a[href^="/vehicule/"]')) {
      const url = new URL(a.href);
      carried.forEach((v, k) => url.searchParams.set(k, v));
      a.href = url.pathname + url.search;
    }
  }, []);
  return null;
}
