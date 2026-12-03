"use client";

/**
 * Portfolio Snapshot — the home page (Nov 24 2026 hackathon, Phase 1).
 * "What's our model up?" answered at a glance, in the look of the landscape
 * client-report slide (cream cards, navy + gold, serif headings).
 *
 *   mandate toggle · Holdings (as held / look-through) · asset
 *   allocation · sector exposure · performance by period
 *
 * FACTS ONLY and READ-ONLY. Everything comes from the same `useReportData`
 * hook the client report uses (positions × live prices, look-through fund
 * holdings), the recorded model series, and price history. It writes
 * nothing except the chosen mandate / tab / period into pm:ui-prefs.
 *
 * Deliberately NOT here (team decision): drawdown, upside / downside
 * capture, performance notes, and Core-vs-sleeve performance (that belongs
 * on the Performance page). The underlying logic is untouched.
 */

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Playfair_Display } from "next/font/google";
import { useStocks } from "@/app/lib/StockContext";
import { useReportData, type ReportAllocationSlice } from "@/app/lib/useReportData";
import type { PimProfileType } from "@/app/lib/pim-types";
import { useBenchmarkHistory } from "@/app/lib/useBenchmarkHistory";
import { useLiveTodayReturn } from "@/app/lib/useLiveTodayReturn";
import { isUsTradingDay } from "@/app/lib/last-close";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { holdingsEarnings, withinWindow, type LiveEarningsDate } from "@/app/lib/holdings-earnings";
import { yahooClassShare } from "@/app/lib/yahoo-symbol";
import { tickerMatch } from "@/app/lib/rebalance";
import { Explain } from "@/app/components/Explain";
import { WhyPopup, useWhyStore } from "@/app/components/holdings/WhyWeOwn";
import { displayTicker } from "@/app/lib/ticker";

const serif = Playfair_Display({ subsets: ["latin"], style: ["normal", "italic"], weight: ["500", "600", "700"], display: "swap" });
const SERIF = serif.style.fontFamily;

// The client report's palette (app/(dashboard)/client-report/page.tsx THEME).
const T = {
  navy: "#0A2A50",
  gold: "#B8893F",
  goldBand: "#DEB165",
  cream: "#FBF7EE",
  card: "#FFFDF8",
  sky: "#DCE7F2",
  ink: "#1C2B44",
  muted: "#5F6B7E",
  rule: "#E6DAC0",
  pos: "#2F7D5B",
  neg: "#B4423C",
} as const;
const SLICE: Record<ReportAllocationSlice["key"], string> = {
  coreEtfs: "#0A2A50", usEquity: "#3D6AA3", canadianEquity: "#B8893F", globalEquity: "#7FA3CC",
  fixedIncome: "#8A97AB", alternatives: "#DEB165", preferredShares: "#5B4A7A", cash: "#CFC4AE",
};
const SECTOR_RAMP = ["#0A2A50", "#1D4272", "#305A93", "#4673AE", "#6189C0", "#7FA0CF", "#9DB7DC", "#B9CCE6"];

const MANDATES: { id: PimProfileType; label: string }[] = [
  { id: "conservative", label: "Conservative" },
  { id: "balanced", label: "Balanced" },
  { id: "growth", label: "Growth" },
  { id: "allEquity", label: "All-Equity" },
];

type Period = "intraday" | "1d" | "1w" | "1m" | "3m" | "ytd" | "1y" | "si";
/** Intraday = today's move so far; 1D = the last COMPLETED trading day before today (the team's call, Dec 2026). */
const PERIODS: { id: Period; label: string; long: string }[] = [
  { id: "intraday", label: "Intraday", long: "today so far: latest value vs the prior close" },
  { id: "1d", label: "1D", long: "the previous trading day, close to close" },
  { id: "1w", label: "1W", long: "1 week" },
  { id: "1m", label: "1M", long: "1 month" },
  { id: "3m", label: "3M", long: "3 months" },
  { id: "ytd", label: "YTD", long: "year to date" },
  { id: "1y", label: "1Y", long: "1 year" },
  { id: "si", label: "Since inception", long: "since inception" },
];
const TRADING_DAYS: Partial<Record<Period, number>> = { "1d": 1, "1w": 5, "1m": 21, "3m": 63 };

/** The one return column on the Holdings card (Nov 25 team session): chosen from a dropdown, default Today. */
type Ret = "today" | "1d" | "1w" | "1m" | "3m" | "ytd";
const RETS: { id: Ret; label: string; long: string }[] = [
  { id: "today", label: "Intraday", long: "today so far (latest price vs the prior close)" },
  { id: "1d", label: "1D", long: "the previous trading day, close to close" },
  { id: "1w", label: "1W", long: "1 week" },
  { id: "1m", label: "1M", long: "1 month" },
  { id: "3m", label: "3M", long: "3 months" },
  { id: "ytd", label: "YTD", long: "year to date" },
];

type Pt = { date: string; value: number };
const ET = "America/New_York";
const dayOf = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ET }).format(new Date(ms));

/** Return (%) over a period on one series. `inception` = the model's first recorded day. Null when the series does not reach back far enough. */
function periodReturn(series: Pt[], p: Period, inception: string | null): number | null {
  if (p === "intraday") return intradayReturn(series, null);
  if (p === "1d") return prevDayReturn(series);
  if (series.length < 2) return null;
  const last = series[series.length - 1];
  let base: Pt | null = null;
  const n = TRADING_DAYS[p];
  if (n != null) base = series.length - 1 - n >= 0 ? series[series.length - 1 - n] : null;
  else {
    let start: string | null = null;
    if (p === "ytd") start = `${last.date.slice(0, 4)}-01-01`;
    else if (p === "1y") start = `${Number(last.date.slice(0, 4)) - 1}${last.date.slice(4)}`;
    else start = inception;
    if (!start) return null;
    // YTD is measured from the last close BEFORE the year began; 1Y and
    // since-inception from the last close on or before the start date.
    for (const pt of series) {
      if (p === "ytd" ? pt.date < start : pt.date <= start) base = pt;
      else break;
    }
    // The series must actually reach the start (within a week), or it is not that period.
    if (base && p !== "ytd" && Date.parse(start) - Date.parse(base.date) > 7 * 86_400_000) base = null;
  }
  if (!base || !(base.value > 0)) return null;
  return (last.value / base.value - 1) * 100;
}

/** Today's move (%): the series' own entry for today vs the close before it; else the live figure passed in. Null on a day with neither. */
function intradayReturn(series: Pt[], live: number | null, today: string = dayOf(Date.now())): number | null {
  const last = series[series.length - 1];
  if (last && last.date === today && series.length >= 2) {
    const prev = series[series.length - 2];
    return prev.value > 0 ? (last.value / prev.value - 1) * 100 : null;
  }
  return live != null && Number.isFinite(live) ? live : null;
}
/** The last completed trading day BEFORE today (%), close to close. */
function prevDayReturn(series: Pt[], today: string = dayOf(Date.now())): number | null {
  let i = series.length - 1;
  while (i >= 0 && series[i].date >= today) i--;
  if (i < 1) return null;
  return series[i - 1].value > 0 ? (series[i].value / series[i - 1].value - 1) * 100 : null;
}
/** The day the 1D figure is for. */
function prevDayDate(series: Pt[], today: string = dayOf(Date.now())): string | null {
  let i = series.length - 1;
  while (i >= 0 && series[i].date >= today) i--;
  return i >= 1 ? series[i].date : null;
}

