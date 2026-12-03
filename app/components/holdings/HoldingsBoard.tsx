"use client";

/**
 * Holdings (rebuilt, Nov 26 2026 team session): every current position on one
 * page — the signal grid and "why we own it" with its history, including
 * positions since sold. The street, RBC and J.P. Morgan targets sit behind
 * the Analysts cell (Nov 27): the street target shows in bold in the cell.
 *
 * READ-ONLY except the "why we own it" points (POST /api/why-we-own, one
 * holding at a time). No aggregate score is shown anywhere on this page.
 */

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useStocks } from "@/app/lib/StockContext";
import { tickerMatch } from "@/app/lib/rebalance";
import { useLiveModelWeights } from "@/app/lib/useLiveModelWeights";
import { canonicalTicker, displayTicker } from "@/app/lib/ticker";
import { holdingWeight } from "@/app/lib/holdings-weight";
import type { SignalKey } from "@/app/lib/signals";
import { whyKey } from "@/app/lib/why-we-own";
import { Explain } from "@/app/components/Explain";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { Card, Empty, Page } from "@/app/components/redesign/ui";
import type { SignalKey as SK } from "@/app/lib/signals";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";
import { SignalCells, SignalDetail, SignalHead, SignalToolbar, SortTh, GRID_COLUMNS, POSITIVE_COL_W, SIGNAL_COL_W, signalRank, signalsApply, signalsFor, useSignalData, type GridSort } from "@/app/components/signals/SignalGrid";
import { WhyPanel, useWhyStore } from "@/app/components/holdings/WhyWeOwn";

const TH = "border-b border-line px-2 py-2 text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-3";
const TD = "border-b border-line-soft px-2 py-2 align-middle text-[13.5px] break-words";


