"use client";

/**
 * Signal grid cells and the detail panel (Nov 26 2026; figures, dates and the
 * daily refresh added Nov 27; Nov 30: the Fundamentals cell opens as its
 * Valuation and Quality & Growth parts, replacing the old switch).
 * Shared by Holdings and Ideas. READ-ONLY: built from what is already loaded
 * in the page context (stocks + analyst snapshots) and the saved FactSet
 * figures; stores nothing.
 */

import Link from "next/link";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Stock } from "@/app/lib/types";
import { getSnapshotForTicker, type AnalystSnapshots } from "@/app/lib/analyst-snapshots";
import { easternDay, type NameFundamentals, type SignalFundamentals } from "@/app/lib/signal-fundamentals-shared";
import { computeSignals, signalColumn, signalColumns, type Signal, type SignalColumn, type SignalInput, type SignalKey, type SignalSet, type SignalState } from "@/app/lib/signals";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";
import { buildMarketEdgeList, buildSiaSymbolList, siaSymbol } from "@/app/lib/watchlist-export";
import { fmtAsOf, todayET } from "@/app/components/redesign/ui";

/** How often, and how many times, the page asks again while today's figures are being rebuilt. */
const POLL_MS = 5000;
const POLL_TRIES = 50;
/** Most names sent in one "pull the missing names" request (the route has the same cap). */
const MAX_FILL = 80;

export type SignalData = {
  data: SignalFundamentals | null;
  /** A rebuild for today is running; the figures shown are the last saved ones. */
  refreshing: boolean;
  /** Start a rebuild now (the "Refresh data" button). */
  refresh: () => void;
};

/**
 * The FactSet fundamentals behind the grid. The route rebuilds them once a
 * day on the first open; while that runs it answers `refreshing: true` and
 * this hook asks again every few seconds until today's figures are saved,
 * then stops. Every other open that day is one read of the saved copy.
 *
 * `wanted` = the stocks the page shows. A name with no figures in today's
 * copy (one just added to the watchlist) is pulled on its own, once, with no
 * click; "Refresh data" does the same and never re-pulls a name already
 * pulled today.
 */
