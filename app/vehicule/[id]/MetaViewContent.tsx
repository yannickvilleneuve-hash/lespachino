"use client";

import { useEffect, useRef } from "react";
import { useAdConsent } from "./adConsent";

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
  }
}

/** ViewContent du pixel Meta, une seule fois par fiche affichée. */
export function MetaViewContent({ id, title, priceCad }: { id: string; title: string; priceCad: number | null }) {
  const sent = useRef<string | null>(null);

  const granted = useAdConsent()?.consent === "granted";

  useEffect(() => {
    if (!granted) return;
    let timer: number | undefined;
    let tries = 0;
    const send = () => {
      if (sent.current === id) return;
      // Le script de base (afterInteractive) peut arriver après cet effet.
      if (!window.fbq) {
        if (++tries < 100) timer = window.setTimeout(send, 100);
        return;
      }
      sent.current = id;
      window.fbq("track", "ViewContent", {
        content_ids: [id],
        content_type: "vehicle",
        content_name: title,
        value: priceCad ?? undefined,
        currency: "CAD",
      });
    };
    send();
    return () => window.clearTimeout(timer);
  }, [granted, id, title, priceCad]);

  return null;
}