export default function HoldingsBoard() {
  const { stocks, pimModels, analystSnapshots, loading } = useStocks() as ReturnType<typeof useStocks> & { loading?: boolean };
  const why = useWhyStore();
  // The individual stocks in the book: a name with no FactSet figures today is pulled on its own.
  const wanted = useMemo(() => stocks.filter((s) => signalsApply(s)).map((s) => s.ticker), [stocks]);
  const signal = useSignalData(wanted);
  const fundamentals = signal.data;
  const columns = GRID_COLUMNS;
  const [open, setOpen] = useState<{ symbol: string; signal: SignalKey | null } | null>(null);
  const [sort, setSort] = useState<GridSort>({ key: "weight", dir: "desc" });
  const [closedOpen, toggleClosed] = usePersistedOpen("holdings.closed", false);

  const group = pimModels.groups.find((g) => g.id === "pim") ?? pimModels.groups[0];
  // Live weights in the All-Equity positions book (the figure Positioning shows). Read-only.
  const { weights: liveWeights } = useLiveModelWeights(group?.id ?? "pim", "allEquity");
  const rows = useMemo(() => {
    const list = (group?.holdings ?? []).map((h) => {
      const stock = stocks.find((s) => tickerMatch(s.ticker, h.symbol));
      const isStock = !stock?.instrumentType || stock.instrumentType === "stock";
      const w = holdingWeight(liveWeights?.get(canonicalTicker(h.symbol)), h.weightInClass * 100);
      return { h, stock, w, isStock: Boolean(stock) && isStock, set: signalsFor(stock, analystSnapshots, fundamentals) };
    });
    const isSignal = columns.some((c) => c.key === sort.key);
    const val = (r: (typeof list)[number]): number | string =>
      sort.key === "name" ? (r.h.name || r.h.symbol).toLowerCase() : sort.key === "positives" ? (r.set?.positives ?? -1) : isSignal ? signalRank(r.set, sort.key as SK) : r.w.pct;
    const by = (a: (typeof list)[number], b: (typeof list)[number]) => {
      const x = val(a), y = val(b);
      const cmp = typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : (x as number) - (y as number);
      return (sort.dir === "asc" ? cmp : -cmp) || b.w.pct - a.w.pct;
    };
    return { stocks: list.filter((r) => r.isStock && r.h.assetClass === "equity").sort(by), funds: list.filter((r) => !(r.isStock && r.h.assetClass === "equity")).sort(by) };
  }, [group, stocks, analystSnapshots, sort, fundamentals, columns, liveWeights]);

  // The symbol lists for SIA and MarketEdge: the individual stocks shown here.
  const copyNames = useMemo(() => rows.stocks.map((r) => ({ ticker: r.stock?.ticker ?? r.h.symbol, currency: r.stock?.currency })), [rows.stocks]);

  const heldKeys = useMemo(() => new Set((group?.holdings ?? []).map((h) => whyKey(h.symbol))), [group]);
  const closed = useMemo(() => Object.entries(why.store?.entries ?? {}).filter(([k]) => !heldKeys.has(k)), [why.store, heldKeys]);

  const table = (list: typeof rows.stocks, withSignals: boolean) => (
    <div className="overflow-x-auto">
      <table data-nosort className="w-full table-fixed border-collapse" style={{ minWidth: withSignals ? 800 : 480 }}>
        <colgroup>
          <col />
          <col style={{ width: 96 }} />
          {withSignals && columns.map((c) => <col key={c.key} style={{ width: SIGNAL_COL_W }} />)}
          {withSignals && <col style={{ width: POSITIVE_COL_W }} />}
          <col style={{ width: 118 }} />
        </colgroup>
        <thead>
          <tr>
            <SortTh k="name" label="Holding" sort={sort} onSort={setSort} firstDir="asc" />
            <SortTh k="weight" label="Weight" sort={sort} onSort={setSort} align="right" title="Live weight in the All-Equity book: units × latest price ÷ the book's value, cash included. A figure marked 'model' is the model weight, shown where no live weight is available." />
            {withSignals && <SignalHead columns={columns} sort={sort} onSort={setSort} />}
            <th className={TH}>Why we own it</th>
          </tr>
        </thead>
        <tbody>
          {list.map(({ h, stock, set, w }) => {
            const isOpen = open?.symbol === h.symbol;
            const entry = why.store?.entries[whyKey(h.symbol)];
            return (
              <React.Fragment key={h.symbol}>
                <tr className={isOpen ? "bg-surface-2" : undefined}>
                  <td className={TD}>
                    <Link href={`/stock/${encodeURIComponent(h.symbol.toLowerCase())}`} className="font-semibold !text-ink hover:underline">{h.name || h.symbol}</Link>
                    <div className="text-[12px] tabular-nums text-ink-3">{displayTicker(h.symbol)}{stock?.sector ? ` · ${stock.sector}` : ""}</div>
                  </td>
                  <td className={`${TD} text-right tabular-nums`} title={w.live ? `Live weight in the All-Equity book. Model weight ${w.modelPct.toFixed(2)}%.` : "No live weight available (not in the All-Equity book, or not priced). This is the model weight."}>
                    {w.pct.toFixed(2)}%
                    <div className="text-[11.5px] text-ink-3">{w.live ? `model ${w.modelPct.toFixed(2)}%` : "model"}</div>
                  </td>
                  {withSignals && <SignalCells set={set} columns={columns} openKey={isOpen ? open!.signal : null} onOpen={(k) => setOpen(isOpen && open!.signal === k ? null : { symbol: h.symbol, signal: k })} />}
                  <td className={TD}>
                    <button type="button" onClick={() => setOpen(isOpen && open!.signal === null ? null : { symbol: h.symbol, signal: null })} aria-expanded={isOpen && open!.signal === null} className="inline-flex h-7 items-center rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 hover:bg-surface-hover">
                      {!why.store ? "…" : entry ? (entry.status === "approved" ? `${entry.points.length} points` : "Draft: review") : "Not written"}
                    </button>
                  </td>
                </tr>
                {isOpen && (
                  <tr>
                    <td colSpan={withSignals ? columns.length + 4 : 3} className="border-b border-line bg-surface-2 px-4 py-3">
                      {open!.signal && set ? (
                        <SignalDetail k={open!.signal} s={set[open!.signal]} set={set} ticker={h.symbol} />
                      ) : (
                        <div className="max-w-[760px]">
                          <div className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-ink-3">Why we own {h.name || h.symbol}</div>
                          <WhyPanel symbol={h.symbol} why={why} fullHref={`/stock/${encodeURIComponent(h.symbol.toLowerCase())}`} fullLabel="Open the stock / fund page" />
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <Page title="Holdings" lede="Every current position: signals, targets and why we own it.">
      <Card title="Individual stocks" sub={`${rows.stocks.length} positions · click a heading to sort, a signal for its numbers`} pad={false}>
        <SignalToolbar signal={signal} copyNames={copyNames} />
        {fundamentals?.error && <div className="border-b border-line-soft bg-warn-soft px-5 py-2 text-[13px] text-ink">FactSet fundamentals could not be refreshed ({fundamentals.error}). {fundamentals.at ? `Showing the copy from ${fundamentals.at.slice(0, 10)}.` : "Fundamentals read from the figures stored on each stock."}</div>}
        {rows.stocks.length ? table(rows.stocks, true) : <div className="px-5 py-3"><Empty>{loading ? "Loading…" : "No individual stocks in the model."}</Empty></div>}
        <div className="px-5 py-3">
          <Explain prefKey="explain.holdings.signals" label="How the signals are read">
            <p>Separate reads, each Positive, Neutral or Negative, with the figure behind it in the cell. There is no combined score; &ldquo;Positive&rdquo; counts how many of the signals in view read positive. A signal is positive when at least two more of its checks read well than read poorly.</p>
            <p className="mt-1">Fundamentals is one signal; click it to see its two parts, each with its own read: Valuation (P/E against its own market, its sector and its own 5-year history, EV/EBITDA against its own history, PEG) and Quality &amp; Growth (revenue and earnings growth, operating and free cash flow margins, return on capital, interest coverage, net debt to EBITDA). A comparison reads neutral within {SIGNAL_CONFIG.neutralBandPct}% either side. The market is the TSX 60 for a Canadian listing and the S&amp;P 500 otherwise; the sector median covers both indexes together and can be a broad group.</p>
            <p className="mt-1">Analysts: the street&apos;s average target (in bold) against the price, the 30-day trend in estimate revisions (the arrow), and the RBC and J.P. Morgan ratings, read together. Click the cell for every target. Technicals: price against its 50 and 200-day averages, RSI, distance from the 52-week high (within {SIGNAL_CONFIG.technicals.high52.positiveWithinPct}% positive, more than {SIGNAL_CONFIG.technicals.high52.negativeBeyondPct}% below negative), Market Edge, and relative strength (the SIA ranking), read together.</p>
            <p className="mt-1">FactSet figures are pulled once a day, on the first open of the page, and saved. A name added during the day is pulled on its own; &ldquo;Refresh data&rdquo; pulls any name not yet pulled today, leaves the rest alone, and changes no score. An input older than {SIGNAL_CONFIG.staleAfterDays} days is greyed and shown with its date ({SIGNAL_CONFIG.reportStaleAfterDays} days for analyst reports and 5-year averages). Analyst reports, SIA and Market Edge are uploaded by hand and show their own dates. Banks and insurers get no debt-based measures. FactSet does not supply an average analyst rating on our plan.</p>
            <p className="mt-1">Weight is the live weight in the All-Equity book (units times the latest price, over the book&apos;s value including cash), the same figure Positioning shows, with the model weight beneath it. Where no live weight is available the model weight is shown and marked &ldquo;model&rdquo;.</p>
            <p className="mt-1">&ldquo;No data&rdquo; or &ldquo;source pending&rdquo; means the source is not on file; it is never counted as neutral and never filled in. The thresholds are starting values in one settings file and have not been confirmed by the team.</p>
          </Explain>
        </div>
      </Card>

      <Card title="Funds and ETFs" sub={`${rows.funds.length} positions · company signals do not apply`} pad={false}>
        {rows.funds.length ? table(rows.funds, false) : <div className="px-5 py-3"><Empty>No funds in the model.</Empty></div>}
      </Card>

      <Card title="Positions since sold" sub={`${closed.length} with reasons on file`} right={<button type="button" onClick={toggleClosed} aria-expanded={closedOpen} className="h-8 rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover">{closedOpen ? "Hide" : "Show"}</button>}>
        {!closedOpen ? null : closed.length ? (
          <div className="flex flex-col gap-4">
            {closed.map(([k]) => (
              <div key={k}>
                <div className="mb-1 text-[14px] font-semibold text-ink">{displayTicker(k)}</div>
                <WhyPanel symbol={k} why={why} />
              </div>
            ))}
          </div>
        ) : (
          <Empty>None yet. When a position leaves the model, its reasons stay here.</Empty>
        )}
        <div className="mt-2 text-[13px] text-ink-3">Earlier theses for sold names are still on the <Link href="/thesis" className="font-semibold !text-accent underline">Thesis page</Link>.</div>
      </Card>
    </Page>
  );
}
