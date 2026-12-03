"use client";

/**
 * The stock page's top section and its expandable tiles (Dec 2026 refresh):
 * the key reads stay on the page, everything else sits one click away.
 *
 *   StockSignals  the same four reads as Holdings and Ideas (Fundamentals,
 *                 Analysts, Technicals incl. relative strength) with the count of
 *                 positives; click a read for its numbers. READ-ONLY.
 *   WhyCard       "why we own it" for a holding (the Holdings panel).
 *   TileGroup     an expandable tile: its title and one line of what is inside
 *                 stay visible; the content loads when it is opened. Open /
 *                 closed is saved in pm:ui-prefs.
 */

import React, { useState } from "react";
import type { Stock } from "@/app/lib/types";
import { useStocks } from "@/app/lib/StockContext";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import type { SignalKey } from "@/app/lib/signals";
import { GRID_COLUMNS, SignalCell, SignalDetail, signalsApply, signalsFor, useSignalData } from "@/app/components/signals/SignalGrid";
import { WhyPanel, useWhyStore } from "@/app/components/holdings/WhyWeOwn";
import { fmtAsOf } from "@/app/components/redesign/ui";

export function TileGroup({ prefKey, title, summary, children }: { prefKey: string; title: string; summary?: React.ReactNode; children: React.ReactNode }) {
  const [open, toggle] = usePersistedOpen(prefKey, false);
  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5 text-left hover:bg-surface-hover">
        <span className="text-[12.5px] font-semibold uppercase tracking-[0.14em] text-accent">{title}</span>
        {summary && <span className="min-w-0 text-[14px] text-ink-2">{summary}</span>}
        <span className="ml-auto shrink-0 text-[13.5px] font-semibold text-accent underline">{open ? "Hide" : "Show"}</span>
      </button>
      {open && <div className="flex min-w-0 flex-col gap-3.5 border-t border-line bg-ground px-3.5 py-3.5">{children}</div>}
    </section>
  );
}

export function StockSignals({ stock }: { stock: Stock }) {
  const { analystSnapshots } = useStocks();
  const signal = useSignalData(signalsApply(stock) ? [stock.ticker] : []);
  const [open, setOpen] = useState<SignalKey | null>(null);
  const set = signalsFor(stock, analystSnapshots, signal.data);
  if (!set) return null;
  const at = signal.data?.at ?? null;
  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-5 py-3">
        <span className="text-[12.5px] font-semibold uppercase tracking-[0.14em] text-accent">Signals</span>
        <span className="text-[13px] text-ink-3">click a read for its numbers</span>
        <span className="ml-auto text-[13px] text-ink-3">
          FactSet figures: <span className="font-semibold tabular-nums text-ink-2">{at ? fmtAsOf(at) : "none on file"}</span>
          {signal.refreshing ? " · pulling…" : ""}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 px-5 py-4 md:grid-cols-5">
        {GRID_COLUMNS.map((c) => (
          <div key={c.key} className="flex min-w-0 flex-col gap-1">
            <span className="text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink-3">{c.short}</span>
            <SignalCell k={c.key} s={set[c.key]} open={open === c.key} onOpen={() => setOpen(open === c.key ? null : c.key)} />
          </div>
        ))}
        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink-3" title="How many of the signals with data read positive. A count, not a score.">Positive</span>
          <span className="figure text-[26px] leading-[44px]">{set.positives} of {set.withData}</span>
        </div>
      </div>
      {open && <div className="border-t border-line-soft bg-surface-2 px-4 py-3"><SignalDetail k={open} s={set[open]} set={set} ticker={stock.ticker} /></div>}
    </section>
  );
}

export function WhyCard({ symbol, name }: { symbol: string; name: string }) {
  const why = useWhyStore();
  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="border-b border-line px-5 py-3">
        <span className="text-[12.5px] font-semibold uppercase tracking-[0.14em] text-accent">Why we own {name}</span>
      </div>
      <div className="px-5 py-4"><WhyPanel symbol={symbol} why={why} /></div>
    </section>
  );
}
