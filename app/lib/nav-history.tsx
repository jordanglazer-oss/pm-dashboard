"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { hubOf } from "@/app/lib/hubs";

/**
 * Lightweight in-app navigation history (sessionStorage, per tab) powering
 * the universal back links: the stock page's "← back to where I came from"
 * and the reverse "← TICKER" chip on pages reached FROM a stock page.
 * history.back() does the actual navigation so scroll positions restore;
 * this store only supplies the LABEL and whether a back target exists.
 */

const KEY = "pm:nav-history";
const MAX = 25;

function read(): string[] {
  try {
    const raw = sessionStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Friendly name for a path — mirrors the hub/segment labels. */
export function pageLabel(path: string): string {
  if (path.startsWith("/stock/")) {
    const t = decodeURIComponent(path.slice("/stock/".length)).split("?")[0];
    return t.toUpperCase();
  }
  const base = path.split("?")[0];
  const MAP: Record<string, string> = {
    "/": "Snapshot",
    "/holdings": "Holdings",
    "/scoring": "Holdings",
    "/portfolio": "Positioning",
    "/pim-model": "Models",
    "/aa-performance": "Performance",
    "/attribution": "Performance",
    "/risk": "Risk",
    "/thesis": "Thesis",
    "/journal": "Journal",
    "/brief": "Brief",
    "/hedging": "Hedging",
    "/monitor": "Monitor",
    "/themes": "Themes",
    "/funds": "Funds",
    "/pm-monthly": "PM Monthly",
    "/synthesis": "Synthesis",
    "/conviction": "Pipeline",
    "/screener": "Screener",
    "/research": "Research",
    "/inbox": "Inbox",
    "/chat": "Ask",
    "/appendix": "Appendix",
    "/client-report": "Client Report",
    "/methodology": "Methodology",
    "/methodology/valuation-history": "Valuation history",
    "/methodology/growth-data": "Growth data",
    "/ideas": "Ideas",
    "/market-brief": "Market Brief",
    "/strategists": "Strategists",
    "/sentiment": "Sentiment",
    "/managers": "Managers",
    "/notifications": "Notifications",
    "/admin/health": "Health",
  };
  return MAP[base] ?? base.replace("/", "").replace(/-/g, " ") ?? "Back";
}

/** Most recent tracked path that differs from `current` (order-independent
 *  of whether the tracker has recorded `current` yet). */
export function getPrevPath(current: string): string | null {
  const arr = read();
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] !== current) return arr[i];
  }
  return null;
}

const EVENT = "pm:nav-history-change";

/** Mount once in the dashboard layout — records every route change. */
export function NavHistoryTracker() {
  const pathname = usePathname();
  useEffect(() => {
    try {
      const arr = read();
      if (arr[arr.length - 1] !== pathname) {
        arr.push(pathname);
        sessionStorage.setItem(KEY, JSON.stringify(arr.slice(-MAX)));
      }
      window.dispatchEvent(new Event(EVENT));
    } catch { /* private mode — back links just hide */ }
  }, [pathname]);
  return null;
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}

/** SSR-safe read of the previous page (null on the server / first paint). */
export function usePrevPage(): { path: string; label: string } | null {
  const pathname = usePathname();
  const prevPath = useSyncExternalStore(
    subscribe,
    () => getPrevPath(pathname),
    () => null,
  );
  return prevPath ? { path: prevPath, label: pageLabel(prevPath) } : null;
}

/**
 * A floating "← where I came from" chip. Appears when the previous page was
 * a stock page (the original case) OR when you have crossed hubs — e.g. the
 * Brief's alpha-vs-core tile sends you to Performance under Portfolio, and
 * without this the only way back to the Brief is the top nav. Sibling moves
 * inside one hub stay quiet: the sub-tab bar already covers those. Hidden on
 * stock pages themselves (they carry their own back control).
 */
export function BackCrumb() {
  const pathname = usePathname();
  const prev = usePrevPage();
  if (pathname.startsWith("/stock/") || !prev) return null;
  const crossedHubs = hubOf(prev.path) !== hubOf(pathname);
  // A check page under Methodology is always reached from somewhere else (a signal cell on Holdings,
  // Ideas or a stock page), so it always offers the way back.
  const checkPage = pathname.startsWith("/methodology/");
  if (!prev.path.startsWith("/stock/") && !crossedHubs && !checkPage) return null;
  const fromStock = prev.path.startsWith("/stock/");
  // Rendered in the layout ABOVE the page content, in the content column, so
  // it sits where the eye lands after a jump — the previous fixed pill at the
  // bottom-left was never noticed ("there's no button to go back").
  return (
    <div className="w-full px-4 pt-3 md:px-5 print:hidden">
      <button
        onClick={() => window.history.back()}
        className="inline-flex h-7 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink"
        title={fromStock ? `Return to the ${prev.label} stock page (restores your place)` : `Back to ${prev.label} (restores your place)`}
      >
        <span aria-hidden>←</span> Back to {prev.label}
      </button>
    </div>
  );
}