export function useSignalData(wanted: string[] = []): SignalData {
  const [data, setData] = useState<SignalFundamentals | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const start = useRef<(query: string) => void>(() => {});
  const asked = useRef("");

  useEffect(() => {
    let alive = true;
    let run = 0; // a newer run (a manual refresh) retires the one before it
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async (query: string) => {
      const mine = ++run;
      for (let tries = 0; tries <= POLL_TRIES; tries++) {
        let d: SignalFundamentals | null = null;
        try {
          const r = await fetch(`/api/signal-fundamentals${tries === 0 ? query : ""}`, { cache: "no-store" });
          d = r.ok ? ((await r.json()) as SignalFundamentals) : null;
        } catch {
          d = null;
        }
        if (!alive || mine !== run) return;
        if (d && d.names) setData(d);
        const again = Boolean(d?.refreshing) && tries < POLL_TRIES;
        setRefreshing(again);
        if (!again) return;
        await new Promise<void>((resolve) => {
          timer = setTimeout(resolve, POLL_MS);
        });
        if (!alive || mine !== run) return;
      }
    };
    start.current = (query) => void loop(query);
    void loop("");
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Names on the page with nothing in today's copy and not yet tried today.
  const wantedKey = wanted.map((t) => t.toUpperCase()).sort().join(",");
  const missing = useMemo(() => {
    if (!data?.at || easternDay(data.at) !== todayET()) return [] as string[]; // not today's copy: the daily rebuild covers it
    const today = todayET();
    return (wantedKey ? wantedKey.split(",") : []).filter((t) => !fundFor(data, t) && data.tried?.[t] !== today).slice(0, MAX_FILL);
  }, [data, wantedKey]);
  const missingKey = missing.join(",");
  const fillQuery = missingKey ? `?refresh=1&tickers=${encodeURIComponent(missingKey)}` : "?refresh=1";

  // A new name: pull its figures once, with no click.
  useEffect(() => {
    if (!missingKey || refreshing || asked.current === missingKey) return;
    asked.current = missingKey;
    setRefreshing(true);
    start.current(`?refresh=1&tickers=${encodeURIComponent(missingKey)}`);
  }, [missingKey, refreshing]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    start.current(fillQuery);
  }, [fillQuery]);

  return { data, refreshing, refresh };
}

const fundFor = (f: SignalFundamentals | null | undefined, ticker: string): NameFundamentals | undefined => {
  const t = ticker.toUpperCase();
  return f?.names?.[t] ?? f?.names?.[t.replace(/\.TO$/, "-T")] ?? f?.names?.[t.replace(/-T$/, ".TO")];
};

export function signalInputFor(stock: Stock | undefined, snaps: AnalystSnapshots | undefined, fundamentals?: SignalFundamentals | null, today?: string): SignalInput {
  if (!stock) return {};
  const ff = fundFor(fundamentals, stock.ticker);
  const snap = getSnapshotForTicker(snaps, stock.ticker);
  const h = stock.healthData;
  const t = stock.technicals;
  return {
    today: today ?? null,
    price: stock.price ?? h?.currentPrice ?? t?.currentPrice ?? null,
    // FactSet first; the figures stored on the stock are the fallback.
    peg: ff?.peg ?? h?.pegRatio,
    fcfMargin: ff?.fcfMargin ?? h?.fcfMargin,
    roic: ff?.roic ?? h?.roic,
    revenueGrowth: ff?.revenueGrowth ?? h?.revenueGrowth,
    epsGrowth: ff?.epsGrowth ?? null,
    operMargin: ff?.operMargin ?? null,
    trailingPE: ff?.pe ?? null,
    forwardPE: ff?.forwardPe ?? null,
    forwardPeNote: ff?.forwardPeNote ?? null,
    evEbitda: ff?.evEbitda ?? null,
    pFcf: ff?.pFcf ?? null,
    // The company's own 5-year monthly histories, computed by the dashboard from FactSet.
    history: ff?.history?.reads ?? null,
    historyAsOf: ff?.history?.at ?? null,
    estCurrencyUnconfirmed: ff?.estBasis === "unconfirmed",
    fundCurrencyUnconfirmed: ff?.fundBasis === "unconfirmed",
    currencyNote: ff?.currencyNote ?? null,
    peVsMarketPct: ff?.peVsMarketPct,
    marketLabel: ff?.marketLabel ?? null,
    marketPe: ff?.marketPe ?? null,
    marketNames: ff?.marketNames ?? null,
    sectorPe: ff?.sectorPe ?? null,
    peVsSectorPct: ff?.peVsSectorPct,
    sector: ff?.sector ?? null,
    sectorNames: ff?.sectorNames ?? null,
    interestCoverage: ff?.interestCoverage,
    netDebtEbitda: ff?.netDebtEbitda,
    noDebt: ff?.noDebt,
    fundamentalsAsOf: ff ? (fundamentals?.at ?? null) : null,
    // The street target is read against FactSet's own price for the listing when it is on file (same source, same day).
    factsetPrice: ff?.factsetPrice ?? null,
    priceCurrency: ff?.factsetPrice != null ? (ff?.currency?.price ?? null) : (stock.currency ?? null),
    targetCurrency: ff?.currency?.estimates ?? null,
    usdCad: fundamentals?.usdCad ?? null,
    avgTarget: snap?.factset?.averageTarget,
    analystCount: snap?.factset?.analystCount,
    revUp: snap?.factset?.revUp,
    revDown: snap?.factset?.revDown,
    streetAsOf: snap?.factset?.asOf ?? null,
    rbc: snap?.rbc ? { rating: snap.rbc.rating, target: snap.rbc.target, asOf: snap.rbc.asOf } : null,
    jpm: snap?.jpm ? { rating: snap.jpm.rating, target: snap.jpm.target, asOf: snap.jpm.asOf } : null,
    sma50: t?.sma50 ?? h?.fiftyDayAvg,
    sma200: t?.sma200 ?? h?.twoHundredDayAvg,
    rsi14: t?.rsi14,
    week52High: t?.week52High,
    technicalsPrice: t?.currentPrice ?? null,
    // No refresh date is stored with the price and technical readings.
    technicalsAsOf: null,
    marketEdgeOpinion: stock.marketEdge?.opinion ?? null,
    marketEdgeSince: stock.marketEdge?.opinionDate ?? null,
    sia: stock.sia,
    siaAsOf: stock.siaLastReadAt ?? null,
  };
}

/** Funds and ETFs are not read by company signals. */
export const signalsApply = (stock: Stock | undefined) => !stock?.instrumentType || stock.instrumentType === "stock";

export function signalsFor(stock: Stock | undefined, snaps: AnalystSnapshots | undefined, fundamentals?: SignalFundamentals | null): SignalSet | null {
  return stock && signalsApply(stock) ? computeSignals(signalInputFor(stock, snaps, fundamentals, todayET()), SIGNAL_CONFIG) : null;
}

const CELL: Record<SignalState, { text: string; cls: string }> = {
  positive: { text: "Positive", cls: "bg-pos-soft text-pos border-pos/30" },
  neutral: { text: "Neutral", cls: "bg-surface-2 text-ink-2 border-line" },
  negative: { text: "Negative", cls: "bg-neg-soft text-neg border-neg/30" },
  pending: { text: "No data", cls: "bg-surface text-ink-3 border-line-soft border-dashed" },
};

/** The oldest out-of-date input of a signal, as "Nov 12"; "" when everything is in date. */
function staleLabel(s: Signal): string {
  const old = (s.sources ?? []).filter((x) => x.stale && x.asOf).map((x) => x.asOf as string).sort()[0];
  return old ? fmtAsOf(old) : "";
}

export function SignalCell({ k, s, onOpen, open }: { k: SignalKey; s: Signal; onOpen: () => void; open: boolean }) {
  const c = CELL[s.state];
  // The revision trend's arrow, shown on the Analysts cell.
  const revRow = k === "analysts" ? s.rows.find((r) => r.label.startsWith("Estimate revisions")) : undefined;
  const arrow = revRow && revRow.read !== "pending" ? (revRow.read === "positive" ? "▲" : revRow.read === "negative" ? "▼" : "→") : "";
  const old = staleLabel(s);
  return (
    <button type="button" onClick={onOpen} aria-expanded={open} title={`${s.summary}${old ? ` · an input dates from ${old}` : ""} · click for the numbers`} className={`inline-flex min-h-[44px] w-full min-w-0 max-w-[190px] flex-col items-center justify-center gap-0.5 break-words rounded-control border px-1.5 py-1 text-center leading-tight ${c.cls} ${open ? "ring-2 ring-accent/40" : ""}`}>
      <span className="inline-flex items-center gap-1 text-[12.5px] font-semibold">
        {c.text}
        {k === "analysts" && arrow && <span aria-hidden>{arrow}</span>}
      </span>
      {(s.figure || s.target) && (
        <span className={`text-[11px] font-normal tabular-nums ${old ? "opacity-55" : ""}`}>
          {s.target && <span className="font-bold text-ink">{s.target}</span>}
          {s.target && s.figure ? " " : ""}
          {s.figure}
          {old ? ` · ${old}` : ""}
        </span>
      )}
    </button>
  );
}

/** The cells for one row; `openKey` is the cell whose numbers are showing. */
export function SignalCells({ set, columns, openKey, onOpen }: { set: SignalSet | null; columns: SignalColumn[]; openKey: SignalKey | null; onOpen: (k: SignalKey) => void }) {
  return (
    <>
      {columns.map((c) => (
        <td key={c.key} className="border-b border-line-soft px-1 py-2 text-center align-middle">
          {set ? <SignalCell k={c.key} s={set[c.key]} open={openKey === c.key} onOpen={() => onOpen(c.key)} /> : <span className="text-[12.5px] text-ink-3">n/a</span>}
        </td>
      ))}
      <td className="border-b border-line-soft px-1 py-2 text-center align-middle text-[13.5px] font-semibold tabular-nums text-ink">{set ? `${set.positives} of ${set.withData}` : "—"}</td>
    </>
  );
}

export type GridSort = { key: string; dir: "asc" | "desc" };
const RANK: Record<SignalState, number> = { positive: 3, neutral: 2, negative: 1, pending: 0 };
/** Sort value for a signal column: positive first, then neutral, negative, no data; a row with no signals last. */
export const signalRank = (set: SignalSet | null, k: SignalKey) => (set ? RANK[set[k].state] : -1);
/** Click a heading: first click sorts best / largest first, a second click reverses it. */
export const nextSort = (cur: GridSort, key: string, firstDir: "asc" | "desc" = "desc"): GridSort => (cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: firstDir });