const pct = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(d)}%`);
const signed = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}%`);
const tone = (v: number | null | undefined) => (v == null || !Number.isFinite(v) || v === 0 ? T.ink : v > 0 ? T.pos : T.neg);
const fmtDay = (iso: string | null | undefined) => {
  if (!iso) return "—";
  // A plain date is shown as written; a timestamp is shown as its Eastern day.
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = plain ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: plain ? "UTC" : ET });
};

const isFund = (sym: string) => /^[A-Z]{2,4}\d{2,5}(-T)?$/i.test(sym);
/** Price-history ticker for a model symbol. Mutual funds (FUNDSERV codes) go bare, and get their NAV history with distributions reinvested. */
const historyTicker = (sym: string) => (isFund(sym) ? sym.replace(/-T$/i, "") : sym.endsWith("-T") ? yahooClassShare(sym.replace(/-T$/, ".TO")) : sym);

/**
 * The last view, kept in THIS browser so the page paints at once on the next
 * visit and then updates itself. A convenience copy only: never a source of
 * record, never written to the server, always labelled with its time while it
 * is what is on screen. `id` says what the copy describes (a mandate, a list
 * of symbols); a copy for a different id is ignored.
 */
function useSaved<T>(slot: string, id: string, live: T | null): { value: T | null; savedAt: string | null } {
  const [kept, setKept] = useState<{ slot: string; id: string; at: string; value: T } | null>(null);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    // Read after mount (the server render has no browser storage).
    Promise.resolve().then(() => {
      if (!alive) return;
      try {
        const raw = window.localStorage.getItem(`snapshot.saved.${slot}`);
        const parsed = raw ? (JSON.parse(raw) as { id?: string; at?: string; value?: T }) : null;
        if (parsed && parsed.id === id && parsed.at && parsed.value != null) setKept({ slot, id, at: parsed.at, value: parsed.value });
      } catch {
        /* no saved copy — the page simply waits for live data */
      }
    });
    return () => {
      alive = false;
    };
  }, [slot, id]);
  useEffect(() => {
    if (live == null || !id) return;
    try {
      window.localStorage.setItem(`snapshot.saved.${slot}`, JSON.stringify({ id, at: new Date().toISOString(), value: live }));
    } catch {
      /* storage full or blocked — nothing depends on it */
    }
  }, [slot, id, live]);
  if (live != null) return { value: live, savedAt: null };
  return kept && kept.slot === slot && kept.id === id ? { value: kept.value, savedAt: kept.at } : { value: null, savedAt: null };
}

function useHoldingHistory(symbols: string[], slot = "history"): { series: Record<string, Pt[]>; at: string | null } {
  const key = symbols.join(",");
  const [state, setState] = useState<{ key: string; series: Record<string, Pt[]>; at: string | null }>({ key: "", series: {}, at: null });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const syms = key.split(",");
    fetch("/api/report-history", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tickers: syms.map(historyTicker), range: "1y", funds: true }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { series?: Record<string, [number, number][]>; fetchedAt?: string } | null) => {
        if (!alive || !d?.series) return;
        const series: Record<string, Pt[]> = {};
        for (const s of syms) series[s] = (d.series[historyTicker(s)] ?? []).map(([ms, v]) => ({ date: dayOf(ms), value: v }));
        setState({ key, series, at: d.fetchedAt ?? new Date().toISOString() });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [key]);
  const fresh = state.key === key && key ? state : null;
  const saved = useSaved(slot, key, fresh);
  return saved.value ?? { series: {}, at: null };
}

type SinceRow = { symbol: string; since: string; returnPct: number | null; sinceAddedPct?: number | null; reason: string | null };
type SinceData = { onFile: boolean; through?: string; bookLabel?: string; ownLog?: boolean; rows: SinceRow[] };
/** Price change vs average cost for each position still held, from the SIA transaction log (read-only route). */
function useSincePurchase(mandate: string): { data: SinceData | null; failed: boolean } {
  const [state, setState] = useState<{ key: string; data: SinceData | null; failed: boolean }>({ key: "", data: null, failed: false });
  useEffect(() => {
    if (!mandate) return;
    let alive = true;
    fetch(`/api/since-purchase?mandate=${encodeURIComponent(mandate)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: SinceData) => alive && setState({ key: mandate, data: d && Array.isArray(d.rows) ? d : null, failed: !(d && Array.isArray(d.rows)) }))
      .catch(() => alive && setState({ key: mandate, data: null, failed: true }));
    return () => {
      alive = false;
    };
  }, [mandate]);
  const saved = useSaved("since", mandate, state.key === mandate ? state.data : null);
  return { data: saved.value, failed: state.key === mandate && state.failed };
}

type FxImpact = { profile: string; from: string; contributionPct: number | null; fxPct: number | null; unhedgedWeight: number; unclassifiedWeight: number; fxEnd: { date: string } | null; rows?: { symbol: string; name: string; weight: number; cls: string; reason: string }[] };
/** Currency impact on the mandate's return, year to date (the existing read-only estimate). */
function useCurrencyImpact(mandate: string): { data: FxImpact | null; failed: boolean } {
  const [state, setState] = useState<{ key: string; data: FxImpact | null; failed: boolean }>({ key: "", data: null, failed: false });
  useEffect(() => {
    if (!mandate) return;
    let alive = true;
    const from = `${new Date().getFullYear()}-01-01`;
    fetch(`/api/currency-impact?from=${from}&profile=${encodeURIComponent(mandate)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: FxImpact) => alive && setState({ key: mandate, data: d?.profile === mandate ? d : null, failed: d?.profile !== mandate }))
      .catch(() => alive && setState({ key: mandate, data: null, failed: true }));
    return () => {
      alive = false;
    };
  }, [mandate]);
  const fresh = state.key === mandate ? state.data : null;
  const saved = useSaved("fx", mandate, fresh);
  return { data: saved.value, failed: state.key === mandate && state.failed };
}

/** /api/prices ticker for a model or look-through symbol (same mapping the Positioning tab uses). */
const priceTicker = (s: string) => {
  if (/^[A-Z]{2,4}\d{2,5}(-T)?$/i.test(s)) return s.replace(/-T$/i, "");
  if (s.endsWith("-T")) return s.replace("-T", ".TO");
  if (s.endsWith(".U")) return s.replace(".U", "-U.TO");
  return s;
};

