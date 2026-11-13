"use client";

import type { MouseEvent } from "react";

function fromOurSite(referrer: string): boolean {
  try {
    const { hostname } = new URL(referrer);
    return hostname === window.location.hostname || hostname === "camion-hino.ca" || hostname.endsWith(".camion-hino.ca");
  } catch {
    return false;
  }
}

/**
 * « X » of the vehicle page: back to the inventory.
 *
 * The page is normally a tab opened from the inventory iframe, so closing it
 * puts the visitor back where they were. When the browser refuses (a tab it did
 * not open by script) or the page was reached directly, the link itself goes to
 * the inventory page of camion-hino.ca.
 */
export function CloseToInventory({ href }: { href: string }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (window.history.length > 1) {
      // Back only to our own pages; a visitor from a Facebook ad or Google
      // gets the inventory (the link's default), not their search results.
      if (fromOurSite(document.referrer)) {
        e.preventDefault();
        window.history.back();
      }
      return;
    }
    e.preventDefault();
    window.close();
    // Still here: the browser kept the tab open, go to the inventory instead.
    window.setTimeout(() => window.location.assign(href), 150);
  };

  return (
    <a
      href={href}
      onClick={onClick}
      aria-label="Fermer et retourner à l'inventaire"
      title="Retour à l'inventaire"
      className="flex h-10 w-10 shrink-0 items-center justify-center border border-white/20 text-2xl leading-none text-white/80 transition hover:border-[#ed1c24] hover:bg-[#ed1c24] hover:text-white focus-visible:bg-[#ed1c24] focus-visible:outline-none"
    >
      <span aria-hidden>×</span>
    </a>
  );
}