const TH_BASE = "border-b border-line px-1.5 py-2 text-[11.5px] font-semibold uppercase tracking-wide";
/** Column widths (px) for a grid's fixed layout, so a table always fits its card: no sideways scroll. */
export const SIGNAL_COL_W = 124;
export const POSITIVE_COL_W = 80;
export function SortTh({ k, label, sort, onSort, align = "left", title, firstDir = "desc", compact = false }: { k: string; label: string; sort: GridSort; onSort: (s: GridSort) => void; align?: "left" | "right" | "center"; title?: string; firstDir?: "asc" | "desc"; /** A narrow column: the arrow shows only on the column the table is sorted by. */ compact?: boolean }) {
  const on = sort.key === k;
  return (
    <th className={`${TH_BASE} ${compact ? "!px-0.5" : ""} ${align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left"}`} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} title={title}>
      <button type="button" onClick={() => onSort(nextSort(sort, k, firstDir))} className={`inline-flex max-w-full items-center gap-1 uppercase tracking-wide ${align === "center" ? "text-center" : align === "right" ? "text-right" : "text-left"} ${on ? "text-ink" : "text-ink-3 hover:text-ink-2"}`}>
        {label}
        {(on || !compact) && <span aria-hidden className="text-[10px]">{on ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>}
      </button>
    </th>
  );
}

