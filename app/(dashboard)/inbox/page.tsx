"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { InboxEvent } from "@/app/lib/inbox-log";
import type { AnalystReports } from "@/app/lib/analyst-snapshots";
import { useStocks } from "@/app/lib/StockContext";
import { EmptyState } from "@/app/components/EmptyState";
import { AppIcon } from "@/app/components/AppIcon";
import { StatStrip } from "@/app/components/StatStrip";
import { isScoreable, marketEdgeApplies } from "@/app/lib/scoring";
import { canonicalTicker, displayTicker } from "@/app/lib/ticker";
import {
  mapSmaxToRelativeStrength,
  mapPowerRatingToMarketEdge,
  type MarketEdgeOpinion,
} from "@/app/lib/external-scoring";
type FactsetEntry = { date: string; label: string; event: string | null };
/** ticker → kind → newest entry of that kind. */
type FactsetSummary = Record<string, Record<string, FactsetEntry>>;
/** The FactSet formats get their own columns: they carry different
 *  information (analyst reaction / reported results / call + guidance), so
 *  collapsing to "most recent" hid whichever arrived second. */
const FACTSET_COLS: { kind: string; head: string; title: string }[] = [
  { kind: "takeaways", head: "Takeaways", title: "FactSet Street Takeaways — per-firm analyst reaction, price-target changes and rating mix. Date of the newest one held." },
  { kind: "metrics", head: "Metrics", title: "FactSet StreetAccount Metrics Recap — reported results vs consensus and guidance vs prior guide. Date of the newest one held." },
  { kind: "transcript", head: "Transcript", title: "FactSet Transcript Intelligence — the earnings-call and guidance summary. Date of the newest one held." },
  { kind: "news", head: "News", title: "FactSet news flashes (Top News Summaries) and manually forwarded \"News: <TICKER> …\" items — developments between prints. Date of the newest one held." },
];
import Link from "next/link";
import { PageHeading } from "@/app/components/PageHeading";
import { DropBox } from "@/app/components/intake/DropBox";
import { ListUpdates } from "@/app/components/intake/ListUpdates";
import { FiledReports } from "@/app/components/intake/FiledReports";

type Status = {
  events: InboxEvent[];
  configured: boolean;
};

/** Status reads as a dot + the word, in ONE column — never a pill. */
function statusDot(status: InboxEvent["status"]) {
  if (status === "success") return "bg-pos";
  if (status === "skipped") return "bg-ink-3";
  return "bg-neg";
}

/** Sort indicator for a `.data-table` column header — an icon, not a glyph. */
function sortArrow(active: boolean, dir: string) {
  if (!active) return null;
  return (
    <span className="ml-1 inline-flex align-middle text-ink-3">
      <AppIcon name={dir === "asc" ? "sortAsc" : "sortDesc"} size={11} />
    </span>
  );
}

function fmtBytes(n: number | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-US", {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
    });
  } catch {
    return iso;
  }
}

/** Whole days since an ISO timestamp; null when missing/unparseable. */
function daysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86_400_000);
}

/** Compact upload date — "Jul 12" within this year, else "Jul '25". */
function fmtReportDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", year: "2-digit" });
}

/** Staleness tint — analyst reports refresh ~quarterly, so >90d = worth a
 *  check (amber), >180d = clearly stale (red). Missing = faint. */
function staleClass(days: number | null): string {
  if (days == null) return "text-ink-faint";
  if (days > 180) return "text-neg";
  if (days > 90) return "text-warn";
  return "text-ink-2";
}

/**
 * Reusable collapsible-section header for the Inbox page. The whole header
 * row (including any side content like filter chips) becomes clickable to
 * toggle, except the action area on the right which gets its own
 * stop-propagation wrapper.
 *
 * Collapsed state is owned by the parent and persisted via uiPrefs so it
 * sticks across refreshes and devices.
 */
function CollapsibleHeader({
  collapsed,
  onToggle,
  title,
  meta,
  action,
}: {
  collapsed: boolean;
  onToggle: () => void;
  title: React.ReactNode;
  meta?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className={`panel-h ${collapsed ? "!border-b-0" : ""}`}>
      <button
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        aria-expanded={!collapsed}
      >
        <span className={`shrink-0 text-ink-3 transition-transform ${collapsed ? "-rotate-90" : ""}`}>
          <AppIcon name="chevD" size={14} strokeWidth={2} />
        </span>
        <span className="t">{title}</span>
        {meta}
      </button>
      {action && <div className="ml-auto shrink-0" onClick={(e) => e.stopPropagation()}>{action}</div>}
    </div>
  );
}

/**
 * Inline-editable numeric input for the Coverage Checklist's FactSet
 * columns. Commits on blur or Enter; sync's local state when the parent
 * value changes (e.g. via a refresh). Treats blank as "clear this field"
 * so the user can delete a value by emptying the input.
 *
 * Validates client-side: positive numbers only, NaN ignored. Bad input
 * silently snaps back to the prior value on commit.
 */
