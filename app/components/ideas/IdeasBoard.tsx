"use client";

/**
 * Ideas (rebuilt, Nov 26 2026): ONE list — watchlist, Suggested and every
 * research list — with source tags, the number of lists a name is on and the
 * same signal grid as Holdings. No sector filter; no limit on names.
 *
 * READ-ONLY apart from the pins (pm:ui-prefs `ideas.pinned`) and the "Add
 * name" box, which puts ONE new name on our watchlist through the context's
 * existing `addStock` (the same path as Quick-Add) and shows it here tagged
 * "Watch list". Names off every list for 90+ days move to the archive view
 * below; nothing is deleted.
 */

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useStocks } from "@/app/lib/StockContext";
import { ZERO_SCORES, type InstrumentType, type Stock } from "@/app/lib/types";
import { rankResearch } from "@/app/lib/research-ranked";
import type { RankedHistory } from "@/app/lib/ranked-source-history";
import type { ResearchState } from "@/app/lib/defaults";
import { WATCH_LIST_SOURCE, buildIdeas, checkAddName } from "@/app/lib/ideas";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";
import type { SignalKey } from "@/app/lib/signals";
import { Explain } from "@/app/components/Explain";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { useGet } from "@/app/components/redesign/data";
import { Card, Empty, Page, todayET } from "@/app/components/redesign/ui";
import { SignalCells, SignalDetail, SignalHead, SignalToolbar, SortTh, gridColumns, signalRank, signalsFor, useSignalData, useSignalSplit, type GridSort } from "@/app/components/signals/SignalGrid";

const TH = "border-b border-line px-2 py-2 text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-3";
const TD = "border-b border-line-soft px-2 py-2 align-middle text-[13.5px]";
const rootOf = (t: string) => t.trim().toUpperCase().replace(/(-T|\.TO|\.U|-U\.TO)$/i, "");

/**
 * "Add name": one ticker, added to our watchlist exactly as Quick-Add does
 * (name, sector and type looked up; scores at zero) and tagged "Watch list"
 * in the list. A name already in the book is refused, never overwritten.
 */
function AddName() {
  const { stocks, addStock } = useStocks();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = checkAddName(value, stocks);
    if (!check.ok) return setMsg({ ok: false, text: check.error });
    setBusy(true);
    setMsg(null);
    const ticker = check.ticker;
    let name = ticker;
    let sector = "";
    let instrumentType: InstrumentType = "stock";
    try {
      const res = await fetch(`/api/company-name?tickers=${encodeURIComponent(ticker)}`);
      if (res.ok) {
        const d = await res.json();
        if (d.names?.[ticker]) name = d.names[ticker];
        if (d.sectors?.[ticker]) sector = d.sectors[ticker];
        if (d.types?.[ticker]) instrumentType = d.types[ticker] as InstrumentType;
      }
    } catch {
      /* the name can be corrected on the stock's page */
    }
    const stock: Stock = {
      ticker,
      name,
      instrumentType,
      bucket: "Watchlist",
      sector: instrumentType === "etf" || instrumentType === "mutual-fund" ? "" : sector,
      beta: 1.0,
      weights: { portfolio: 0 },
      scores: { ...ZERO_SCORES },
      notes: "Added from Ideas",
      watch: { addedOn: todayET(), addedBy: "Ideas" },
    };
    try {
      addStock(stock);
      setMsg({ ok: true, text: `${name === ticker ? ticker : `${name} (${ticker})`} added, tagged "${WATCH_LIST_SOURCE}".` });
      setValue("");
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Could not add it." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-b border-line-soft px-5 py-2.5 text-[13px]">
      <label htmlFor="ideas-add-name" className="font-semibold text-ink">Add name</label>
      <input id="ideas-add-name" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Ticker, e.g. AVGO or SHOP-T" autoComplete="off" spellCheck={false} className="h-8 w-[220px] rounded-control border border-line bg-surface px-2.5 text-[13.5px] uppercase text-ink placeholder:normal-case" />
      <button type="submit" disabled={busy || !value.trim()} className="inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50">{busy ? "Adding…" : "Add"}</button>
      <span className="text-ink-3">Goes on our watchlist, tagged &ldquo;{WATCH_LIST_SOURCE}&rdquo;.</span>
      {msg && <span className={msg.ok ? "text-ink" : "text-neg"}>{msg.text}</span>}
    </form>
  );
}