export function SignalHead({ columns, sort, onSort }: { columns: SignalColumn[]; sort: GridSort; onSort: (s: GridSort) => void }) {
  return (
    <>
      {columns.map((c) => (
        <SortTh key={c.key} k={c.key} label={c.short} sort={sort} onSort={onSort} align="center" title={`${c.label}. Click to sort.`} compact />
      ))}
      <SortTh k="positives" label="Positive" sort={sort} onSort={onSort} align="center" title="How many of the signals with data read positive. A count, not a score. Click to sort." compact />
    </>
  );
}

const BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";

export type CopyName = { ticker: string; currency?: string };

/**
 * "Copy SIA symbols" / "Copy MarketEdge symbols" for the names on a page: the
 * same lists, the same Canadian inter-listing check and the same reply-shell
 * email request as the old Holdings table's export menu.
 */
export function CopySymbols({ names }: { names: CopyName[] }) {
  const [sia, setSia] = useState(false);
  const [me, setMe] = useState<{ state: "idle" | "loading" | "done"; count: number }>({ state: "idle", count: 0 });
  const request = (provider: "sia" | "marketedge", symbols: string[]) => {
    fetch("/api/provider-request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider, symbols }) }).catch(() => {});
  };
  const copySia = async () => {
    try {
      await navigator.clipboard.writeText(buildSiaSymbolList(names));
      setSia(true);
      setTimeout(() => setSia(false), 2000);
    } catch {
      /* clipboard blocked */
    }
    request("sia", Array.from(new Set(names.map((s) => siaSymbol(s.ticker, s.currency)).filter(Boolean))));
  };
  const copyMarketEdge = async () => {
    setMe({ state: "loading", count: 0 });
    let list = "";
    try {
      const res = await fetch("/api/marketedge-symbols", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tickers: names.map((s) => s.ticker) }) });
      const d = res.ok ? await res.json() : null;
      list = Array.isArray(d?.symbols) ? (d.symbols as string[]).join("\n") : buildMarketEdgeList(names);
    } catch {
      list = buildMarketEdgeList(names);
    }
    const symbols = list ? list.split("\n").filter(Boolean) : [];
    try {
      await navigator.clipboard.writeText(list);
    } catch {
      /* clipboard blocked */
    }
    setMe({ state: "done", count: symbols.length });
    setTimeout(() => setMe({ state: "idle", count: 0 }), 2500);
    request("marketedge", symbols);
  };
  return (
    <>
      <button type="button" className={BTN} disabled={!names.length} onClick={copySia} title="Copies these names in SIA format, to paste into a SIA matrix.">
        {sia ? "Copied" : "Copy SIA symbols"}
      </button>
      <button type="button" className={BTN} disabled={!names.length || me.state === "loading"} onClick={copyMarketEdge} title="Copies the US symbols for MarketEdge, one per line. Canadian names are included only when they also trade in the US.">
        {me.state === "loading" ? "Checking…" : me.state === "done" ? `Copied (${me.count})` : "Copy MarketEdge symbols"}
      </button>
    </>
  );
}

