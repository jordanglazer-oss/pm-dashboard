"use client";

/**
 * Ideas (rebuilt, Nov 26 2026): ONE list — watchlist, Suggested and every
 * research list — with source tags, the number of lists a name is on and the
 * same signal grid as Holdings. No sector filter; no limit on names.
 *
 * READ-ONLY apart from the pins (pm:ui-prefs `ideas.pinned`) and the Search
 * box's "Add", which puts ONE new name on our watchlist through the context's
 * existing `addStock` (the same path as Quick-Add) and shows it here tagged
 * "Watchlist". Names off every list for 90+ days move to the archive view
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
import { THEMATIC_SOURCE, thematicMentions, type ThematicReportLike } from "@/app/lib/thematic-ideas";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";
import { canonicalTicker, displayTicker } from "@/app/lib/ticker";
import type { SignalKey } from "@/app/lib/signals";
import { Explain } from "@/app/components/Explain";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { useGet } from "@/app/components/redesign/data";
import { Card, Empty, Page, todayET } from "@/app/components/redesign/ui";
import { ListsCard } from "@/app/components/ideas/ListsView";
import { SignalCells, SignalDetail, SignalHead, SignalToolbar, SortTh, GRID_COLUMNS, POSITIVE_COL_W, SIGNAL_COL_W, signalRank, signalsApply, signalsFor, useSignalData, type GridSort } from "@/app/components/signals/SignalGrid";

const TD = "border-b border-line-soft px-2 py-2 align-middle text-[13.5px] break-words";
/** How far the price is above the target buy price, in %; a name with no target sorts last in either direction. */
const targetGap = (s: Stock | undefined, dir: "asc" | "desc"): number => {
  const t = s?.bucket === "Watchlist" ? s.watch?.targetBuyPrice : undefined;
  if (t == null || !(t > 0) || s?.price == null) return dir === "asc" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  return ((s.price - t) / t) * 100;
};
const rootOf = (t: string) => t.trim().toUpperCase().replace(/(-T|\.TO|\.U|-U\.TO)$/i, "");

/**
 * Search the list by name or ticker. When the ticker typed is not on the list
 * it can be added: ONE name, put on our watchlist exactly as Quick-Add does
 * (name, sector and type looked up; scores at zero) and tagged "Watchlist".
 * A name already in the book is refused, never overwritten. A Canadian ticker
 * typed as SHOP-T is saved as SHOP.TO.
 */
function FindOrAdd({ query, onQuery, matches, exact }: { query: string; onQuery: (q: string) => void; matches: number; exact: boolean }) {
  const { stocks, addStock } = useStocks();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const q = query.trim();
  const check = q ? checkAddName(canonicalTicker(q), stocks) : null;
  // Offered when nothing matches, or when what was typed reads as a ticker that is not on the list (a company name that matched is not offered as a ticker).
  const canAdd = Boolean(q) && !exact && (matches === 0 || /^[A-Za-z]{1,5}([.\-][A-Za-z]{1,3})?$/.test(q));
  const add = async () => {
    if (!check?.ok || !canAdd) return;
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
      setMsg({ ok: true, text: `${name === ticker ? ticker : `${name} (${ticker})`} added, tagged "${WATCH_LIST_SOURCE}". Its FactSet figures load on their own.` });
      onQuery(ticker);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Could not add it." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void add(); }} className="flex flex-wrap items-center gap-2 border-b border-line-soft px-5 py-2.5 text-[13px]">
      <label htmlFor="ideas-search" className="font-semibold text-ink">Search</label>
      <input id="ideas-search" type="search" value={query} onChange={(e) => { onQuery(e.target.value); setMsg(null); }} placeholder="Name or ticker, e.g. Broadcom, AVGO or SHOP.TO" autoComplete="off" spellCheck={false} className="h-8 w-[300px] rounded-control border border-line bg-surface px-2.5 text-[13.5px] text-ink" />
      {q && <button type="button" onClick={() => { onQuery(""); setMsg(null); }} className="h-8 rounded-control border border-line bg-surface px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-hover">Clear</button>}
      {q && <span className="text-ink-2">{matches === 0 ? "Not on the list." : `${matches} on the list`}</span>}
      {canAdd && check?.ok && (
        <button type="submit" disabled={busy} className={`inline-flex h-8 items-center rounded-control border px-3 text-[13px] font-semibold disabled:opacity-50 ${matches === 0 ? "border-accent bg-accent !text-white hover:opacity-90" : "border-line bg-surface text-ink-2 hover:bg-surface-hover"}`}>{busy ? "Adding…" : `Add ${check.ticker} to the watchlist`}</button>
      )}
      {q && !exact && check && !check.ok && matches === 0 && <span className="text-ink-3">{check.error}</span>}
      {msg && <span className={msg.ok ? "text-ink" : "text-neg"}>{msg.text}</span>}
    </form>
  );
}

