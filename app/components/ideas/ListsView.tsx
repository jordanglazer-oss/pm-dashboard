"use client";

/**
 * Ideas › By list (Dec 2026): pick ONE research list and see every name on
 * it with the details that list's own report or screenshot gave us (support
 * and resistance, price target, rank, weight, date added …). Replaces the
 * tables of the old Research sources page for READING; editing a list by
 * hand still happens there. READ-ONLY: reads pm:research as loaded by the
 * Ideas page, stores only which list is open (`ideas.list` in pm:ui-prefs).
 */

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useStocks } from "@/app/lib/StockContext";
import type { Stock } from "@/app/lib/types";
import { tickerMatch } from "@/app/lib/rebalance";
import { RANKED_LISTS } from "@/app/lib/research-ranked";
import type { ResearchState } from "@/app/lib/defaults";
import { displayTicker } from "@/app/lib/ticker";
import { formatCell, listColumns, listEntries, listUpdatedOn, newestAdded } from "@/app/lib/research-list-view";
import { Card, Empty, fmtAsOf } from "@/app/components/redesign/ui";

const TH = "border-b border-line px-3 py-2 text-[11.5px] font-semibold uppercase tracking-wide text-ink-3 whitespace-nowrap";
const TD = "border-b border-line-soft px-3 py-2 align-middle text-[13.5px] tabular-nums";

export default function ListsView({ research, loading, query }: { research: Partial<ResearchState> | null; loading: boolean; query: string }) {
  const { stocks, uiPrefs, setUiPref } = useStocks();
  const data = research as Record<string, unknown> | null;

  const lists = useMemo(() => RANKED_LISTS.map((l) => {
    const entries = listEntries(data, l.key);
    return { ...l, entries, newest: newestAdded(entries), updated: listUpdatedOn(data, l.key) };
  }), [data]);

  const saved = uiPrefs["ideas.list"];
  const current = lists.find((l) => l.key === saved) ?? lists.find((l) => l.entries.length > 0) ?? lists[0];
  const columns = useMemo(() => listColumns(current.entries), [current]);

  const q = query.trim().toLowerCase();
  const ours = (t: string): Stock | undefined => stocks.find((s) => tickerMatch(s.ticker, t));
  const rows = current.entries.filter((e) => !q || String(e.ticker).toLowerCase().includes(q) || displayTicker(String(e.ticker)).toLowerCase().includes(q) || String(e.name ?? ours(String(e.ticker))?.name ?? "").toLowerCase().includes(q));
  // Typing in Search also shows which OTHER lists hold a match, so a name can be found without opening each list.
  const hits = (l: (typeof lists)[number]) => (q ? l.entries.filter((e) => String(e.ticker).toLowerCase().includes(q) || String(e.name ?? "").toLowerCase().includes(q)).length : 0);

  return (
    <>
      <div className="flex flex-wrap gap-2 border-b border-line px-5 py-3">
        {lists.map((l) => {
          const on = l.key === current.key;
          const n = hits(l);
          return (
            <button
              key={l.key}
              type="button"
              onClick={() => setUiPref("ideas.list", l.key)}
              aria-pressed={on}
              title={`${l.label}: ${l.entries.length} names${l.updated ? `, last updated ${fmtAsOf(l.updated)}` : ", no update date on file"}`}
              className={`flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13.5px] font-semibold ${on ? "border-accent bg-accent text-white" : l.entries.length ? "border-line bg-white text-ink hover:bg-surface-hover" : "border-line-soft bg-surface text-ink-3"}`}
            >
              <span>{l.short}</span>
              <span className={`text-[12.5px] font-medium tabular-nums ${on ? "text-white/80" : "text-ink-3"}`}>{l.entries.length}</span>
              {l.bearish && <span className={`text-[11.5px] font-medium ${on ? "text-white/80" : "text-neg"}`}>bearish</span>}
              {q && n > 0 && !on && <span className="rounded-full bg-pos-soft px-1.5 text-[11.5px] font-semibold text-pos">{n} match{n === 1 ? "" : "es"}</span>}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-3">
        <span className="font-serif text-[20px] text-accent">{current.label}</span>
        <span className="text-[13.5px] text-ink-2">
          {q ? `${rows.length} of ${current.entries.length}` : current.entries.length} names · {current.updated ? <span className="font-semibold text-ink">last updated {fmtAsOf(current.updated)}</span> : "no update date on file"}{current.newest ? ` · newest name added ${fmtAsOf(current.newest)}` : ""}
          {current.bearish ? " · a bearish list (names to avoid)" : ""}
        </span>
        <span className="ml-auto text-[13px] text-ink-2">
          Update: drop its screenshot on the <Link href="/inbox" className="font-semibold !text-accent underline">Inbox</Link> · <Link href={`/research/sources#${current.railKey}`} className="font-semibold !text-accent underline">Edit by hand</Link>
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="px-5 pb-4"><Empty>{loading ? "Loading…" : q ? "No name on this list matches." : "No names on this list yet."}</Empty></div>
      ) : (
        <div className="max-h-[70vh] overflow-auto">
          <table className="w-full border-collapse">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr>
                <th className={`${TH} text-left`}>Name</th>
                <th className={`${TH} text-left`}>Ours</th>
                {columns.map((c) => <th key={c.key} className={`${TH} ${c.align === "right" ? "text-right" : "text-left"}`}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => {
                const t = String(e.ticker);
                const stock = ours(t);
                const name = String(e.name ?? stock?.name ?? "").trim();
                return (
                  <tr key={`${t}-${i}`}>
                    <td className={`${TD} text-left`}>
                      {stock ? <Link href={`/stock/${encodeURIComponent(stock.ticker.toLowerCase())}`} className="font-semibold !text-ink hover:underline">{name || displayTicker(t)}</Link> : <span className="font-semibold text-ink">{name || displayTicker(t)}</span>}
                      {name && <div className="text-[12px] text-ink-3">{displayTicker(t)}</div>}
                    </td>
                    <td className={`${TD} text-left`}>
                      {stock?.bucket === "Portfolio" ? <span className="rounded-full border border-pos/30 bg-pos-soft px-2 py-0.5 text-[11.5px] font-medium text-pos">Held</span> : stock?.bucket === "Watchlist" ? <span className="rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[11.5px] font-medium text-ink">Watchlist</span> : <span className="text-ink-3">—</span>}
                    </td>
                    {columns.map((c) => {
                      const v = formatCell(e, c);
                      const tone = c.kind === "signedPct" && v ? (v.startsWith("-") ? "text-neg" : "text-pos") : "text-ink";
                      return <td key={c.key} className={`${TD} ${c.align === "right" ? "text-right" : "text-left"} ${tone}`}>{v || <span className="text-ink-3">—</span>}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The view as one card, with its own search box (what is typed is not kept). */
export function ListsCard({ research, loading }: { research: Partial<ResearchState> | null; loading: boolean }) {
  const [query, setQuery] = useState("");
  return (
    <Card title="Research lists" sub="pick a list to see its names and the details it gives" pad={false}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line-soft px-5 py-2.5 text-[13px]">
        <label htmlFor="lists-search" className="font-semibold text-ink">Search</label>
        <input id="lists-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name or ticker: shows which lists hold it" autoComplete="off" spellCheck={false} className="h-8 w-[300px] rounded-control border border-line bg-surface px-2.5 text-[13.5px] text-ink" />
        {query && <button type="button" onClick={() => setQuery("")} className="h-8 rounded-control border border-line bg-surface px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-hover">Clear</button>}
      </div>
      <ListsView research={research} loading={loading} query={query} />
    </Card>
  );
}
