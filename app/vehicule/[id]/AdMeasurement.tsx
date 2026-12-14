"use client";

import Script from "next/script";
import { useEffect, useState } from "react";
import type { MeasurementConfig } from "@/lib/google-ads/measurement";
import { recordPhoneClick } from "./actions";
import { readAdConsent, useAdConsent, writeAdConsent } from "./adConsent";

/**
 * Rendu seulement quand la mesure est activée par l'administrateur. La bannière
 * ne s'affiche qu'à un visiteur arrivé d'une annonce; la balise Google n'est
 * chargée qu'après son accord.
 */

type Arrival = { campaignId: string | null; adGroupId: string | null; adId: string | null };

function adArrival(search: string): Arrival | null {
  const q = new URLSearchParams(search);
  const fromUtm = q.get("utm_source") === "google" && q.get("utm_medium") === "cpc";
  if (!fromUtm && !["gclid", "gbraid", "wbraid"].some((k) => q.has(k))) return null;
  const digits = (k: string) => (/^\d{1,20}$/.test(q.get(k) ?? "") ? q.get(k) : null);
  return { campaignId: digits("utm_campaign"), adGroupId: digits("gads_ag"), adId: digits("gads_ad") };
}

export function AdMeasurement({ config, vehicleId }: { config: MeasurementConfig; vehicleId: string }) {
  const consent = useAdConsent();
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const granted = consent?.consent === "granted";

  useEffect(() => {
    // Lu côté client: la fiche est en ISR, l'URL ne doit pas la rendre dynamique.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setArrival(adArrival(window.location.search));
  }, []);

  useEffect(() => {
    if (!granted) return;
    window.pacmanAds = { conversionId: config.conversionId, leadLabel: config.leadLabel };
    window.dataLayer ??= [];
    window.gtag ??= function gtag() {
      // gtag.js exige l'objet `arguments`, pas un tableau.
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
    window.gtag("js", new Date());
    window.gtag("config", config.conversionId, { allow_ad_personalization_signals: false });

    const onClick = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.('a[href^="tel:"]')) return;
      const current = readAdConsent();
      if (current?.consent !== "granted") return;
      void recordPhoneClick(vehicleId, current);
      if (config.phoneLabel) {
        window.gtag?.("event", "conversion", { send_to: `${config.conversionId}/${config.phoneLabel}` });
      }
    };
    // Le lien tel: reste intact; on ne fait qu'écouter.
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [granted, config, vehicleId]);

  const decide = (choice: "granted" | "denied") => {
    const ids = choice === "granted" && arrival ? arrival : { campaignId: null, adGroupId: null, adId: null };
    writeAdConsent({ consent: choice, ...ids });
  };

  return (
    <>
      {granted && (
        <Script src={`https://www.googletagmanager.com/gtag/js?id=${config.conversionId}`} strategy="afterInteractive" />
      )}
      {arrival && !consent && (
        <div
          role="dialog"
          aria-label="Mesure publicitaire"
          className="fixed inset-x-0 bottom-0 z-50 border-t border-white/15 bg-[#141416] px-5 py-4 text-sm text-white/80 sm:flex sm:items-center sm:justify-between sm:gap-6"
        >
          <p>
            Acceptez-vous que nous mesurions l&apos;efficacité de cette publicité avec Google (témoins et
            identifiants publicitaires)? Le site et le formulaire fonctionnent pareil si vous refusez.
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