/**
 * Target buy price for a name on our watchlist: "I'd buy this at $X", in the
 * stock's own currency. Saved on that one stock's watch plan (the same field
 * the old Watchlist page edited, and the one the watchlist alert reads).
 * Typing a number and leaving the box saves it; clearing the box removes it.
 */
function TargetBuy({ stock }: { stock: Stock | undefined }) {
  const { updateStockFields } = useStocks();
  const saved = stock?.watch?.targetBuyPrice;
  const [text, setText] = useState(saved != null ? String(saved) : "");
  const [seen, setSeen] = useState(saved);
  // Follow a change made elsewhere (another tab, the stock's own page).
  if (seen !== saved) {
    setSeen(saved);
    setText(saved != null ? String(saved) : "");
  }
  if (!stock || stock.bucket !== "Watchlist") return <span className="text-ink-3" title="Add the name to the watchlist to set a target buy price.">—</span>;
  const commit = () => {
    const t = text.trim().replace(/[$,]/g, "");
    const n = t === "" ? undefined : Number(t);
    if (n !== undefined && !(Number.isFinite(n) && n > 0)) return setText(saved != null ? String(saved) : "");
    if (n === saved) return;
    const watch = { ...(stock.watch ?? {}) };
    if (n === undefined) delete watch.targetBuyPrice;
    else watch.targetBuyPrice = n;
    updateStockFields(stock.ticker, { watch });
  };
  const price = stock.price;
  const gap = saved != null && price != null && saved > 0 ? ((price - saved) / saved) * 100 : null;
  return (
    <div className="flex flex-col items-end">
      <input
        aria-label={`Target buy price for ${stock.name || stock.ticker}`}
        inputMode="decimal"
        value={text}
        placeholder="set"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="h-8 w-full max-w-[84px] rounded-control border border-line bg-surface px-2 text-right text-[13.5px] tabular-nums text-ink placeholder:text-ink-3"
      />
      {gap != null && <span className={`mt-0.5 text-[11.5px] tabular-nums ${gap <= 0 ? "font-semibold text-pos" : "text-ink-3"}`}>{gap <= 0 ? "at or below target" : `${gap.toFixed(0)}% above`}</span>}
    </div>
  );
}

