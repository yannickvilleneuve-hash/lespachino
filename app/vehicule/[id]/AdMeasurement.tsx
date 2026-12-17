"use client";

import Script from "next/script";
import { useEffect } from "react";
import type { MeasurementConfig } from "@/lib/google-ads/measurement";
import { recordPhoneClick } from "./actions";
import { readAdConsent, useAdConsent } from "./adConsent";

/**
 * Rendu seulement quand la mesure est activée par l'administrateur. La balise
 * Google n'est chargée que pour un visiteur arrivé d'une annonce et qui a
 * accepté la bannière (voir ../Tracking).
 */

export function AdMeasurement({ config, vehicleId }: { config: MeasurementConfig; vehicleId: string }) {
  const consent = useAdConsent();
  const granted = consent?.consent === "granted" && consent.googleArrival === true;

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

  return (
    <>
      {granted && (
        <Script src={`https://www.googletagmanager.com/gtag/js?id=${config.conversionId}`} strategy="afterInteractive" />
      )}
    </>
  );
}