export default function IdeasBoard() {
  const { stocks, analystSnapshots, uiPrefs, setUiPref } = useStocks();
  const research = useGet<Partial<ResearchState>>("/api/kv/research", (raw) => (raw as { research?: Partial<ResearchState> })?.research ?? null);
  const suggested = useGet<Stock[]>("/api/kv/stocks-suggested", (raw) => (raw as { stocks?: Stock[] })?.stocks ?? null);
  const history = useGet<RankedHistory>("/api/ranked-source-history", (raw) => ((raw as { history?: RankedHistory })?.history ?? (raw as RankedHistory)) || null);
  const signal = useSignalData();
  const fundamentals = signal.data;
  const [split, toggleSplit] = useSignalSplit();
  const columns = useMemo(() => gridColumns(split), [split]);
  const movers = useGet<{ date: string | null; movers: { ticker: string; wChg?: number; smax?: number | null; sector?: string | null }[] }>("/api/sia-universe");
  const [sort, setSort] = useState<GridSort>({ key: "positives", dir: "desc" });
  const [open, setOpen] = useState<{ key: string; signal: SignalKey } | null>(null);
  const [archiveOpen, toggleArchive] = usePersistedOpen("ideas.archive", false);

  const pinned = useMemo(() => (uiPrefs["ideas.pinned"] ?? "").split(",").map((s) => s.trim()).filter(Boolean), [uiPrefs]);
  const togglePin = (key: string) => setUiPref("ideas.pinned", (pinned.includes(key) ? pinned.filter((p) => p !== key) : [...pinned, key]).join(","));

  const ideas = useMemo(() => {
    const ranked = rankResearch(research.data ?? {}, stocks);
    return buildIdeas({ ranked, watchlist: stocks.filter((s) => s.bucket === "Watchlist"), suggested: suggested.data ?? [], history: history.data?.tickers ? history.data : null, pinned, today: todayET(), dropAfterDays: SIGNAL_CONFIG.ideas.dropAfterDays, movers: movers.data?.movers ?? [], held: stocks.filter((s) => s.bucket === "Portfolio").map((s) => s.ticker) });
  }, [research.data, stocks, suggested.data, history.data, pinned, movers.data]);

  const rows = useMemo(() => {
    const pool = [...stocks, ...(suggested.data ?? [])];
    const withSignals = ideas.map((i) => {
      const stock = pool.find((s) => rootOf(s.ticker) === i.key);
      return { i, stock, set: signalsFor(stock, analystSnapshots, fundamentals, split) };
    });
    const isSignal = columns.some((c) => c.key === sort.key);
    const val = (r: (typeof withSignals)[number]): number | string =>
      sort.key === "name" ? r.i.name.toLowerCase() : sort.key === "lists" ? r.i.listCount : isSignal ? signalRank(r.set, sort.key as SignalKey) : (r.set?.positives ?? -1);
    const by = (a: (typeof withSignals)[number], b: (typeof withSignals)[number]) => {
      const x = val(a), y = val(b);
      const cmp = typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : (x as number) - (y as number);
      return (sort.dir === "asc" ? cmp : -cmp) || b.i.listCount - a.i.listCount || a.i.name.localeCompare(b.i.name);
    };
    return { active: withSignals.filter((r) => !r.i.stale).sort(by), archived: withSignals.filter((r) => r.i.stale).sort(by) };
  }, [ideas, stocks, suggested.data, analystSnapshots, sort, fundamentals, split, columns]);

  const table = (list: typeof rows.active) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse" style={{ minWidth: split ? 1240 : 1100 }}>
        <thead>
          <tr>
            <SortTh k="name" label="Name" sort={sort} onSort={setSort} firstDir="asc" />
            <th className={TH}>Where it came from</th>
            <SortTh k="lists" label="Lists" sort={sort} onSort={setSort} align="center" title="Bullish research lists it is on now" />
            <SignalHead columns={columns} sort={sort} onSort={setSort} />
            <th className={TH} />
          </tr>
        </thead>
        <tbody>
          {list.map(({ i, stock, set }) => {
            const isOpen = open?.key === i.key;
            return (
              <React.Fragment key={i.key}>
                <tr className={isOpen ? "bg-surface-2" : undefined}>
                  <td className={TD}>
                    {stock ? <Link href={`/stock/${encodeURIComponent(stock.ticker.toLowerCase())}`} className="font-semibold !text-ink hover:underline">{i.name}</Link> : <span className="font-semibold text-ink">{i.name}</span>}
                    <div className="text-[12px] tabular-nums text-ink-3">{i.ticker}{i.sector ? ` · ${i.sector}` : ""}</div>
                  </td>
                  <td className={TD}>
                    <div className="flex max-w-[330px] flex-wrap gap-1">
                      {i.sources.map((s) => <span key={s} className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${s === WATCH_LIST_SOURCE ? "border-accent/40 bg-accent/10 text-ink" : s === "SIA mover" ? "border-pos/30 bg-pos-soft text-pos" : "border-line bg-surface-2 text-ink-2"}`}>{s}</span>)}
                      {i.bearish.map((s) => <span key={`b-${s}`} className="whitespace-nowrap rounded-full border border-neg/30 bg-neg-soft px-2 py-0.5 text-[11.5px] font-medium text-neg" title="On a bearish list">{s}</span>)}
                    </div>
                  </td>
                  <td className={`${TD} text-center text-[14px] font-semibold tabular-nums`}>{i.listCount}</td>
                  <SignalCells set={set} columns={columns} openKey={isOpen ? open!.signal : null} onOpen={(k) => setOpen(isOpen && open!.signal === k ? null : { key: i.key, signal: k })} />
                  <td className={`${TD} text-right`}>
                    <button type="button" onClick={() => togglePin(i.key)} aria-pressed={i.pinned} title={i.pinned ? "Pinned: stays in the list" : "Pin to keep it in the list"} className={`h-7 rounded-control border px-2.5 text-[12.5px] font-medium ${i.pinned ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink-2 hover:bg-surface-hover"}`}>{i.pinned ? "Pinned" : "Pin"}</button>
                  </td>
                </tr>
                {isOpen && set && (
                  <tr>
                    <td colSpan={columns.length + 5} className="border-b border-line bg-surface-2 px-4 py-3"><SignalDetail k={open!.signal} s={set[open!.signal]} /></td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const loading = research.loading || suggested.loading;

  return (
    <Page title="Ideas" lede="One list: every name we don't own, from every source.">
      <Card title="Active ideas" sub={`${rows.active.length} names · no sector filter · click a heading to sort`} pad={false}>
        <AddName />
        <SignalToolbar signal={signal} split={split} onToggleSplit={toggleSplit} />
        {rows.active.length ? table(rows.active) : <div className="px-5 py-3"><Empty>{loading ? "Loading…" : "No ideas on file yet."}</Empty></div>}
        <div className="flex flex-col gap-1.5 px-5 py-3">
          <div className="text-[13px] text-ink-2">Target buy price and notes for a name added by hand are on the <Link href="/watchlist" className="font-semibold !text-accent underline">watchlist page</Link>.</div>
          <Explain prefKey="explain.ideas.rules" label="How this list is built">
            <p>Sources: names added by hand (tagged &ldquo;{WATCH_LIST_SOURCE}&rdquo;, kept on our watchlist), the Suggested names, and every research list on file (Fundstrat, RBC, J.P. Morgan, Seeking Alpha, Veritas, Equate). &ldquo;Lists&rdquo; counts the bullish lists a name is on now; a red tag marks a bearish list and is never counted.</p>
            <p className="mt-1">&ldquo;SIA mover&rdquo; = gaining relative strength in the latest SIA export{movers.data?.date ? ` (${movers.data.date})` : ""}. The SIA ranking itself is the Rel. strength signal, and the Market Edge opinion is inside Technicals. Ophir Gottlieb is not a source for now.</p>
            <p className="mt-1">A name off every list for more than {SIGNAL_CONFIG.ideas.dropAfterDays} days moves to the archive below unless it is pinned. Signals without a stock record on file read &ldquo;n/a&rdquo;.</p>
          </Explain>
        </div>
      </Card>

      <Card title="Archive" sub={`${rows.archived.length} names off every list for over ${SIGNAL_CONFIG.ideas.dropAfterDays} days`} right={<button type="button" onClick={toggleArchive} aria-expanded={archiveOpen} className="h-8 rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover">{archiveOpen ? "Hide" : "Show"}</button>} pad={false}>
        {archiveOpen && (rows.archived.length ? table(rows.archived) : <div className="px-5 py-3"><Empty>Nothing archived.</Empty></div>)}
      </Card>
    </Page>
  );
}