/** Today's move per symbol: latest price vs the prior close (the existing /api/prices POST). Null when either is missing. */
function useDayMoves(symbols: string[]): { moves: Record<string, number | null>; at: string | null } {
  const key = [...new Set(symbols)].sort().join(",");
  const [state, setState] = useState<{ moves: Record<string, number | null>; at: string | null }>({ moves: {}, at: null });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const syms = key.split(",");
    const load = () =>
      fetch("/api/prices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tickers: syms.map(priceTicker) }) })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { prices?: Record<string, number | null>; previousCloses?: Record<string, number | null> } | null) => {
          if (!alive || !d?.prices) return;
          const moves: Record<string, number | null> = {};
          for (const s of syms) {
            const t = priceTicker(s);
            const px = d.prices[t] ?? d.prices[s];
            const pc = d.previousCloses?.[t] ?? d.previousCloses?.[s];
            moves[s] = typeof px === "number" && typeof pc === "number" && px > 0 && pc > 0 ? (px / pc - 1) * 100 : null;
          }
          setState({ moves, at: new Date().toISOString() });
        })
        .catch(() => {});
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [key]);
  const saved = useSaved("day", key, state.at ? state : null);
  return saved.value ?? state;
}

type Sort<K extends string> = { key: K; dir: "asc" | "desc" };
/** Numbers: missing values always sort last, whichever direction. Text: A–Z. */
function compare(a: number | string | null | undefined, b: number | string | null | undefined, dir: "asc" | "desc"): number {
  if (typeof a === "string" || typeof b === "string") {
    const r = String(a ?? "").localeCompare(String(b ?? ""), "en", { sensitivity: "base" });
    return dir === "asc" ? r : -r;
  }
  const an = a == null || !Number.isFinite(a), bn = b == null || !Number.isFinite(b);
  if (an && bn) return 0;
  if (an) return 1;
  if (bn) return -1;
  return dir === "asc" ? (a as number) - (b as number) : (b as number) - (a as number);
}

/** A clickable column heading. First click sorts high-to-low for numbers, A–Z for text; a second click reverses. */
function SortTh<K extends string>({ k, label, sort, onSort, right, text, title, wrap }: { k: K; label: string; sort: Sort<K>; onSort: (s: Sort<K>) => void; right?: boolean; text?: boolean; title?: string; /** Let a long heading break onto two lines, so the table fits its card with no sideways scroll. */ wrap?: boolean }) {
  const on = sort.key === k;
  const next: Sort<K> = on ? { key: k, dir: sort.dir === "asc" ? "desc" : "asc" } : { key: k, dir: text ? "asc" : "desc" };
  return (
    <th className={`${wrap ? TH.replace("whitespace-nowrap", "whitespace-normal leading-tight align-bottom") : TH} ${right ? "text-right" : "text-left"}`} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(next)} title={title ?? `Sort by ${label.toLowerCase()}`} className="inline-flex items-center gap-1 uppercase tracking-[0.1em] hover:underline" style={{ color: on ? T.navy : T.muted }}>
        {label}
        <span aria-hidden="true" className="text-[10px]" style={{ opacity: on ? 1 : 0.35 }}>{on ? (sort.dir === "asc" ? "▲" : "▼") : "▼"}</span>
      </button>
    </th>
  );
}

// ── Pieces ──