export default function IdeasBoard() {
  const { stocks, analystSnapshots, uiPrefs, setUiPref } = useStocks();
  const research = useGet<Partial<ResearchState>>("/api/kv/research?lite=1", (raw) => (raw as { research?: Partial<ResearchState> })?.research ?? null);
  const suggested = useGet<Stock[]>("/api/kv/stocks-suggested", (raw) => (raw as { stocks?: Stock[] })?.stocks ?? null);
  const history = useGet<RankedHistory>("/api/ranked-source-history", (raw) => ((raw as { history?: RankedHistory })?.history ?? (raw as RankedHistory)) || null);
  // The individual stocks on file: a name with no FactSet figures today (one just added) is pulled on its own.
  const wanted = useMemo(() => [...stocks, ...(suggested.data ?? [])].filter((s) => signalsApply(s)).map((s) => s.ticker), [stocks, suggested.data]);
  const signal = useSignalData(wanted);
  const fundamentals = signal.data;
  const columns = GRID_COLUMNS;
  const [query, setQuery] = useState("");
  const movers = useGet<{ date: string | null; movers: { ticker: string; wChg?: number; smax?: number | null; sector?: string | null }[] }>("/api/sia-universe");
  // Thematic outlooks on file: a stock a report is positive on shows here as a source and counts like a list.
  const thematicReports = useGet<ThematicReportLike[]>("/api/strategist-reports?kind=thematic", (raw) => (raw as { reports?: ThematicReportLike[] })?.reports ?? null);
  const [sort, setSort] = useState<GridSort>({ key: "positives", dir: "desc" });
  const [open, setOpen] = useState<{ key: string; signal: SignalKey } | null>(null);
  const [archiveOpen, toggleArchive] = usePersistedOpen("ideas.archive", false);

  const pinned = useMemo(() => (uiPrefs["ideas.pinned"] ?? "").split(",").map((s) => s.trim()).filter(Boolean), [uiPrefs]);
  const togglePin = (key: string) => setUiPref("ideas.pinned", (pinned.includes(key) ? pinned.filter((p) => p !== key) : [...pinned, key]).join(","));

  const ideas = useMemo(() => {
    const ranked = rankResearch(research.data ?? {}, stocks);
    return buildIdeas({ ranked, watchlist: stocks.filter((s) => s.bucket === "Watchlist"), suggested: suggested.data ?? [], history: history.data?.tickers ? history.data : null, pinned, today: todayET(), dropAfterDays: SIGNAL_CONFIG.ideas.dropAfterDays, movers: movers.data?.movers ?? [], held: stocks.filter((s) => s.bucket === "Portfolio").map((s) => s.ticker), thematic: thematicMentions(thematicReports.data ?? [], todayET(), SIGNAL_CONFIG.ideas.thematicDays) });
  }, [research.data, stocks, suggested.data, history.data, pinned, movers.data, thematicReports.data]);

  const rows = useMemo(() => {
    const pool = [...stocks, ...(suggested.data ?? [])];
    const withSignals = ideas.map((i) => {
      const stock = pool.find((s) => rootOf(s.ticker) === i.key);
      return { i, stock, set: signalsFor(stock, analystSnapshots, fundamentals) };
    });
    const isSignal = columns.some((c) => c.key === sort.key);
    const val = (r: (typeof withSignals)[number]): number | string =>
      sort.key === "name" ? r.i.name.toLowerCase() : sort.key === "lists" ? r.i.listCount : sort.key === "target" ? targetGap(r.stock, sort.dir) : isSignal ? signalRank(r.set, sort.key as SignalKey) : (r.set?.positives ?? -1);
    const by = (a: (typeof withSignals)[number], b: (typeof withSignals)[number]) => {
      const x = val(a), y = val(b);
      const cmp = typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : (x as number) - (y as number);
      return (sort.dir === "asc" ? cmp : -cmp) || b.i.listCount - a.i.listCount || a.i.name.localeCompare(b.i.name);
    };
    // Search: the name or the ticker contains what was typed (a Canadian ticker matches in either spelling).
    const q = query.trim().toLowerCase();
    const qRoot = rootOf(query);
    const hit = (r: (typeof withSignals)[number]) => !q || r.i.name.toLowerCase().includes(q) || r.i.ticker.toLowerCase().includes(q) || displayTicker(r.i.ticker).toLowerCase().includes(q) || (qRoot.length > 0 && r.i.key.includes(qRoot));
    const found = withSignals.filter(hit);
    return { active: found.filter((r) => !r.i.stale).sort(by), archived: found.filter((r) => r.i.stale).sort(by), total: withSignals.filter((r) => !r.i.stale).length, exact: Boolean(q) && withSignals.some((r) => r.i.key === qRoot) };
  }, [ideas, stocks, suggested.data, analystSnapshots, sort, fundamentals, columns, query]);

  // The symbol lists for SIA and MarketEdge: the active ideas (all of them, whatever is typed in Search).
  const copyNames = useMemo(() => {
    const pool = [...stocks, ...(suggested.data ?? [])];
    return ideas.filter((i) => !i.stale).map((i) => ({ ticker: i.ticker, currency: pool.find((s) => rootOf(s.ticker) === i.key)?.currency }));
  }, [ideas, stocks, suggested.data]);
  const searching = query.trim().length > 0;

  const table = (list: typeof rows.active) => (
    // Fixed columns that always fit the card: no sideways scroll on a PC. Only a screen under ~860px (a phone) scrolls.
    <div className="overflow-x-auto">
      <table data-nosort className="w-full table-fixed border-collapse" style={{ minWidth: 800 }}>
        <colgroup>
          <col />
          <col style={{ width: 56 }} />
          <col style={{ width: 100 }} />
          {columns.map((c) => <col key={c.key} style={{ width: SIGNAL_COL_W }} />)}
          <col style={{ width: POSITIVE_COL_W }} />
        </colgroup>
        <thead>
          <tr>
            <SortTh k="name" label="Name and where it came from" sort={sort} onSort={setSort} firstDir="asc" />
            <SortTh k="lists" label="Lists" sort={sort} onSort={setSort} align="center" title="Bullish research lists it is on now" />
            <SortTh k="target" label="Target buy" sort={sort} onSort={setSort} align="right" title="The price we would buy at, in the stock's own currency. Set for names on our watchlist. Click to sort by how close the price is to it." firstDir="asc" />
            <SignalHead columns={columns} sort={sort} onSort={setSort} />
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
                    <div className="text-[12px] tabular-nums text-ink-3">{displayTicker(i.ticker)}{i.sector ? ` · ${i.sector}` : ""}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {i.sources.map((s) => <span key={s} title={s === THEMATIC_SOURCE && i.thematic?.length ? i.thematic.map((t) => `${t.title}${t.theme ? ` (${t.theme})` : ""}`).join("; ") : undefined} className={`rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${s === WATCH_LIST_SOURCE ? "border-accent/40 bg-accent/10 text-ink" : s === "SIA mover" ? "border-pos/30 bg-pos-soft text-pos" : "border-line bg-surface-2 text-ink-2"}`}>{s}</span>)}
                      {i.bearish.map((s) => <span key={`b-${s}`} className="rounded-full border border-neg/30 bg-neg-soft px-2 py-0.5 text-[11.5px] font-medium text-neg" title="On a bearish list">{s}</span>)}
                      <button type="button" onClick={() => togglePin(i.key)} aria-pressed={i.pinned} title={i.pinned ? "Pinned: stays in the list. Click to unpin." : "Pin to keep it in the list"} className={`rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${i.pinned ? "border-ink bg-ink text-white" : "border-dashed border-line bg-surface text-ink-3 hover:bg-surface-hover hover:text-ink-2"}`}>{i.pinned ? "Pinned" : "Pin"}</button>
                    </div>
                  </td>
                  <td className={`${TD} text-center text-[14px] font-semibold tabular-nums`}>{i.listCount}</td>
                  <td className={`${TD} text-right`}><TargetBuy key={stock?.ticker ?? i.key} stock={stock} /></td>
                  <SignalCells set={set} columns={columns} openKey={isOpen ? open!.signal : null} onOpen={(k) => setOpen(isOpen && open!.signal === k ? null : { key: i.key, signal: k })} />
                </tr>
                {isOpen && set && (
                  <tr>
                    <td colSpan={columns.length + 4} className="border-b border-line bg-surface-2 px-4 py-3"><SignalDetail k={open!.signal} s={set[open!.signal]} set={set} ticker={i.ticker} /></td>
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
  // All ideas in one table, or one research list at a time with its own details. Persisted.
  const view = uiPrefs["ideas.view"] === "lists" ? "lists" : "all";
  const viewSwitch = (
    <div className="seg" role="tablist" aria-label="Ideas view">
      <button type="button" role="tab" aria-selected={view === "all"} className={view === "all" ? "on" : undefined} onClick={() => setUiPref("ideas.view", "all")}>All ideas</button>
      <button type="button" role="tab" aria-selected={view === "lists"} className={view === "lists" ? "on" : undefined} onClick={() => setUiPref("ideas.view", "lists")}>By list</button>
    </div>
  );

  if (view === "lists") {
    return (
      <Page title="Ideas" lede="Each research list, with the details it gives." right={viewSwitch}>
        <ListsCard research={research.data ?? null} loading={research.loading} />
      </Page>
    );
  }

  return (
    <Page title="Ideas" lede="One list: every name we don't own, from every source." right={viewSwitch}>
      <Card title="Active ideas" sub={`${searching ? `${rows.active.length} of ${rows.total}` : rows.active.length} names · no sector filter · click a heading to sort`} pad={false}>
        <FindOrAdd query={query} onQuery={setQuery} matches={rows.active.length + rows.archived.length} exact={rows.exact} />
        <SignalToolbar signal={signal} copyNames={copyNames} />
        {rows.active.length ? table(rows.active) : <div className="px-5 py-3"><Empty>{loading ? "Loading…" : searching ? (rows.archived.length ? "No active idea matches. See the archive below." : "No idea matches. Use the button above to add it.") : "No ideas on file yet."}</Empty></div>}
        <div className="flex flex-col gap-1.5 px-5 py-3">
          <Explain prefKey="explain.ideas.rules" label="How this list is built">
            <p>Search finds a name already on the list by name or ticker; a ticker that is not on it can be added from the same box. Sources: names added by hand (tagged &ldquo;{WATCH_LIST_SOURCE}&rdquo;, kept on our watchlist), the Suggested names, and every research list on file (Fundstrat, RBC, J.P. Morgan, Seeking Alpha, Veritas, RBC Equate). &ldquo;Lists&rdquo; counts the bullish lists a name is on now; a red tag marks a bearish list and is never counted.</p>
            <p className="mt-1">&ldquo;SIA mover&rdquo; = gaining relative strength in the latest SIA export{movers.data?.date ? ` (${movers.data.date})` : ""}. The SIA ranking itself is the Rel. strength signal, and the Market Edge opinion is inside Technicals. Ophir Gottlieb is not a source for now.</p>
            <p className="mt-1">A name off every list for more than {SIGNAL_CONFIG.ideas.dropAfterDays} days moves to the archive below unless it is pinned. Signals without a stock record on file read &ldquo;n/a&rdquo;.</p>
          </Explain>
        </div>
      </Card>

      <Card title="Archive" sub={`${rows.archived.length} names off every list for over ${SIGNAL_CONFIG.ideas.dropAfterDays} days`} right={<button type="button" onClick={toggleArchive} aria-expanded={archiveOpen} className="h-8 rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover">{archiveOpen ? "Hide" : "Show"}</button>} pad={false}>
        {(archiveOpen || (searching && rows.archived.length > 0)) && (rows.archived.length ? table(rows.archived) : <div className="px-5 py-3"><Empty>Nothing archived.</Empty></div>)}
      </Card>
    </Page>
  );
}