/**
 * The controls above a grid: the date of the FactSet figures, "Refresh data"
 * (it refreshes the DATA, never a score; a name already pulled today is not
 * pulled again) and the symbol lists for SIA and MarketEdge.
 */
export function SignalToolbar({ signal, copyNames }: { signal: SignalData; copyNames?: CopyName[] }) {
  const at = signal.data?.at ?? null;
  const hist = signal.data?.historyCoverage;
  const today = todayET();
  const builtToday = at ? easternDay(at) === today : false;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-soft px-5 py-2.5 text-[13px]">
      <span className={builtToday ? "text-ink-2" : "text-ink-3"}>
        <span title="When the dashboard last pulled these figures from FactSet. They are saved, so later opens the same day do not call FactSet again.">Last pulled from FactSet:</span>{" "}
        <span className="font-semibold tabular-nums text-ink">{at ? fmtAsOf(at) : "never"}</span>
        {signal.refreshing ? " · pulling figures…" : at && !builtToday ? " · not from today" : ""}
        {hist && hist.of > 0 && hist.done < hist.of ? ` · 5-year histories on file for ${hist.done} of ${hist.of}` : ""}
      </span>
      <button type="button" className={BTN} disabled={signal.refreshing} onClick={signal.refresh} title="Pulls FactSet figures for any name not yet pulled today. Names already pulled today are left as they are; nothing is scored.">
        {signal.refreshing ? "Refreshing…" : "Refresh data"}
      </button>
      {copyNames && (
        <span className="ml-auto inline-flex flex-wrap items-center gap-2">
          <CopySymbols names={copyNames} />
        </span>
      )}
    </div>
  );
}

const READ_CLS: Record<SignalState, string> = { positive: "text-pos", neutral: "text-ink-2", negative: "text-neg", pending: "text-ink-3" };

