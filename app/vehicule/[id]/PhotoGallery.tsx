"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

/** Horizontal travel (px) a touch must cover before it counts as a swipe. */
const SWIPE_PX = 40;

const MAIN_SIZES = "(min-width: 1024px) 55vw, 100vw";

/**
 * Photo column of the vehicle page: the big photo, arrows, counter and a strip
 * of thumbnails. The title / price / spec chips arrive as `children`, rendered
 * on the server, and are laid over the photo exactly as before.
 *
 * The photo list is already known server-side (`catalog_photo`, ordered by
 * position), so nothing is fetched here.
 */
export function PhotoGallery({
  srcs,
  alt,
  children,
}: {
  srcs: string[];
  alt: string;
  children?: ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const count = srcs.length;
  const multi = count > 1;
  const strip = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const go = useCallback(
    (delta: number) => setIndex((i) => (i + delta + count) % count),
    [count],
  );

  // ← → anywhere on the page, except while typing in the contact form.
  useEffect(() => {
    if (!multi) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [multi, go]);

  // Keep the active thumbnail in view. scrollTo on the strip itself, not
  // scrollIntoView, which would also scroll the page that hosts us.
  useEffect(() => {
    const el = strip.current?.children[index] as HTMLElement | undefined;
    if (!strip.current || !el) return;
    strip.current.scrollTo?.({
      left: el.offsetLeft - (strip.current.clientWidth - el.clientWidth) / 2,
      behavior: "smooth",
    });
  }, [index]);

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    touchStart.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || !multi) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    // A mostly vertical gesture is the visitor scrolling the page, not swiping.
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy)) return;
    go(dx < 0 ? 1 : -1);
  };

  const next = multi ? (index + 1) % count : -1;

  return (
    <div className="flex min-h-[56vh] min-w-0 flex-1 flex-col lg:min-h-0">
      <div
        className="relative min-h-[56vh] flex-1 touch-pan-y overflow-hidden bg-black lg:min-h-0"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (touchStart.current = null)}
      >
        {count === 0 ? (
          <div className="absolute inset-0 flex items-start justify-center pt-[14%] text-white/30">
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.3em]">
              <span className="block h-3 w-3 bg-[#ed1c24]/60" aria-hidden />
              Photos à venir
            </span>
          </div>
        ) : (
          <>
            <Image
              key={srcs[index]}
              src={srcs[index]}
              alt={multi ? `${alt} — photo ${index + 1} sur ${count}` : alt}
              fill
              priority={index === 0}
              className="object-cover"
              sizes={MAIN_SIZES}
            />
            {/* Next photo, loaded but invisible: the arrow press then shows it at once. */}
            {next >= 0 && next !== index && (
              <Image
                key={`preload-${srcs[next]}`}
                src={srcs[next]}
                alt=""
                aria-hidden
                fill
                loading="eager"
                className="pointer-events-none object-cover opacity-0"
                sizes={MAIN_SIZES}
              />
            )}
          </>
        )}

        {/* Server-rendered overlay (gradient, title, price, chips). It never
            takes the pointer, so swipes and arrows work through it. */}
        <div className="pointer-events-none absolute inset-0">{children}</div>

        {multi && (
          <>
            <p
              className="absolute right-3 top-3 z-10 bg-black/60 px-2.5 py-1 text-sm font-semibold tabular-nums tracking-wide text-white"
              aria-live="polite"
            >
              {index + 1} / {count}
            </p>
            <button
              type="button"
              onClick={() => go(-1)}
              aria-label="Photo précédente"
              className="absolute left-2 top-[22%] z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center bg-black/60 text-2xl text-white transition hover:bg-[#ed1c24] focus-visible:bg-[#ed1c24] focus-visible:outline-none lg:top-1/2"
            >
              <span aria-hidden>‹</span>
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              aria-label="Photo suivante"
              className="absolute right-2 top-[22%] z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center bg-black/60 text-2xl text-white transition hover:bg-[#ed1c24] focus-visible:bg-[#ed1c24] focus-visible:outline-none lg:top-1/2"
            >
              <span aria-hidden>›</span>
            </button>
          </>
        )}
      </div>

      {multi && (
        <div
          ref={strip}
          className="relative flex shrink-0 gap-2 overflow-x-auto bg-[#0e0e0f] px-3 py-2 [scrollbar-width:thin] sm:px-5"
        >
          {srcs.map((src, i) => (
            <button
              key={src}
              type="button"
              onClick={() => setIndex(i)}
              aria-label={`Photo ${i + 1} sur ${count}`}
              aria-current={i === index ? "true" : undefined}
              className={`relative h-14 w-20 shrink-0 overflow-hidden bg-black transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                i === index ? "ring-2 ring-[#ed1c24]" : "opacity-55 hover:opacity-100"
              }`}
            >
              <Image src={src} alt="" fill className="object-cover" sizes="80px" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