function EditableNumberCell({
  value,
  step,
  onCommit,
  width,
  placeholder,
  ariaLabel,
  formatDisplay,
  min,
  max,
}: {
  value: number | null;
  step: string; // e.g. "0.01" or "1"
  onCommit: (next: number | null) => void;
  width: string; // tailwind class
  placeholder?: string;
  ariaLabel: string;
  formatDisplay?: (n: number) => string;
  /** Optional inclusive bounds. When set, the input enforces them via the
   *  native HTML attribute AND the commit handler clamps to the range. */
  min?: number;
  max?: number;
}) {
  // Local string state so the user can type partial values (e.g. "12.")
  // without the parent coercing the value to a number mid-keystroke.
  const [str, setStr] = useState<string>(value != null ? (formatDisplay ? formatDisplay(value) : String(value)) : "");
  const initialRef = useRef(str);

  // Re-sync when parent value changes (e.g. another device edited, or
  // a refresh pulled new data). Skip when the field is focused so we
  // don't yank the value out from under the user mid-type.
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (document.activeElement === inputRef.current) return;
    const next = value != null ? (formatDisplay ? formatDisplay(value) : String(value)) : "";
    setStr(next);
    initialRef.current = next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const commit = () => {
    if (str === initialRef.current) return; // no change
    const trimmed = str.trim();
    if (trimmed === "") {
      onCommit(null);
      initialRef.current = "";
      return;
    }
    let n = parseFloat(trimmed);
    if (!isFinite(n)) {
      // Not a number — snap back to prior value
      setStr(initialRef.current);
      return;
    }
    // Clamp to optional bounds. Out-of-range inputs are saved as the
    // nearest legal value AND the displayed text updates so the user
    // sees the clamp happen. An explicit `min` may be NEGATIVE (MarketEdge
    // Power Rating −60); with NO `min` the field is non-negative by default
    // so a negative input is rejected.
    if (typeof min === "number") {
      if (n < min) n = min;
    } else if (n < 0) {
      setStr(initialRef.current);
      return;
    }
    if (typeof max === "number" && n > max) n = max;
    onCommit(n);
    const finalDisplay = formatDisplay ? formatDisplay(n) : String(n);
    setStr(finalDisplay);
    initialRef.current = finalDisplay;
  };

  return (
    <input
      ref={inputRef}
      type="number"
      step={step}
      min={min}
      max={max}
      value={str}
      onChange={(e) => setStr(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setStr(initialRef.current);
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder={placeholder ?? "—"}
      aria-label={ariaLabel}
      className={`${width} rounded-control border border-line bg-surface px-1.5 py-0.5 text-right font-mono text-[12px] outline-none placeholder-ink-faint focus:border-accent-border`}
    />
  );
}

type ReportsRow = {
  ticker: string;
  source: "rbc" | "jpm" | "morningstar";
  date: string; // YYYY-MM-DD or "—"
  dateRaw: string; // ISO timestamp for sorting
  rating: string;
  target: string;
  fileSize: string;
};

export default function InboxPage() {
  const [data, setData] = useState<Status | null>(null);
  // pm:analyst-reports manifest — persistent (not capped at 100 events).
  // Read separately so the "All Ingested Reports" table can show every
  // (ticker, source) slot in the system regardless of how many cached
  // retries have rolled off the event log.
  const [reports, setReports] = useState<AnalystReports | null>(null);
  /** Newest FactSet alert per ticker (read-only; drives the FactSet column).
   *  A SUMMARY endpoint, not the full store — the table needs three strings
   *  per name and the store carries every firm view and result line. */
  const [factset, setFactset] = useState<FactsetSummary>({});
  // pm:analyst-snapshots (which holds FactSet entries) is sourced from
  // StockContext rather than fetched separately here — that way edits to
  // the FactSet target / analyst count below round-trip through the same
  // path the stock page uses, so changes on either side stay in sync
  // without a manual reload.
  const [loading, setLoading] = useState(true);
  // Separate "refreshing" state so the button can show a spinner on manual
  // clicks without flashing the full-page loading state every 15s for the
  // auto-poll. The first load uses `loading`; subsequent loads (auto-poll
  // OR manual refresh button) use `refreshing` for visual feedback.
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  /** Bumped when a dropped file is filed, so the list dates are read again. */
  const [filedTick, setFiledTick] = useState(0);
  // Hide-cached toggle — defaults to ON because once dedup is working,
  // cached events are mostly noise; the PM cares about fresh ingestions
  // and errors. State persists via uiPrefs (Redis) so the preference
  // sticks across refreshes and syncs across devices.
  const { uiPrefs, setUiPref, stocks, updateStockFields, updateScore } = useStocks();
  const hideCached = uiPrefs["inbox.hideCached"] !== "0"; // default true (hidden)
  const toggleHideCached = () => setUiPref("inbox.hideCached", hideCached ? "0" : "1");
  const [error, setError] = useState<string | null>(null);

  // `manual` = true when triggered by the button click, false for auto-poll.
  // Auto-polls don't need to flash the refreshing spinner (no UI affordance),
  // but manual clicks DO so the user gets immediate feedback that the click
  // landed. Cache-busting query param prevents any browser/CDN caching of
  // the /api/inbox/status response.
  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    setError(null);
    try {
      // Fetch the inbox status (recent events) and the analyst-reports
      // manifest (per-stock ingestion history) in parallel.
      const [statusRes, reportsRes, factsetRes] = await Promise.all([
        fetch(`/api/inbox/status?t=${Date.now()}`, { cache: "no-store" }),
        fetch(`/api/kv/analyst-reports?t=${Date.now()}`, { cache: "no-store" }),
        fetch(`/api/street-takeaways/summary?t=${Date.now()}`, { cache: "no-store" }).catch(() => null),
      ]);
      if (!statusRes.ok) {
        setError(`Failed to load (${statusRes.status})`);
        return;
      }
      setData(await statusRes.json());
      if (reportsRes.ok) {
        const reportsBody = await reportsRes.json();
        const r = reportsBody?.reports ?? reportsBody;
        setReports(r && typeof r === "object" ? (r as AnalystReports) : {});
      }
      // Best-effort: the FactSet column degrades to "—" rather than failing
      // the whole page if the store can't be read.
      if (factsetRes?.ok) {
        const fsBody = await factsetRes.json();
        const sum = fsBody?.summary;
        setFactset(sum && typeof sum === "object" ? (sum as FactsetSummary) : {});
      }
      setLastUpdated(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed");
    } finally {
      if (manual) setRefreshing(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const t = setInterval(() => void load(false), 15000);
    return () => clearInterval(t);
  }, [load]);

  const events = data?.events ?? [];
  const successes = events.filter((e) => e.status === "success").length;
  const failures = events.filter((e) => e.status === "error").length;
  // Cached events are SUCCESS + cached:true (the hash-cache short-circuited
  // the Anthropic call). Once ingestion is steady-state, these are noise —
  // the PM cares about fresh extractions and errors. Filtering happens
  // client-side so the underlying log still contains everything for audit.
  const cachedCount = events.filter((e) => e.status === "success" && e.cached).length;
  const visibleEvents = hideCached
    ? events.filter((e) => !(e.status === "success" && e.cached))
    : events;

  // Flatten the per-ticker manifest into one row per (ticker, source).
  // extractedAt is the date the underlying PDF was originally extracted by
  // Anthropic; it doesn't drift forward on cached retries. Falls back to
  // uploadedAt for legacy entries that predate the extractedAt field.
  const reportRows: ReportsRow[] = [];
  if (reports) {
    for (const ticker of Object.keys(reports)) {
      const tr = reports[ticker];
      if (!tr) continue;
      for (const src of ["rbc", "jpm", "morningstar"] as const) {
        const meta = tr[src];
        if (!meta) continue;
        const dateRaw = meta.extractedAt || meta.uploadedAt || "";
        const date = dateRaw ? dateRaw.slice(0, 10) : "—";
        const rating = meta.extracted?.rating
          ? meta.extracted.rating.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
          : "—";
        const target = typeof meta.extracted?.target === "number"
          ? `$${meta.extracted.target.toFixed(2)}`
          : "—";
        const fileSize = meta.label ? meta.label : `${ticker}_${src.toUpperCase()}.pdf`;
        reportRows.push({ ticker, source: src, date, dateRaw, rating, target, fileSize });
      }
    }
  }
  // Sort: most recently extracted first by default. The user can re-sort
  // via the column header clicks below.
  const reportsSortKey = uiPrefs["inbox.reportsSortKey"] || "date";
  const reportsSortDir = uiPrefs["inbox.reportsSortDir"] || "desc";
  const sortReports = (rows: ReportsRow[]) => {
    const dir = reportsSortDir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      let cmp = 0;
      switch (reportsSortKey) {
        case "ticker": cmp = a.ticker.localeCompare(b.ticker); break;
        case "source": cmp = a.source.localeCompare(b.source); break;
        case "rating": cmp = a.rating.localeCompare(b.rating); break;
        case "target": {
          const av = parseFloat(a.target.replace(/[^0-9.-]/g, ""));
          const bv = parseFloat(b.target.replace(/[^0-9.-]/g, ""));
          cmp = (isFinite(av) ? av : -Infinity) - (isFinite(bv) ? bv : -Infinity);
          break;
        }
        case "date":
        default:
          cmp = a.dateRaw.localeCompare(b.dateRaw); break;
      }
      return dir * cmp;
    });
  };
  const sortedReports = sortReports(reportRows);
  const toggleReportsSort = (key: string) => {
    if (reportsSortKey === key) {
      setUiPref("inbox.reportsSortDir", reportsSortDir === "asc" ? "desc" : "asc");
    } else {
      setUiPref("inbox.reportsSortKey", key);
      setUiPref("inbox.reportsSortDir", key === "ticker" || key === "source" ? "asc" : "desc");
    }
  };
  const reportsArrow = (key: string) => sortArrow(reportsSortKey === key, reportsSortDir);

  // Per-section collapsed state. Each section persists independently via
  // uiPrefs so the user's expand/collapse preferences stick across
  // refreshes and devices. Default for all: expanded.
  const eventsCollapsed = uiPrefs["inbox.section.events.collapsed"] === "1";
  const coverageCollapsed = uiPrefs["inbox.section.coverage.collapsed"] === "1";
  const reportsCollapsed = uiPrefs["inbox.section.reports.collapsed"] === "1";
  const toggleEvents = () => setUiPref("inbox.section.events.collapsed", eventsCollapsed ? "0" : "1");
  const toggleCoverage = () => setUiPref("inbox.section.coverage.collapsed", coverageCollapsed ? "0" : "1");
  const toggleReports = () => setUiPref("inbox.section.reports.collapsed", reportsCollapsed ? "0" : "1");

  // ── Coverage checklist ─────────────────────────────────────────────
  // Cross-reference pm:stocks (portfolio + watchlist) against the
  // pm:analyst-reports manifest to surface coverage gaps. The PM cares
  // about ensuring every scoreable name they're tracking has at least
  // ONE analyst report ingested.
  //
  // Match by canonical ticker so dashboard tickers stored as e.g. "CCO-T"
  // still match analyst-reports keyed as "CCO.TO" (and vice versa).
  type Coverage = {
    ticker: string;
    displayTicker: string;
    name: string;
    bucket: "Portfolio" | "Watchlist";
    hasRbc: boolean;
    hasJpm: boolean;
    /** When each source's PDF was last uploaded (ISO), null if none. */
    rbcDate: string | null;
    jpmDate: string | null;
    mornDate: string | null;
    /** Most recent ingested FactSet alert for this name (date + which report
     *  it was), null when none has arrived. */
    /** kind → newest entry of that kind (one table column each). */
    factset: Record<string, FactsetEntry>;
    /** Raw SIA score (0-10). Lives on the Stock itself. */
    sia: number | null;
    /** MarketEdge Power Rating (−60…+100). Drives the marketEdge score. */
    marketEdgePowerRating: number | null;
    /** MarketEdge opinion (long / neutral / avoid). */
    marketEdgeOpinion: MarketEdgeOpinion | null;
    /** Whether MarketEdge applies to this name. False for pure-Canadian
     *  (non-dual-listed) names — MarketEdge covers US listings only, so a
     *  blank there is "N/A", not a gap to chase. */
    marketEdgeApplies: boolean;
  };
  // Build lookup of canonical-ticker → which sources have reports.
  // Reports manifest itself is keyed by canonical form already, so we just
  // need to canonicalize the stock ticker before lookup.
  // Store the last-uploaded timestamp per source (null when absent) so the
  // coverage table can show recency, not just presence.
  const reportsByCanonical = new Map<string, { rbc: string | null; jpm: string | null; morningstar: string | null }>();
  if (reports) {
    for (const [key, tr] of Object.entries(reports)) {
      if (!tr) continue;
      const canon = canonicalTicker(key);
      reportsByCanonical.set(canon, {
        rbc: tr.rbc?.uploadedAt ?? null,
        jpm: tr.jpm?.uploadedAt ?? null,
        morningstar: tr.morningstar?.uploadedAt ?? null,
      });
    }
  }
  // Most recent FactSet alert per canonical ticker. The store keeps entries
  // newest-first, but sort defensively rather than trusting insertion order.
  const factsetByCanonical = new Map<string, Record<string, FactsetEntry>>();
  for (const [key, byKind] of Object.entries(factset)) {
    if (byKind && typeof byKind === "object") factsetByCanonical.set(canonicalTicker(key), byKind);
  }
  const scoreableStocks = stocks.filter((s) => isScoreable(s) && (s.bucket === "Portfolio" || s.bucket === "Watchlist"));
  const coverageRows: Coverage[] = scoreableStocks.map((s) => {
    const canon = canonicalTicker(s.ticker);
    const has = reportsByCanonical.get(canon);
    const fs = factsetByCanonical.get(canon);
    return {
      ticker: canon,
      displayTicker: s.ticker,
      name: s.name || s.ticker,
      bucket: s.bucket as "Portfolio" | "Watchlist",
      hasRbc: !!has?.rbc,
      hasJpm: !!has?.jpm,
      rbcDate: has?.rbc ?? null,
      jpmDate: has?.jpm ?? null,
      mornDate: has?.morningstar ?? null,
      factset: fs ?? {},
      sia: typeof s.sia === "number" ? s.sia : null,
      marketEdgePowerRating: typeof s.marketEdge?.powerRating === "number" ? s.marketEdge.powerRating : null,
      marketEdgeOpinion: s.marketEdge?.opinion ?? null,
      marketEdgeApplies: marketEdgeApplies(s),
    };
  });

  const coverageFilter = uiPrefs["inbox.coverageFilter"] || "all"; // all | missing | portfolio | watchlist
  const setCoverageFilter = (val: string) => setUiPref("inbox.coverageFilter", val);

  // Column sort, persisted via uiPrefs so the preference sticks across
  // refreshes and devices.
  type CoverageSortKey = "ticker" | "name" | "bucket" | "rbc" | "jpm" | "morn" | "factset" | "sia" | "marketEdge" | "status";
  const covSortKey = (uiPrefs["inbox.coverageSortKey"] as CoverageSortKey) || "status";
  const covSortDir = uiPrefs["inbox.coverageSortDir"] || "asc";
  const toggleCovSort = (key: CoverageSortKey) => {
    if (covSortKey === key) {
      setUiPref("inbox.coverageSortDir", covSortDir === "asc" ? "desc" : "asc");
    } else {
      setUiPref("inbox.coverageSortKey", key);
      // Sensible default: ascending for the new key. The user can flip on
      // a second click. "asc" for status surfaces missing rows first
      // (urgent at the top), which is the most useful default.
      setUiPref("inbox.coverageSortDir", "asc");
    }
  };
  const covArrow = (key: CoverageSortKey) => sortArrow(covSortKey === key, covSortDir);

  // Filter THEN sort. Comparator handles missing values by floating them
  // to the end of the sort regardless of direction.
  const filteredCoverage = coverageRows.filter((r) => {
    if (coverageFilter === "all") return true;
    if (coverageFilter === "missing") return !r.hasRbc && !r.hasJpm;
    if (coverageFilter === "portfolio") return r.bucket === "Portfolio";
    if (coverageFilter === "watchlist") return r.bucket === "Watchlist";
    return true;
  });
  const sortedCoverage = (() => {
    const dir = covSortDir === "asc" ? 1 : -1;
    const cmpNum = (a: number | null, b: number | null): number => {
      if (a == null && b == null) return 0;
      if (a == null) return 1;
      if (b == null) return -1;
      return a - b;
    };
    // Compare upload dates ascending (oldest first), missing floats to the end.
    const cmpDate = (a: string | null, b: string | null): number => {
      const ta = a ? Date.parse(a) : NaN;
      const tb = b ? Date.parse(b) : NaN;
      return cmpNum(isNaN(ta) ? null : ta, isNaN(tb) ? null : tb);
    };
    return [...filteredCoverage].sort((a, b) => {
      let cmp = 0;
      switch (covSortKey) {
        case "ticker": cmp = a.displayTicker.localeCompare(b.displayTicker); break;
        case "name": cmp = a.name.localeCompare(b.name); break;
        case "bucket": cmp = a.bucket.localeCompare(b.bucket); break;
        case "rbc": cmp = cmpDate(a.rbcDate, b.rbcDate); break;
        case "jpm": cmp = cmpDate(a.jpmDate, b.jpmDate); break;
        case "morn": cmp = cmpDate(a.mornDate, b.mornDate); break;
        case "factset": {
          const newest = (r: Coverage) =>
            Object.values(r.factset).map((v) => v.date).sort().slice(-1)[0] ?? null;
          cmp = cmpDate(newest(a), newest(b));
          break;
        }
        case "sia": cmp = cmpNum(a.sia, b.sia); break;
        case "marketEdge": cmp = cmpNum(a.marketEdgePowerRating, b.marketEdgePowerRating); break;
        case "status":
        default: {
          // Status priority: 0 = no reports (urgent), 1 = partial, 2 = both.
          // Ascending → urgent first. Descending → all-covered first.
          const score = (r: Coverage) =>
            (r.hasRbc ? 1 : 0) + (r.hasJpm ? 1 : 0);
          cmp = score(a) - score(b);
          // Tie-break on ticker for stability
          if (cmp === 0) cmp = a.displayTicker.localeCompare(b.displayTicker);
          break;
        }
      }
      return dir * cmp;
    });
  })();

  // A manual SIA edit bumps siaLastReadAt: the user's own way of saying
  // "this value is current". Clears the post-screenshot warning chip.
  const saveSia = (ticker: string, smax: number | null) => {
    updateStockFields(ticker, {
      sia: smax == null ? undefined : smax,
      siaLastReadAt: new Date().toISOString(),
    });
    const mapped = mapSmaxToRelativeStrength(smax);
    if (mapped != null) updateScore(ticker, "relativeStrength", mapped);
  };

  // Save MarketEdge Power Rating (−60…+100). Recomputes the marketEdge
  // score (0-2) via the same mapping the stock page uses. Preserves the
  // other marketEdge sub-fields (opinion / opinionScore / opinionDate).
  const saveMarketEdgePowerRating = (ticker: string, powerRating: number | null) => {
    const current = stocks.find((s) => s.ticker === ticker);
    const me = { ...(current?.marketEdge ?? {}) };
    if (powerRating == null) delete me.powerRating;
    else me.powerRating = powerRating;
    updateStockFields(ticker, { marketEdge: me });
    if (powerRating != null) {
      const mapped = mapPowerRatingToMarketEdge(powerRating);
      if (mapped != null) updateScore(ticker, "marketEdge", mapped);
    }
  };

  // Cycle the MarketEdge opinion (— → long → neutral → avoid → —), mirroring
  // the stock-page control. Opinion drives the early-warning flag, not the
  // score, so no score recompute here.
  const cycleMarketEdgeOpinion = (ticker: string, current: MarketEdgeOpinion | null) => {
    const cycle: (MarketEdgeOpinion | undefined)[] = [undefined, "long", "neutral", "avoid"];
    const idx = current == null ? 0 : Math.max(0, cycle.indexOf(current));
    const next = cycle[(idx + 1) % cycle.length];
    const stock = stocks.find((s) => s.ticker === ticker);
    const me = { ...(stock?.marketEdge ?? {}) };
    if (next == null) delete me.opinion;
    else me.opinion = next;
    updateStockFields(ticker, { marketEdge: me });
  };

  const totalCovered = coverageRows.filter((r) => r.hasRbc || r.hasJpm).length;
  const portfolioCovered = coverageRows.filter((r) => r.bucket === "Portfolio" && (r.hasRbc || r.hasJpm)).length;
  const portfolioTotal = coverageRows.filter((r) => r.bucket === "Portfolio").length;
  const watchlistCovered = coverageRows.filter((r) => r.bucket === "Watchlist" && (r.hasRbc || r.hasJpm)).length;
  const watchlistTotal = coverageRows.filter((r) => r.bucket === "Watchlist").length;
  const missingCount = coverageRows.filter((r) => !r.hasRbc && !r.hasJpm).length;

  // ── Per-source data-gap counts (the "know when data doesn't reflect"
  //    signal). A gap = a scoreable name with no value for that source.
  //    MarketEdge only counts names it applies to (US / dual-listed) — a
  //    pure-Canadian blank is N/A, not a gap.
  //    NB: we deliberately use "value missing" rather than the per-stock
  //    lastScreenshotAt/lastReadAt staleness signal. The PM sends SIA
  //    as SEPARATE Portfolio + Watchlist CSVs, so each import marks
  //    the other list's names as "not captured" — a false stale. A simple
  //    "does this name have a value?" check is the honest signal. ────────
  const siaGap = coverageRows.filter((r) => r.sia == null).length;
  const marketEdgeGap = coverageRows.filter((r) => r.marketEdgeApplies && r.marketEdgePowerRating == null).length;

  return (
    <div className="flex flex-col gap-3.5">
      <PageHeading lede="Everything that arrived, by email or dropped here: what it was read as, and where the data went." />
      {/* The drop box: any file, placed by its name and filed through the email intake. */}
      <DropBox onFiled={() => { setFiledTick((n) => n + 1); void load(true); }} />
      {/* When each research list was last read in, so the newest version is never a guess. */}
      <FiledReports tick={filedTick} />

      <ListUpdates tick={filedTick} />
      {/* Toolbar: the shell's top bar already names the page, so the first row
          is state + controls — webhook health, the last-100 tallies, the
          cached-events filter, and Refresh. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-1.5 text-[12.5px] text-ink-2" title={data?.configured ? "INBOX_SECRET is set in Vercel" : "INBOX_SECRET is not set in Vercel — the webhook will reject deliveries"}>
          <span className={`dot ${data?.configured ? "bg-pos" : "bg-neg"}`} />
          {data?.configured ? "Webhook configured" : "Webhook secret missing — set INBOX_SECRET in Vercel"}
        </span>
        <span className="text-[12.5px] text-ink-3" title="Across the last 100 events">
          <span className="font-mono text-pos">{successes}</span> ok
          {" · "}
          <span className="font-mono text-neg">{failures}</span> failed
        </span>
        <div className="seg" role="group" aria-label="Cached events">
          <button className={hideCached ? "on" : undefined} onClick={() => { if (!hideCached) toggleHideCached(); }} title="Hide cache-hit re-ingestions — they confirm dedup, nothing more">
            Hide cached{cachedCount > 0 && <span className="c">{cachedCount}</span>}
          </button>
          <button className={hideCached ? undefined : "on"} onClick={() => { if (hideCached) toggleHideCached(); }} title="Show every event, cache hits included">
            Show all
          </button>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {lastUpdated && (
            <span className="font-mono text-[11.5px] text-ink-3">
              {lastUpdated.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true })}
            </span>
          )}
          <button
            onClick={() => void load(true)}
            disabled={refreshing}
            className="inline-flex h-7 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-[12.5px] text-ink-2 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className={refreshing ? "animate-spin" : ""}><AppIcon name="refresh" size={13} /></span>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {/* ── Coverage Checklist ──
          Cross-references pm:stocks against pm:analyst-reports to surface
          gaps: scoreable Portfolio + Watchlist tickers that don't yet have
          a single analyst report ingested. Surfaces the actionable
          "what's still missing" view alongside the activity log. */}
      <section className="panel">
        <CollapsibleHeader
          collapsed={coverageCollapsed}
          onToggle={toggleCoverage}
          title="Coverage checklist"
          meta={
            <span className="text-[11px] text-ink-3">
              {totalCovered}/{coverageRows.length} covered ·
              <span className="ml-1">Portfolio {portfolioCovered}/{portfolioTotal}</span> ·
              <span className="ml-1">Watchlist {watchlistCovered}/{watchlistTotal}</span>
              {missingCount > 0 && (
                <span className="ml-2 text-neg">{missingCount} missing</span>
              )}
            </span>
          }
          action={
            <div className="seg" role="group" aria-label="Coverage filter">
              {[
                { key: "all", label: "All" },
                { key: "missing", label: "Missing only" },
                { key: "portfolio", label: "Portfolio" },
                { key: "watchlist", label: "Watchlist" },
              ].map((b) => (
                <button
                  key={b.key}
                  onClick={() => setCoverageFilter(b.key)}
                  className={coverageFilter === b.key ? "on" : undefined}
                >
                  {b.label}
                </button>
              ))}
            </div>
          }
        />
        {!coverageCollapsed && coverageRows.length > 0 && (
          // Per-source data-freshness strip — at a glance, how many names are
          // missing or stale for each external feed. Green when a source is
          // fully reflected; amber with a count when something didn't land.
          <StatStrip
            cols={2}
            className="!rounded-none !border-x-0 !border-t-0 !border-b-line-soft"
            items={[
              { label: "SIA", gap: siaGap },
              { label: "MarketEdge", gap: marketEdgeGap },
            ].map((f) => ({
              label: f.label,
              value: (
                <span className="inline-flex items-center gap-1.5">
                  <span className={`dot ${f.gap === 0 ? "bg-pos" : "bg-warn"}`} />
                  <span className={f.gap === 0 ? "text-pos" : "text-warn"}>
                    {f.gap === 0 ? "All current" : `${f.gap} to check`}
                  </span>
                </span>
              ),
              title: f.gap === 0
                ? `${f.label}: every applicable name has a current value.`
                : `${f.label}: ${f.gap} name${f.gap === 1 ? "" : "s"} missing a value or not captured by the last import — flagged in the table below.`,
            }))}
          />
        )}
        {!coverageCollapsed && (coverageRows.length === 0 ? (
          <EmptyState
            glyph={<AppIcon name="table" size={18} />}
            title="No scoreable stocks yet"
            body="Add Portfolio or Watchlist names on the dashboard to start tracking analyst coverage."
          />
        ) : sortedCoverage.length === 0 ? (
          <EmptyState
            glyph={<AppIcon name={coverageFilter === "missing" ? "check" : "filter"} size={18} />}
            title={coverageFilter === "missing" ? "No coverage gaps" : "No stocks match this filter"}
            body={coverageFilter === "missing" ? "Every scoreable stock has at least one source." : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
          <table className="data-table table-fixed">
            <thead>
              <tr>
                <th className="w-[86px] cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("ticker")}>Ticker{covArrow("ticker")}</th>
                <th className="cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("name")}>Name{covArrow("name")}</th>
                <th className="w-[76px] cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("bucket")}>Bucket{covArrow("bucket")}</th>
                {/* Seven date columns became two grouped cells. Fourteen columns
                    could not fit the tile, so cell content overlapped its
                    neighbour; every date is still here, sortable, in a third of
                    the width. */}
                <th className="w-[152px]" title="Analyst PDFs on file. Amber >90d, red >180d.">
                  <div className="flex items-center gap-1.5">
                    <span>Reports</span>
                    <span className="flex gap-1 font-normal text-ink-faint">
                      {([["rbc", "RBC"], ["jpm", "JPM"], ["morn", "MS"]] as const).map(([k, l]) => (
                        <button key={k} type="button" onClick={() => toggleCovSort(k)} className="hover:text-ink" title={`Sort by ${l} recency (oldest first)`}>
                          {l}{covArrow(k)}
                        </button>
                      ))}
                    </span>
                  </div>
                </th>
                <th className="w-[184px] cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("factset")} title="Newest FactSet alert of each kind held for this name.">
                  FactSet{covArrow("factset")}
                </th>
                <th className="n w-[58px] cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("sia")} title="SIA SMAX score (0-10 integer). Maps to relativeStrength: 8-10 → 2, 6-7 → 1, 0-5 → 0.">SIA SMAX{covArrow("sia")}</th>
                <th className="n w-[88px] cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("marketEdge")} title="MarketEdge Power Rating (−60…+100) and Opinion. Power Rating drives the marketEdge score: ≥ +60 → 2 (Long), −27…+59 → 1 (Neutral), < −27 → 0 (Avoid). Click the rating to edit; click the opinion chip to cycle. N/A for pure-Canadian names (MarketEdge covers US listings only).">MarketEdge{covArrow("marketEdge")}</th>
                <th className="w-[104px] cursor-pointer select-none hover:text-ink" onClick={() => toggleCovSort("status")} title="Sort by overall coverage status (No reports / Partial / Both). Ascending shows gaps first.">Status{covArrow("status")}</th>
              </tr>
            </thead>
            <tbody>
              {sortedCoverage.map((r) => {
                const fullyCovered = r.hasRbc && r.hasJpm;
                const partiallyCovered = (r.hasRbc || r.hasJpm) && !fullyCovered;
                const noCoverage = !r.hasRbc && !r.hasJpm;
                return (
                  <tr
                    key={`${r.bucket}-${r.displayTicker}`}
                    className={noCoverage ? "[&>td]:bg-neg-soft" : undefined}
                  >
                    <td>
                      <Link href={`/stock/${r.displayTicker.toLowerCase()}`} className="font-mono font-semibold text-ink hover:underline">
                        {displayTicker(r.displayTicker)}
                      </Link>
                    </td>
                    <td className="break-words leading-[1.35] text-ink-2" title={r.name}>{r.name}</td>
                    <td>
                      <span className={r.bucket === "Portfolio" ? "text-ink-2" : "text-ink-3"}>{r.bucket}</span>
                    </td>
                    <td>
                      <div className="grid grid-cols-3 gap-x-1.5">
                        {([
                          ["RBC", r.rbcDate, "RBC report"],
                          ["JPM", r.jpmDate, "JPM report"],
                          ["MS", r.mornDate, "Morningstar report (optional source)"],
                        ] as const).map(([label, date, what]) => (
                          <div key={label} className="min-w-0 text-center">
                            <div className="text-[10px] leading-none text-ink-faint">{label}</div>
                            {date ? (
                              <div className={`text-[11.5px] font-semibold leading-tight ${staleClass(daysSince(date))}`} title={`${what} last uploaded ${fmtTime(date)}${(daysSince(date) ?? 0) > 90 ? " — worth checking for a newer one" : ""}`}>
                                {fmtReportDate(date)}
                              </div>
                            ) : (
                              <div className="text-[11.5px] leading-tight text-ink-faint" title={`No ${what} yet`}>—</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="grid grid-cols-4 gap-x-1.5">
                        {FACTSET_COLS.map((c) => {
                          const e = r.factset[c.kind];
                          return (
                            <div key={c.kind} className="min-w-0 text-center">
                              <div className="truncate text-[10px] leading-none text-ink-faint" title={c.head}>{c.head.slice(0, 4)}</div>
                              {e ? (
                                <div
                                  className={`text-[11.5px] font-semibold leading-tight ${staleClass(daysSince(e.date))}`}
                                  title={`${e.label}${e.event ? ` — ${e.event}` : ""} (${e.date})`}
                                >
                                  {fmtReportDate(e.date)}
                                </div>
                              ) : (
                                <div className="text-[11.5px] leading-tight text-ink-faint" title={`No ${c.head} alert ingested for this name yet`}>—</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </td>
                    <td className="n">
                      <div className="flex items-center justify-end gap-1">
                        {r.sia == null && (
                          <span className="inline-flex text-warn" title="No SIA SMAX for this name yet. Send the SIA CSV export, or edit the value here."><AppIcon name="warn" size={11} /></span>
                        )}
                        <EditableNumberCell
                          value={r.sia}
                          step="1"
                          min={0}
                          max={10}
                          onCommit={(next) => saveSia(r.displayTicker, next)}
                          width="w-14"
                          placeholder="—"
                          ariaLabel={`SIA SMAX for ${r.displayTicker}`}
                          formatDisplay={(n) => String(Math.round(n))}
                        />
                      </div>
                    </td>
                    {/* MarketEdge: Power Rating (editable) + Opinion chip
                        (click to cycle). N/A for pure-Canadian names. */}
                    <td className="n">
                      {r.marketEdgeApplies ? (
                        <div className="flex items-center justify-end gap-1.5">
                          {r.marketEdgePowerRating == null && (
                            <span className="inline-flex text-warn" title="No MarketEdge Power Rating for this name yet. Send the ChartScout Likes CSV, or edit the value here."><AppIcon name="warn" size={11} /></span>
                          )}
                          <EditableNumberCell
                            value={r.marketEdgePowerRating}
                            step="1"
                            min={-60}
                            max={100}
                            onCommit={(next) => saveMarketEdgePowerRating(r.displayTicker, next)}
                            width="w-14"
                            placeholder="—"
                            ariaLabel={`MarketEdge Power Rating for ${r.displayTicker}`}
                            formatDisplay={(n) => String(Math.round(n))}
                          />
                          <button
                            type="button"
                            onClick={() => cycleMarketEdgeOpinion(r.displayTicker, r.marketEdgeOpinion)}
                            title="Click to cycle MarketEdge opinion: — → Long → Neutral → Avoid"
                            className={`rounded-control border px-1.5 py-0.5 text-[11px] transition-colors ${
                              r.marketEdgeOpinion === "long" ? "border-pos-border bg-pos-soft text-pos"
                              : r.marketEdgeOpinion === "avoid" ? "border-neg-border bg-neg-soft text-neg"
                              : r.marketEdgeOpinion === "neutral" ? "border-line bg-surface-2 text-ink-2"
                              : "border-line bg-surface text-ink-3"
                            }`}
                          >
                            {r.marketEdgeOpinion === "long" ? "Long" : r.marketEdgeOpinion === "avoid" ? "Avoid" : r.marketEdgeOpinion === "neutral" ? "Neutral" : "—"}
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-ink-3" title="MarketEdge (ChartScout) covers US-listed stocks only. This pure-Canadian name is excluded from the marketEdge category, so a blank here is expected — not a gap.">N/A</span>
                      )}
                    </td>
                    <td>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`dot ${fullyCovered ? "bg-pos" : partiallyCovered ? "bg-warn" : "bg-neg"}`} />
                        {fullyCovered ? "Both" : partiallyCovered ? "Partial" : "No reports"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        ))}
      </section>

      <section className="panel">
        <CollapsibleHeader
          collapsed={eventsCollapsed}
          onToggle={toggleEvents}
          title="Recent ingestion events"
          meta={<span className="text-[11px] text-ink-3">{events.length} total · {visibleEvents.length} shown</span>}
        />
        {!eventsCollapsed && (loading && events.length === 0 ? (
          <p className="px-3.5 py-3 text-[12.5px] text-ink-3">Loading…</p>
        ) : error ? (
          <p className="px-3.5 py-3 text-[12.5px] text-neg">{error}</p>
        ) : events.length === 0 ? (
          <EmptyState
            glyph={<AppIcon name="inbox" size={18} />}
            title="No ingestion events yet"
            body="Once the Apps Script runs and forwards an email, events will appear here."
          />
        ) : visibleEvents.length === 0 ? (
          <EmptyState
            glyph={<AppIcon name="check" size={18} />}
            title="Nothing but cache hits"
            body={`All ${cachedCount} recent event${cachedCount === 1 ? "" : "s"} ${cachedCount === 1 ? "is a" : "are"} cached re-ingestion${cachedCount === 1 ? "" : "s"} — no Anthropic spend, data unchanged. Switch to "Show all" to see them.`}
          />
        ) : (
          <div>
          <table className="data-table table-fixed break-words">
            <thead>
              <tr>
                <th className="w-[13%]">Time</th>
                <th className="w-[11%]">Status</th>
                <th className="w-[15%]">Ticker · Source</th>
                <th className="w-[24%]">Subject / Sender</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {visibleEvents.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="text-ink-3">{fmtTime(e.receivedAt)}</td>
                  <td>
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`dot ${statusDot(e.status)}`} />
                      {e.status}
                    </span>
                    {e.cached && (
                      <span className="ml-1.5 text-[11px] text-ink-3" title="Hash-gated cache hit — no Anthropic spend">cached</span>
                    )}
                  </td>
                  <td>
                    {e.ticker ? (
                      <span className="font-mono font-semibold text-ink">{displayTicker(e.ticker)}</span>
                    ) : (
                      <span className="text-ink-faint">—</span>
                    )}
                    {e.source && <span className="ml-1.5 text-[11px] text-ink-3">{e.source}</span>}
                  </td>
                  <td>
                    {e.subject ? <div className="truncate" title={e.subject}>{e.subject}</div> : <div className="text-ink-faint">—</div>}
                    {e.sender && <div className="truncate text-[11px] text-ink-3" title={e.sender}>{e.sender}</div>}
                  </td>
                  <td className="text-ink-2">
                    {e.message}
                    {e.filename && (
                      <div className="mt-0.5 text-[11px] text-ink-3">
                        {e.filename} · {fmtBytes(e.size)}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ))}
      </section>

      {/* ── All Ingested Reports ──
          Permanent per-(ticker, source) view read directly from
          pm:analyst-reports — not capped at 100 like the events log.
          Shows the ORIGINAL extraction date (extractedAt) rather than the
          last-retry date, so cached re-ingestions don't make stale reports
          look freshly processed. */}
      <section className="panel">
        <CollapsibleHeader
          collapsed={reportsCollapsed}
          onToggle={toggleReports}
          title="All ingested reports"
          meta={
            <span className="text-[11px] text-ink-3">
              {reportRows.length} report{reportRows.length === 1 ? "" : "s"} across {new Set(reportRows.map((r) => r.ticker)).size} ticker{new Set(reportRows.map((r) => r.ticker)).size === 1 ? "" : "s"}
            </span>
          }
        />
        {!reportsCollapsed && (reports === null ? (
          <p className="px-3.5 py-3 text-[12.5px] text-ink-3">Loading…</p>
        ) : reportRows.length === 0 ? (
          <EmptyState
            glyph={<AppIcon name="doc" size={18} />}
            title="No reports stored yet"
            body="Once a PDF is fully ingested — by email, it appears here permanently."
          />
        ) : (
          <div>
          <table className="data-table table-fixed break-words">
            <thead>
              <tr>
                <th className="cursor-pointer select-none hover:text-ink" onClick={() => toggleReportsSort("ticker")}>Ticker{reportsArrow("ticker")}</th>
                <th className="cursor-pointer select-none hover:text-ink" onClick={() => toggleReportsSort("source")}>Source{reportsArrow("source")}</th>
                <th className="cursor-pointer select-none hover:text-ink" onClick={() => toggleReportsSort("date")}>Extracted{reportsArrow("date")}</th>
                <th className="cursor-pointer select-none hover:text-ink" onClick={() => toggleReportsSort("rating")}>Rating{reportsArrow("rating")}</th>
                <th className="n cursor-pointer select-none hover:text-ink" onClick={() => toggleReportsSort("target")}>Target{reportsArrow("target")}</th>
                <th>File</th>
              </tr>
            </thead>
            <tbody>
              {sortedReports.map((r) => (
                <tr key={`${r.ticker}-${r.source}`}>
                  <td>
                    <Link href={`/stock/${r.ticker.toLowerCase()}`} className="font-mono font-semibold text-ink hover:underline">
                      {displayTicker(r.ticker)}
                    </Link>
                  </td>
                  <td className="text-ink-3">{r.source}</td>
                  <td>{r.date}</td>
                  <td>
                    <span className={
                      r.rating.toLowerCase().includes("outperform") || r.rating.toLowerCase().includes("overweight")
                        ? "text-pos"
                        : r.rating.toLowerCase().includes("underperform") || r.rating.toLowerCase().includes("underweight")
                        ? "text-neg"
                        : r.rating === "—"
                        ? "text-ink-3"
                        : "text-warn"
                    }>
                      {r.rating}
                    </span>
                  </td>
                  <td className="n">{r.target}</td>
                  <td className="truncate text-ink-3" title={r.fileSize}>{r.fileSize}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ))}
      </section>

    </div>
  );
}