/** One signal's checks: the figure, where it comes from, its date and its read. */
function DetailTable({ k, s, ticker }: { k: SignalKey; s: Signal; ticker?: string }) {
  const notes = s.rows.filter((r) => r.note);
  return (
    <>
      <table className="mt-2 w-full max-w-[980px] text-[13.5px]">
        <thead>
          <tr className="text-[11.5px] uppercase tracking-wide text-ink-3">
            <th className="py-1 pr-4 text-left font-semibold">Check</th>
            <th className="py-1 pr-4 text-right font-semibold">Figure</th>
            <th className="py-1 pr-4 text-right font-semibold">Source</th>
            <th className="py-1 pr-4 text-right font-semibold">As of</th>
            <th className="py-1 text-right font-semibold">Read</th>
          </tr>
        </thead>
        <tbody>
          {s.rows.map((r) => (
            <tr key={r.label} className={r.stale ? "opacity-55" : undefined}>
              <td className="py-1 pr-4 text-ink-2">{r.label}</td>
              <td className={`py-1 pr-4 text-right tabular-nums ${k === "analysts" && r.label.startsWith("Street target") ? "font-bold text-ink" : "text-ink"}`}>{r.value}</td>
              <td className="py-1 pr-4 text-right text-[12.5px] text-ink-3">
                {/* A history built from SEC filings opens its working: every month, every figure, every filing. */}
                {ticker && r.source?.includes("SEC filings") ? (
                  <Link href={`/methodology/valuation-history?ticker=${encodeURIComponent(ticker)}`} className="!text-accent underline decoration-dotted underline-offset-2 hover:decoration-solid" title="Open the month-by-month history and the filings behind it">{r.source}</Link>
                ) : (r.source ?? "")}
              </td>
              <td className="py-1 pr-4 text-right text-[12.5px] tabular-nums text-ink-3">{r.read === "pending" ? "" : r.asOf ? fmtAsOf(r.asOf) : ""}</td>
              <td className={`py-1 text-right font-medium ${READ_CLS[r.read]}`}>{r.read === "pending" ? "—" : CELL[r.read].text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {notes.map((r) => (
        <p key={r.label} className="mt-1 text-[12.5px] text-ink-2">{r.note}</p>
      ))}
    </>
  );
}

function DetailSources({ s }: { s: Signal }) {
  if (!s.sources?.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[12.5px]">
      {s.sources.map((x) => (
        <span key={x.label} className={x.stale ? "text-ink-3" : "text-ink-2"}>
          {x.label}: <span className={`tabular-nums ${x.stale ? "font-semibold" : ""}`}>{x.asOf ? fmtAsOf(x.asOf) : "no date on file"}</span>
          {x.stale ? " (out of date)" : ""}
        </span>
      ))}
    </div>
  );
}

/**
 * The numbers behind one signal, each with the date of its input (greyed when
 * past its freshness limit). Fundamentals opens as its two parts, Valuation
 * and Quality & Growth, each with its own read, under the one combined read
 * the cell shows (pass `set` for that).
 */
export function SignalDetail({ k, s, set, ticker }: { k: SignalKey; s: Signal; set?: SignalSet | null; ticker?: string }) {
  const col = signalColumn(k);
  const parts: SignalKey[] = k === "fundamentals" && set ? ["valuation", "quality"] : [];
  return (
    <div className="rounded-control border border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-[14px] font-semibold text-ink">{col.short}</span>
        <span className={`text-[13.5px] font-semibold ${READ_CLS[s.state]}`}>{CELL[s.state].text}</span>
        <span className="text-[13px] text-ink-3">{parts.length ? `${s.summary} · both parts together` : s.summary}</span>
      </div>
      <DetailSources s={s} />
      {parts.length ? (
        <div className="mt-2 grid gap-x-8 gap-y-3 xl:grid-cols-2">
          {parts.map((p) => {
            const part = set![p];
            return (
              <div key={p} className="min-w-0 border-t border-line-soft pt-2">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <span className="text-[13.5px] font-semibold text-ink">{signalColumn(p).short}</span>
                  <span className={`text-[13px] font-semibold ${READ_CLS[part.state]}`}>{CELL[part.state].text}</span>
                  <span className="text-[12.5px] text-ink-3">{part.summary}</span>
                </div>
                <DetailTable k={p} s={part} ticker={ticker} />
              </div>
            );
          })}
        </div>
      ) : (
        <DetailTable k={k} s={s} ticker={ticker} />
      )}
    </div>
  );
}

/** Columns for a page: Fundamentals, Analysts, Technicals (which includes relative strength). */
export const GRID_COLUMNS: SignalColumn[] = signalColumns(false);
