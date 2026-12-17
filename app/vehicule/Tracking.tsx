"use client";

import Script from "next/script";
import { useEffect, useSyncExternalStore } from "react";
import { useAdConsent, writeAdConsent, type AdConsent } from "./[id]/adConsent";

/**
 * Bannière de consentement et pixel Meta des pages publiques. Rien ne se charge
 * sans accord. Rien non plus dans une iframe: la page hôte (camion-hino.ca) a
 * son propre pixel et sa propre bannière, un second PageView compterait double.
 */

const PIXEL = `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','2264535807816986');fbq('track','PageView');`;

/** Ce que l'URL dit d'une arrivée par une annonce Google. */
function googleArrival(search: string): Omit<AdConsent, "consent"> {
  const q = new URLSearchParams(search);
  const fromUtm = q.get("utm_source") === "google" && q.get("utm_medium") === "cpc";
  if (!fromUtm && !["gclid", "gbraid", "wbraid"].some((k) => q.has(k))) {
    return { googleArrival: false, campaignId: null, adGroupId: null, adId: null };
  }
  const digits = (k: string) => (/^\d{1,20}$/.test(q.get(k) ?? "") ? q.get(k) : null);
  return { googleArrival: true, campaignId: digits("utm_campaign"), adGroupId: digits("gads_ag"), adId: digits("gads_ad") };
}

const never = () => () => {};

export function Tracking() {
  const topLevel = useSyncExternalStore(never, () => window.self === window.top, () => false);
  const consent = useAdConsent();

  // Accord déjà donné, puis retour par une annonce Google dans le même onglet.
  useEffect(() => {
    if (consent?.consent !== "granted" || consent.googleArrival) return;
    const arrival = googleArrival(window.location.search);
    if (arrival.googleArrival) writeAdConsent({ consent: "granted", ...arrival });
  }, [consent]);

  if (!topLevel) return null;

  const decide = (choice: AdConsent["consent"]) => {
    const arrival = googleArrival(choice === "granted" ? window.location.search : "");
    writeAdConsent({ consent: choice, ...arrival });
  };

  return (
    <>
      {consent?.consent === "granted" && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {PIXEL}
        </Script>
      )}
      {!consent && (
        <div
          role="dialog"
          aria-label="Mesure publicitaire"
          className="fixed inset-x-0 bottom-0 z-50 border-t border-white/15 bg-[#141416] px-5 py-4 text-sm text-white/80 sm:flex sm:items-center sm:justify-between sm:gap-6"
        >
          <p>
            Acceptez-vous les témoins et identifiants publicitaires de Meta (Facebook) et Google, pour
            mesurer nos publicités et vous en montrer de pertinentes? Le site et le formulaire
            fonctionnent pareil si vous refusez.
          </p>
          <div className="mt-3 flex shrink-0 gap-3 sm:mt-0">
            <button type="button" onClick={() => decide("denied")} className="rounded-md border border-white/30 px-4 py-2 font-semibold text-white">
              Refuser
            </button>
            <button type="button" onClick={() => decide("granted")} className="rounded-md border border-white/30 px-4 py-2 font-semibold text-white">
              Accepter
            </button>
          </div>
        </div>
      )}
    </>
  );
}