function CardBox({ eyebrow, right, children, tone: bg = "cream" }: { eyebrow: string; right?: React.ReactNode; children: React.ReactNode; tone?: "cream" | "sky" }) {
  return (
    <section className="flex min-w-0 flex-col rounded-[10px] border" style={{ backgroundColor: bg === "sky" ? T.sky : T.card, borderColor: T.rule }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-3" style={{ borderColor: T.rule }}>
        <span className="text-[12.5px] font-semibold uppercase tracking-[0.14em]" style={{ color: T.navy }}>{eyebrow}</span>
        {right && <div className="ml-auto flex flex-wrap items-center gap-1.5">{right}</div>}
      </div>
      <div className="min-w-0 flex-1 px-5 py-4">{children}</div>
    </section>
  );
}

function Pill({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={on}
      className="h-9 rounded-full border px-4 text-[14px] font-semibold transition-colors"
      style={on ? { backgroundColor: T.navy, borderColor: T.navy, color: "#fff" } : { backgroundColor: "#fff", borderColor: T.rule, color: T.ink }}
    >
      {children}
    </button>
  );
}

function Donut({ slices, size = 150 }: { slices: ReportAllocationSlice[]; size?: number }) {
  const rows = slices.filter((s) => s.weight > 0);
  const total = rows.reduce((a, s) => a + s.weight, 0);
  if (!rows.length || total <= 0) return <p className="text-[14px]" style={{ color: T.muted }}>No allocation data.</p>;
  const r = size / 2 - 2, c = size / 2, inner = r * 0.56;
  let acc = 0;
  const arc = (from: number, to: number) => {
    const a0 = (from / total) * 2 * Math.PI - Math.PI / 2, a1 = (to / total) * 2 * Math.PI - Math.PI / 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad: number, a: number) => `${(c + rad * Math.cos(a)).toFixed(2)},${(c + rad * Math.sin(a)).toFixed(2)}`;
    return `M${p(r, a0)} A${r},${r} 0 ${large} 1 ${p(r, a1)} L${p(inner, a1)} A${inner},${inner} 0 ${large} 0 ${p(inner, a0)} Z`;
  };
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Asset allocation" className="shrink-0">
        {rows.length === 1 ? (
          <circle cx={c} cy={c} r={(r + inner) / 2} fill="none" stroke={SLICE[rows[0].key] ?? rows[0].color} strokeWidth={r - inner} />
        ) : (
          rows.map((s) => {
            const d = arc(acc, acc + s.weight);
            acc += s.weight;
            return <path key={s.key} d={d} fill={SLICE[s.key] ?? s.color} stroke={T.card} strokeWidth={1} />;
          })
        )}
      </svg>
      <ul className="flex min-w-[170px] flex-1 flex-col gap-1.5">
        {rows.map((s) => (
          <li key={s.key} className="flex items-center gap-2.5 text-[14.5px]" style={{ color: T.ink }}>
            <span className="inline-block h-3 w-3 shrink-0 rounded-[3px]" style={{ backgroundColor: SLICE[s.key] ?? s.color }} />
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            <span className="font-semibold tabular-nums">{pct(s.weight)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Bars({ rows }: { rows: { label: string; value: number }[] }) {
  if (!rows.length) return <p className="text-[14px]" style={{ color: T.muted }}>Sector data appears once fund look-through data is on file.</p>;
  const max = Math.max(...rows.map((r) => r.value), 0.01);
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r, i) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-[14.5px]" style={{ color: T.ink }}>
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="font-semibold tabular-nums">{pct(r.value)}</span>
          </div>
          <div className="mt-1 h-[7px] rounded-full" style={{ backgroundColor: "rgba(10,42,80,0.10)" }}>
            <div className="h-[7px] rounded-full" style={{ width: `${(r.value / max) * 100}%`, backgroundColor: SECTOR_RAMP[Math.min(i, SECTOR_RAMP.length - 1)] }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

const TH = "px-2 py-2 text-[12px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap";
const TDc = "px-2 py-2.5 align-middle border-t";

export default function Snapshot() {
  const { pimModels, stocks, uiPrefs, setUiPref, loading: ctxLoading } = useStocks();
  const group = pimModels?.groups?.find((g) => g.id === "pim") ?? null;
  // Only the mandates that exist in the model data — nothing hard-coded.
  const mandates = useMemo(() => MANDATES.filter((m) => group?.profiles?.[m.id]), [group]);
  const stored = uiPrefs["snapshot.mandate"] as PimProfileType | undefined;
  const mandate: PimProfileType = mandates.some((m) => m.id === stored) ? (stored as PimProfileType) : mandates.some((m) => m.id === "balanced") ? "balanced" : (mandates[0]?.id ?? "balanced");
  const tab = uiPrefs["snapshot.holdingsTab"] === "lookthrough" ? "lookthrough" : "held";
  const ret = (RETS.some((r) => r.id === uiPrefs["snapshot.holdingsReturn"]) ? uiPrefs["snapshot.holdingsReturn"] : "today") as Ret;
  const retLabel = RETS.find((r) => r.id === ret)!.label;
  const retLong = RETS.find((r) => r.id === ret)!.long;

  const report = useReportData("pim", mandate);
  const { loading, error, refetch } = report;
  // Live data when it has arrived; until then the last view saved in this browser.
  const savedReport = useSaved("report", ctxLoading ? "" : mandate, report.data?.profile === mandate ? report.data : null);
  const data = savedReport.value;
  const benchLive = useBenchmarkHistory();
  const bench = useSaved("bench", "all", benchLive && Object.keys(benchLive).length ? benchLive : null).value ?? benchLive;

  // Holdings as held: one line per position, funds and ETFs a single line each.
  const held = useMemo(() => {
    const rows = (data?.rawHoldings ?? []).filter((h) => h.weight > 0.005);
    const currencyOf = (sym: string) => group?.holdings.find((h) => tickerMatch(h.symbol, sym))?.currency ?? "CAD";
    return rows.map((h) => ({ ...h, currency: currencyOf(h.symbol) })).sort((a, b) => b.weight - a.weight);
  }, [data, group]);
  const symbols = useMemo(() => held.map((h) => h.symbol), [held]);
  const hist = useHoldingHistory(symbols);

  const modelSeries: Pt[] = useMemo(() => (data?.tracker?.history ?? []).map((h) => ({ date: h.date, value: h.value })), [data]);
  const inception = modelSeries[0]?.date ?? null;
  // Intraday for the model: its own recorded entry for today once the day is recorded, else the live
  // re-pricing of the positions book (the same figure the Performance page uses). Only on a trading day.
  const liveToday = useLiveTodayReturn("pim", mandate).value;
  const todayET = dayOf(Date.now());
  const tradingToday = isUsTradingDay(todayET);
  const oneDayFor = prevDayDate(modelSeries, todayET);
  const perfRows = useMemo(() => {
    const b = (k: "sp500cad" | "tsx" | "sp500" | "nasdaq" | "nasdaqcad") => (bench?.[k] ?? []).map((p) => ({ date: p.date, value: p.value }));
    // Once the LIVE benchmarks have answered, an index with no series reads "source pending" (never a guess).
    // Judged on the live answer, not the copy saved in this browser, which may predate a newly added index.
    const row = (label: string, k: Parameters<typeof b>[0]) => {
      const series = b(k);
      return { label, series, model: false, pending: benchLive != null && series.length < 2 };
    };
    return [
      { label: `${data?.profileLabel ?? "Model"} model`, series: modelSeries, model: true, pending: false },
      row("S&P 500 (C$)", "sp500cad"),
      row("S&P 500 (US$)", "sp500"),
      row("Nasdaq (C$)", "nasdaqcad"),
      row("Nasdaq (US$)", "nasdaq"),
      row("S&P/TSX", "tsx"),
    ];
  }, [modelSeries, bench, benchLive, data]);

  // As-of dates of the fund holdings behind the look-through (provider data is often a month old).
  const fundAsOf = useMemo(() => {
    const dates = held
      .map((h) => stocks.find((s) => tickerMatch(s.ticker, h.symbol))?.fundData)
      .map((f) => (f as { holdingsAsOf?: string } | undefined)?.holdingsAsOf ?? f?.holdingsLastUpdated ?? f?.lastUpdated)
      .filter((d): d is string => Boolean(d))
      .map((d) => d.slice(0, 10))
      .sort();
    return dates.length ? { oldest: dates[0], newest: dates[dates.length - 1], n: dates.length } : null;
  }, [held, stocks]);

  // Earnings dates for the stocks held directly: the live lookup (Yahoo, plus FactSet when it answers; once a day,
  // saved), falling back to the date on each stock's record until it has answered.
  const [earnAll, toggleEarnAll] = usePersistedOpen("snapshot.earnings.all", false);
  const [liveDates, setLiveDates] = useState<LiveEarningsDate[]>([]);
  useEffect(() => {
    let alive = true;
    fetch("/api/earnings-dates", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { rows?: LiveEarningsDate[] } | null) => alive && Array.isArray(d?.rows) && setLiveDates(d.rows))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const earnings = useMemo(() => holdingsEarnings(held, stocks, dayOf(Date.now()), tickerMatch, liveDates), [held, stocks, liveDates]);
  const earnSoon = useMemo(() => withinWindow(earnings), [earnings]);
  const earnShown = earnAll ? earnings : earnSoon;

  const xrayTop = useMemo(() => (data?.xray ?? []).slice(0, 20), [data]);
  const day = useDayMoves(useMemo(() => [...symbols, ...xrayTop.map((r) => r.symbol)], [symbols, xrayTop]));
  // Look-through returns need price history for the underlying stocks: fetched only when that view asks for it.
  const xraySymbols = useMemo(() => xrayTop.map((r) => r.symbol), [xrayTop]);
  const xhist = useHoldingHistory(tab === "lookthrough" && ret !== "today" ? xraySymbols : [], "xhistory");
  const xrayRet = (sym: string) => (ret === "today" ? day.moves[sym] : periodReturn(xhist.series[sym] ?? [], ret, null));
  const since = useSincePurchase(ctxLoading ? "" : mandate);
  const sinceOf = (sym: string) => since.data?.rows.find((r) => tickerMatch(r.symbol, sym)) ?? null;
  const fxImpact = useCurrencyImpact(ctxLoading ? "" : mandate);
  const why = useWhyStore();
  const [whyFor, setWhyFor] = useState<{ symbol: string; name: string } | null>(null);
  type HeldKey = "name" | "ticker" | "weight" | "ret" | "added" | "since";
  type XrayKey = "name" | "weight" | "direct" | "via" | "ret";
  const [heldSort, setHeldSort] = useState<Sort<HeldKey>>({ key: "weight", dir: "desc" });
  const [xraySort, setXraySort] = useState<Sort<XrayKey>>({ key: "weight", dir: "desc" });
  const xray = useMemo(() => {
    const val = (r: (typeof xrayTop)[number]) => (xraySort.key === "name" ? r.name || r.symbol : xraySort.key === "direct" ? r.direct : xraySort.key === "via" ? r.lookThrough : xraySort.key === "ret" ? xrayRet(r.symbol) : r.weight);
    return [...xrayTop].sort((a, b) => compare(val(a), val(b), xraySort.dir));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- xrayRet reads only the values listed
  }, [xrayTop, xraySort, day.moves, xhist.series, ret]);
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  const holdingsTable = (ccy: "CAD" | "USD") => {
    // A mutual fund has no intraday price: its "today" is the latest NAV vs the one before, dated.
    const navMove = (sym: string) => {
      const sr = isFund(sym) ? (hist.series[sym] ?? []) : [];
      return sr.length >= 2 ? { move: (sr[sr.length - 1].value / sr[sr.length - 2].value - 1) * 100, date: sr[sr.length - 1].date } : null;
    };
    const retOf = (sym: string) => (ret === "today" ? (navMove(sym)?.move ?? day.moves[sym]) : periodReturn(hist.series[sym] ?? [], ret, null));
    const val = (h: (typeof held)[number]) => (heldSort.key === "name" ? h.name || h.symbol : heldSort.key === "ticker" ? h.symbol : heldSort.key === "ret" ? retOf(h.symbol) : heldSort.key === "since" ? sinceOf(h.symbol)?.returnPct : heldSort.key === "added" ? sinceOf(h.symbol)?.sinceAddedPct : h.weight);
    const rows = held.filter((h) => h.currency === ccy).sort((a, b) => compare(val(a), val(b), heldSort.dir));
    if (!rows.length) return null;
    const sub = rows.reduce((a, h) => a + h.weight, 0);
    return (
      <tbody key={ccy}>
        <tr>
          <td colSpan={6} className="px-2 pb-1 pt-3 text-[12px] font-bold uppercase tracking-[0.14em]" style={{ color: T.gold }}>
            {ccy === "CAD" ? "Canadian-dollar holdings" : "US-dollar holdings"} <span className="font-semibold normal-case tracking-normal" style={{ color: T.muted }}>· {pct(sub)} of the portfolio</span>
          </td>
        </tr>
        {rows.map((h) => {
          const r = retOf(h.symbol);
          const nav = ret === "today" ? navMove(h.symbol) : null;
          const sp = sinceOf(h.symbol);
          return (
            <tr key={h.symbol}>
              <td className={TDc} style={{ borderColor: T.rule }}>
                <div className="flex items-center justify-between gap-2">
                  <Link href={`/stock/${encodeURIComponent(h.symbol.toLowerCase())}`} className="min-w-0 text-[15px] font-medium [overflow-wrap:anywhere] hover:underline" style={{ color: T.ink }}>{h.name || h.symbol}</Link>
                  <button type="button" onClick={() => setWhyFor({ symbol: h.symbol, name: h.name || h.symbol })} title="Why we own it" aria-label={`Why we own ${h.name || h.symbol}`} className="shrink-0 rounded-full border px-2 py-0.5 text-[11.5px] font-semibold" style={{ borderColor: T.rule, color: T.navy }}>Why</button>
                </div>
              </td>
              <td className={`${TDc} whitespace-nowrap text-[13px] tabular-nums`} style={{ borderColor: T.rule, color: T.muted }}>{displayTicker(h.symbol)}</td>
              <td className={`${TDc} text-right text-[15px] font-semibold tabular-nums`} style={{ borderColor: T.rule, color: T.navy }}>{pct(h.weight)}</td>
              <td className={`${TDc} text-right text-[15px] tabular-nums`} style={{ borderColor: T.rule, color: tone(r) }}>
                {signed(r)}
                {nav && <div className="text-[11.5px] font-normal" style={{ color: T.muted }} title="A mutual fund is priced once a day; this is its latest NAV against the one before">NAV {fmtDay(nav.date).replace(/, \d{4}$/, "")}</div>}
              </td>
              <td className={`${TDc} text-right text-[15px] tabular-nums`} style={{ borderColor: T.rule, color: sp?.sinceAddedPct != null ? tone(sp.sinceAddedPct) : T.muted }}>
                {sp?.sinceAddedPct != null ? (
                  <>
                    {signed(sp.sinceAddedPct, 1)}
                    <div className="text-[11.5px] font-normal" style={{ color: T.muted }}>first buy {fmtDay(sp.since)}</div>
                  </>
                ) : (
                  <span className="text-[12.5px]">{!since.data ? (since.failed ? "not loaded" : "…") : sp ? "no first price" : "no purchase record"}</span>
                )}
              </td>
              <td className={`${TDc} text-right text-[15px] tabular-nums`} style={{ borderColor: T.rule, color: sp?.returnPct != null ? tone(sp.returnPct) : T.muted }}>
                {sp?.returnPct != null ? (
                  signed(sp.returnPct, 1)
                ) : (
                  <span className="text-[12.5px]" title={sp?.reason ?? "This position is not in the SIA transaction log on file"}>{!since.data ? (since.failed ? "not loaded" : "…") : sp ? sp.reason : "no purchase record"}</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    );
  };

  return (
    <main className="min-h-screen pb-16" style={{ backgroundColor: T.cream, color: T.ink }}>
      <div className="mx-auto flex max-w-[1320px] flex-col gap-4 px-1 pt-3">
        {/* Masthead */}
        <header className="flex flex-wrap items-end gap-x-6 gap-y-3 border-b pb-4" style={{ borderColor: T.rule }}>
          <div className="min-w-0">
            <h1 className="text-[34px] leading-tight" style={{ fontFamily: SERIF, color: T.navy, fontWeight: 600 }}>
              {data?.profileLabel ?? MANDATES.find((m) => m.id === mandate)?.label} Model, <span style={{ color: T.gold, fontStyle: "italic" }}>Portfolio Snapshot</span>
            </h1>
            <div className="mt-1 text-[13px] uppercase tracking-[0.18em]" style={{ color: T.muted }}>{today}</div>
            {savedReport.savedAt && (
              <div className="mt-1 text-[13px] font-semibold" style={{ color: T.gold }}>
                Saved view from {new Date(savedReport.savedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {error ? "live update failed" : "updating…"}
              </div>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2" role="group" aria-label="Mandate">
            {mandates.map((m) => (
              <Pill key={m.id} on={m.id === mandate} onClick={() => setUiPref("snapshot.mandate", m.id)}>{m.label}</Pill>
            ))}
          </div>
        </header>

        {error && (
          <div className="rounded-[10px] border px-4 py-3 text-[14.5px]" style={{ borderColor: T.neg, color: T.neg, backgroundColor: "#fff" }}>
            {error}. <button type="button" onClick={() => refetch()} className="font-semibold underline">Try again</button>
          </div>
        )}

        {data?.unpriced && data.unpriced.length > 0 && (
          <div className="rounded-[10px] border px-4 py-3 text-[14.5px]" style={{ borderColor: T.neg, color: T.neg, backgroundColor: "#fff" }}>
            Not shown, no price available: {data.unpriced.join(", ")}. The other weights are overstated until it returns. <button type="button" onClick={() => refetch()} className="font-semibold underline">Try again</button>
          </div>
        )}
        {data?.stalePriced && data.stalePriced.length > 0 && (
          <div className="text-[13px]" style={{ color: T.muted }}>
            Weighted at the last price on hand (live price did not arrive): {data.stalePriced.join(", ")}.
          </div>
        )}

        {/* Performance by period */}
        <CardBox eyebrow="Performance by period" right={<span className="text-[13px]" style={{ color: T.muted }}>recorded daily values, close to close · through {fmtDay(modelSeries[modelSeries.length - 1]?.date)}</span>}>
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse lg:min-w-0">
              <thead>
                <tr style={{ color: T.muted }}>
                  <th className={`${TH} text-left`} />
                  {PERIODS.map((p) => (
                    <th key={p.id} className={`${TH.replace("whitespace-nowrap", "whitespace-normal leading-tight align-bottom").replace("px-2", "px-1.5")} text-right`} title={p.long}>{p.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {perfRows.map((row) => (
                  <tr key={row.label}>
                    <td className={`${TDc} whitespace-nowrap ${row.model ? "text-[17px] font-semibold" : "text-[15px]"}`} style={{ borderColor: T.rule, color: row.model ? T.navy : T.ink, fontFamily: row.model ? SERIF : undefined }}>{row.label}</td>
                    {row.pending ? (
                      <td colSpan={PERIODS.length} className={`${TDc} text-right text-[14px]`} style={{ borderColor: T.rule, color: T.muted }}>source pending</td>
                    ) : (
                      PERIODS.map((p) => {
                        const v = p.id === "intraday" ? (tradingToday ? intradayReturn(row.series, row.model ? liveToday : null, todayET) : null) : periodReturn(row.series, p.id, inception);
                        return (
                          <td key={p.id} className={`${TDc.replace("px-2", "px-1.5")} whitespace-nowrap text-right tabular-nums ${row.model ? "text-[17px] font-semibold" : "text-[15px]"}`} style={{ borderColor: T.rule, color: tone(v) }}>
                            {signed(v)}
                          </td>
                        );
                      })
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[12.5px]" style={{ color: T.muted }}>
            Intraday = today so far{tradingToday ? "" : " (markets are closed today)"}. 1D = the previous trading day{oneDayFor ? `, ${fmtDay(oneDayFor)}` : ""}, close to close.{" "}
            {inception ? `Since inception = from ${fmtDay(inception)}, the model's first recorded day; the indices are measured from the same day.` : "No recorded model history yet."}
          </p>
          <Explain prefKey="explain.snapshot.performance" label="Which indices these are" className="mt-1">
            <p className="text-[13px]">S&amp;P 500 = the S&amp;P 500 index. Nasdaq = the Nasdaq Composite (not the Nasdaq-100). S&amp;P/TSX = the S&amp;P/TSX Composite. All are price indices: dividends are not included.</p>
            <p className="mt-1 text-[13px]">The US$ lines are the index&apos;s own move. The C$ lines are each day&apos;s index close multiplied by that day&apos;s US dollar to Canadian dollar rate, so they include the currency move over the same period. If that rate is not available the C$ line reads &ldquo;source pending&rdquo;.</p>
          </Explain>
        </CardBox>

        {/* Earnings dates for the stocks held directly */}
        <CardBox eyebrow="Upcoming earnings" right={<span className="text-[13px]" style={{ color: T.muted }}>stocks held directly · {earnSoon.length} in the next 6 weeks</span>}>
          {(loading || ctxLoading) && !data ? (
            <p className="animate-pulse py-2 text-[14.5px]" style={{ color: T.muted }}>Loading holdings…</p>
          ) : !earnings.length ? (
            <p className="py-1 text-[14.5px]" style={{ color: T.muted }}>No individual stocks held directly in this mandate.</p>
          ) : (
            <>
              {!earnShown.length ? (
                <p className="py-1 text-[14.5px]" style={{ color: T.muted }}>None in the next 6 weeks.</p>
              ) : (
                <div className="-mx-2 overflow-x-auto">
                  <table className="w-full min-w-[460px] border-collapse lg:min-w-0">
                    <thead>
                      <tr style={{ color: T.muted }}>
                        <th className={`${TH} text-left`}>Date</th>
                        <th className={`${TH} text-left`}>Holding</th>
                        <th className={`${TH} text-right`}>Days away</th>
                        <th className={`${TH} text-left`}>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {earnShown.map((r) => (
                        <tr key={r.symbol}>
                          <td className={`${TDc} whitespace-nowrap text-[15px] tabular-nums`} style={{ borderColor: T.rule, color: r.date ? T.ink : T.muted }}>
                            {r.date ? fmtDay(r.date) : r.lastOnFile ? `no date on file (last ${fmtDay(r.lastOnFile)})` : "no date on file"}
                          </td>
                          <td className={`${TDc} text-[15px]`} style={{ borderColor: T.rule, color: T.ink }}>
                            <span className="font-semibold">{r.name}</span> <span style={{ color: T.muted }}>{displayTicker(r.symbol)}</span>
                          </td>
                          <td className={`${TDc} text-right text-[15px] tabular-nums`} style={{ borderColor: T.rule, color: r.daysAway == null ? T.muted : T.ink }}>
                            {r.daysAway == null ? "" : r.daysAway === 0 ? "today" : r.daysAway}
                          </td>
                          <td className={`${TDc} text-[13.5px]`} style={{ borderColor: T.rule, color: T.muted }}>
                            {r.source ?? ""}
                            {r.fetchedAt ? ` · checked ${fmtDay(r.fetchedAt.slice(0, 10))}` : ""}
                            {r.differ ? <span style={{ color: T.ink }}> · sources differ: Yahoo {fmtDay(r.differ.yahoo)}, FactSet {fmtDay(r.differ.factset)}</span> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {earnings.length > earnSoon.length && (
                <button type="button" onClick={toggleEarnAll} aria-expanded={earnAll} className="mt-2 self-start text-[14px] font-semibold underline" style={{ color: T.navy }}>
                  {earnAll ? "Show the next 6 weeks only" : `Show all ${earnings.length} holdings`}
                </button>
              )}
              <Explain prefKey="explain.snapshot.earnings" label="Where these dates come from" className="mt-1">
                <p className="text-[13px]">The next earnings date for each individual stock in this mandate, looked up once a day from Yahoo (and from FactSet when it returns a date) and saved; the Source column says which and when it was checked. When the two give different dates the earlier one is shown and both are listed. Until a lookup has answered, the date on the stock&apos;s own record is used and marked &ldquo;stock record&rdquo;. Funds, ETFs and the stocks inside them are not listed. A date that has already passed is not shown as upcoming; with no upcoming date from any source the holding reads &ldquo;no date on file&rdquo;. Dates can change when a company reschedules.</p>
              </Explain>
            </>
          )}
        </CardBox>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          {/* Top holdings */}
          <CardBox
            eyebrow="Holdings"
            right={
              <>
                <label className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: T.muted }}>
                  Return
                  <select value={ret} onChange={(e) => setUiPref("snapshot.holdingsReturn", e.target.value)} aria-label="Return period for the holdings table" className="h-9 rounded-full border bg-white px-3 text-[14px] font-semibold" style={{ borderColor: T.rule, color: T.ink }}>
                    {RETS.map((r) => (
                      <option key={r.id} value={r.id}>{r.label}</option>
                    ))}
                  </select>
                </label>
                <Pill on={tab === "held"} onClick={() => setUiPref("snapshot.holdingsTab", "held")}>Portfolio holdings</Pill>
                <Pill on={tab === "lookthrough"} onClick={() => setUiPref("snapshot.holdingsTab", "lookthrough")}>Look-through</Pill>
              </>
            }
          >
            {(loading || ctxLoading) && !data ? (
              <p className="animate-pulse py-6 text-[14.5px]" style={{ color: T.muted }}>Loading live positions…</p>
            ) : tab === "held" ? (
              <>
                <div className="-mx-2 overflow-x-auto">
                  {/* Fits the card on a desktop with no sideways scroll (headings wrap, names wrap); a phone still scrolls. */}
                  <table data-nosort className="w-full min-w-[520px] border-collapse lg:min-w-0">
                    <thead>
                      <tr style={{ color: T.muted }}>
                        <SortTh k="name" label="Holding" sort={heldSort} onSort={setHeldSort} text />
                        <SortTh k="ticker" label="Ticker" sort={heldSort} onSort={setHeldSort} text />
                        <SortTh k="weight" label="% of portfolio" sort={heldSort} onSort={setHeldSort} right wrap />
                        <SortTh k="ret" label={retLabel} sort={heldSort} onSort={setHeldSort} right wrap title={`Sort by return: ${retLong}`} />
                        <SortTh k="added" label="Since added" sort={heldSort} onSort={setHeldSort} right wrap title="Sort by the security's own move since our first purchase" />
                        <SortTh k="since" label="Our return" sort={heldSort} onSort={setHeldSort} right wrap title="Sort by our return on average cost" />
                      </tr>
                    </thead>
                    {holdingsTable("CAD")}
                    {holdingsTable("USD")}
                    {data && data.totals.cash > 0.005 && (
                      <tbody>
                        <tr>
                          <td className={TDc} style={{ borderColor: T.rule }} colSpan={2}><span className="text-[15px] font-medium">Cash</span></td>
                          <td className={`${TDc} text-right text-[15px] font-semibold tabular-nums`} style={{ borderColor: T.rule, color: T.navy }}>{pct(data.totals.cash)}</td>
                          <td className={`${TDc} text-right`} style={{ borderColor: T.rule, color: T.muted }}>—</td>
                          <td className={`${TDc} text-right`} style={{ borderColor: T.rule, color: T.muted }}>—</td>
                          <td className={`${TDc} text-right`} style={{ borderColor: T.rule, color: T.muted }}>—</td>
                        </tr>
                      </tbody>
                    )}
                  </table>
                </div>
                <p className="mt-2 text-[12.5px]" style={{ color: T.muted }}>
                  One line per position as held; funds and ETFs are a single line. Weights are {data?.weightsSource === "live" ? "live (positions × latest prices)" : "the model targets (no positions on file)"}. Click a heading to sort (within each currency group). {retLabel} = {ret === "today" ? "latest price vs the prior close" : `the holding's own total return over ${retLong}, whether or not we held it that long`}, in its own currency, from Yahoo Finance{hist.at ? ` (${fmtDay(hist.at)})` : ""}. Mutual funds use their daily NAV with distributions reinvested (Globe and Mail fund data), so their &ldquo;today&rdquo; is the latest NAV, dated. Since added = the security&apos;s own move from the price we paid on our first purchase (current holding period) to now. Our return = latest price vs our average cost, counting every add and trim. Both are in C$, from the {since.data?.bookLabel ? `${since.data.bookLabel} ` : ""}SIA transaction log{since.data?.through ? ` (trades through ${fmtDay(since.data.through)})` : ""}{since.data && since.data.ownLog === false ? "; this mandate has no log of its own on file" : ""}. Stocks and ETFs are price only (dividends not counted); mutual funds include reinvested distributions; a US-dollar holding includes the currency move.
                </p>
              </>
            ) : (
              <>
                <p className="mb-2 text-[13px] font-semibold" style={{ color: T.ink }}>
                  {fundAsOf ? `Fund holdings last fetched ${fundAsOf.oldest === fundAsOf.newest ? fmtDay(fundAsOf.oldest) : `${fmtDay(fundAsOf.oldest)} to ${fmtDay(fundAsOf.newest)}`}.` : "Fund holdings: no date on file."}{" "}
                  <span className="font-normal" style={{ color: T.muted }}>The fund companies&apos; own as-of date is not stored yet (source pending); their lists are typically a quarter-end.</span>
                </p>
                <div className="-mx-2 overflow-x-auto">
                  <table data-nosort className="w-full min-w-[520px] border-collapse lg:min-w-0">
                    <thead>
                      <tr style={{ color: T.muted }}>
                        <th className={`${TH} text-left`}>#</th>
                        <SortTh k="name" label="Underlying stock" sort={xraySort} onSort={setXraySort} text />
                        <SortTh k="weight" label="% of portfolio" sort={xraySort} onSort={setXraySort} right />
                        <SortTh k="direct" label="Direct" sort={xraySort} onSort={setXraySort} right title="Sort by the weight we hold directly" />
                        <SortTh k="via" label="Via funds" sort={xraySort} onSort={setXraySort} right title="Sort by the weight held through funds and ETFs" />
                        <SortTh k="ret" label={retLabel} sort={xraySort} onSort={setXraySort} right title={`Sort by the stock's own return: ${retLong}`} />
                      </tr>
                    </thead>
                    <tbody>
                      {xray.map((r, i) => {
                        const own = r.direct > 0.0005;
                        return (
                          <tr key={r.symbol} style={own ? { backgroundColor: "rgba(184,137,63,0.12)" } : undefined}>
                            <td className={`${TDc} text-[13px] tabular-nums`} style={{ borderColor: T.rule, color: T.muted }}>{i + 1}</td>
                            <td className={TDc} style={{ borderColor: T.rule }}>
                              {/* The pill never breaks across lines: it wraps as ONE piece under a long name. */}
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="text-[15px] font-medium">{r.name || r.symbol}</span>
                                <span className="text-[13px] tabular-nums" style={{ color: T.muted }}>{displayTicker(r.symbol)}</span>
                                {own && <span className="inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold leading-tight" style={{ backgroundColor: T.gold, color: "#fff" }}>Owned directly</span>}
                              </div>
                            </td>
                            <td className={`${TDc} text-right text-[15px] font-semibold tabular-nums`} style={{ borderColor: T.rule, color: T.navy }}>{pct(r.weight, 2)}</td>
                            <td className={`${TDc} text-right text-[14px] tabular-nums`} style={{ borderColor: T.rule, color: own ? T.ink : T.muted }}>{pct(r.direct, 2)}</td>
                            <td className={`${TDc} text-right text-[14px] tabular-nums`} style={{ borderColor: T.rule, color: T.muted }}>{pct(r.lookThrough, 2)}</td>
                            <td className={`${TDc} text-right text-[15px] tabular-nums`} style={{ borderColor: T.rule, color: tone(xrayRet(r.symbol)) }}>{signed(xrayRet(r.symbol))}</td>
                          </tr>
                        );
                      })}
                      {!xray.length && (
                        <tr><td colSpan={6} className="py-6 text-[14.5px]" style={{ color: T.muted }}>No look-through data yet. It fills in once fund holdings are on file.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[12.5px]" style={{ color: T.muted }}>
                  The 20 largest underlying stocks across the whole mandate, with funds and ETFs broken into their holdings. Highlighted = we also own it directly. Click a heading to sort; {retLabel} = each stock&apos;s own market return ({ret === "today" ? "latest price vs the prior close" : retLong}), in its own currency; blank where no price history was found.{" "}
                  {fundAsOf ? <span style={{ color: T.ink }}>Fund holdings data last fetched {fundAsOf.oldest === fundAsOf.newest ? fmtDay(fundAsOf.oldest) : `between ${fmtDay(fundAsOf.oldest)} and ${fmtDay(fundAsOf.newest)}`} ({fundAsOf.n} funds); the providers&apos; own lists are often a month old.</span> : "No date is on file for the fund holdings data."}
                </p>
              </>
            )}
          </CardBox>

          <div className="flex min-w-0 flex-col gap-4">
            <CardBox eyebrow="Asset allocation" right={data ? <span className="text-[13px]" style={{ color: T.muted }}>{data.weightsSource === "live" ? "live" : "model targets"}</span> : null}>
              {data ? (
                <>
                  <Donut slices={data.allocation} />
                  <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2 border-t pt-3" style={{ borderColor: T.rule }}>
                    {[["CAD", data.totals.cad], ["USD", data.totals.usd]].map(([k, v]) => (
                      <div key={k as string}>
                        <div className="text-[12px] font-semibold uppercase tracking-[0.14em]" style={{ color: T.muted }}>{k}</div>
                        <div className="text-[22px] font-semibold tabular-nums" style={{ color: T.navy, fontFamily: SERIF }}>{pct(v as number)}</div>
                      </div>
                    ))}
                    <div className="min-w-[190px] flex-1">
                      <div className="text-[12px] font-semibold uppercase tracking-[0.14em]" style={{ color: T.muted }}>Currency impact, YTD <span className="normal-case tracking-normal">· estimate</span></div>
                      <div className="text-[22px] font-semibold tabular-nums" style={{ color: tone(fxImpact.data?.contributionPct), fontFamily: SERIF }}>{fxImpact.data ? signed(fxImpact.data.contributionPct) : fxImpact.failed ? "not loaded" : "…"}</div>
                      {fxImpact.data && (
                        <div className="text-[12.5px]" style={{ color: T.muted }}>
                          USD/CAD {signed(fxImpact.data.fxPct)} × {pct(fxImpact.data.unhedgedWeight * 100)} unhedged US-dollar exposure{fxImpact.data.fxEnd ? ` · to ${fmtDay(fxImpact.data.fxEnd.date)}` : ""}.{" "}
                          <Link href="/aa-performance" className="font-semibold underline" style={{ color: T.navy }}>Detail</Link>
                          {fxImpact.data.unclassifiedWeight > 0.005 && <div style={{ color: T.neg }}>{pct(fxImpact.data.unclassifiedWeight * 100)} of the portfolio has no currency mix on file and is not counted.</div>}
                          {(() => {
                            const rows = fxImpact.data.rows ?? [];
                            const by = (cls: string) => rows.filter((r) => r.cls === cls).sort((a, b) => b.weight - a.weight);
                            const usd = by("usd-unhedged");
                            const hedged = by("hedged");
                            if (!rows.length) return null;
                            return (
                              <Explain prefKey="explain.snapshot.currency" label="What counts as US-dollar exposure" className="mt-1">
                                <p>Impact = unhedged US-dollar share of the portfolio × the USD/CAD move this year. Today&apos;s model weights are applied to the whole year, so it is an estimate.</p>
                                <p className="mt-1.5 font-semibold">Counted as unhedged US-dollar exposure ({pct(usd.reduce((a, r) => a + r.weight, 0) * 100)}):</p>
                                <ul className="mt-0.5">
                                  {usd.map((r) => (
                                    <li key={r.symbol}>{r.name || r.symbol} · {pct(r.weight * 100)} · {r.reason}</li>
                                  ))}
                                </ul>
                                {hedged.length > 0 && (
                                  <>
                                    <p className="mt-1.5 font-semibold">Hedged to Canadian dollars, counted as zero ({pct(hedged.reduce((a, r) => a + r.weight, 0) * 100)}):</p>
                                    <ul className="mt-0.5">
                                      {hedged.map((r) => (
                                        <li key={r.symbol}>{r.name || r.symbol} · {pct(r.weight * 100)} · {r.reason}</li>
                                      ))}
                                    </ul>
                                  </>
                                )}
                                <p className="mt-1.5">The CAD / USD split beside this is by the currency a holding is listed in; a Canadian-listed fund that holds unhedged US or global assets counts as US-dollar exposure here, which is why the two differ.</p>
                              </Explain>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <p className="animate-pulse py-6 text-[14.5px]" style={{ color: T.muted }}>Loading…</p>
              )}
            </CardBox>
            <CardBox eyebrow="Sector exposure" tone="sky" right={<span className="text-[13px]" style={{ color: T.muted }}>equity, look-through</span>}>
              {data ? <Bars rows={data.sectors.slice(0, 9).map((s) => ({ label: s.sector, value: s.weight }))} /> : <p className="animate-pulse py-6 text-[14.5px]" style={{ color: T.muted }}>Loading…</p>}
            </CardBox>
          </div>
        </div>

        <p className="text-[12.5px]" style={{ color: T.muted }}>
          Internal use only. Positions and prices loaded {data ? new Date(data.generatedAt).toLocaleString("en-US", { timeZone: ET, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—"} ET.{" "}
          <Link href="/holdings" className="font-semibold underline" style={{ color: T.navy }}>Full holdings table</Link> · <Link href="/aa-performance" className="font-semibold underline" style={{ color: T.navy }}>Performance detail</Link> · <Link href={`/client-report?group=pim&profile=${mandate}&layout=landscape`} className="font-semibold underline" style={{ color: T.navy }}>Client report</Link>
        </p>
      </div>
      {whyFor && <WhyPopup symbol={whyFor.symbol} name={whyFor.name} why={why} onClose={() => setWhyFor(null)} />}
    </main>
  );
}
