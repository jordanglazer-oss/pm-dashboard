"use client";

import { useMemo, useState } from "react";
import { useStocks } from "@/app/lib/StockContext";
import { addedByOptions, type WatchlistPlan } from "@/app/lib/watchlist-plan";
import type { Stock } from "@/app/lib/types";

/**
 * The watchlist plan for ONE name, on its stock page (Dec 2026: moved here
 * from the old Watchlist page, which left the sidebar). Why we would own it,
 * what would make us drop it, the target buy price, and when / by whom / at
 * what price it was added. Every field is optional and typed in; nothing is
 * filled in automatically. Saves that one stock's `watch` object through the
 * existing `updateStockFields` path — the same field the old page and the
 * Ideas "Target buy" column write and the watchlist alert reads.
 */

const BTN = "inline-flex h-9 items-center rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover";
const INPUT = "h-9 w-full rounded-control border border-line bg-surface px-2.5 text-[13.5px] text-ink";
const LABEL = "flex flex-col gap-1 text-[12.5px] text-ink-3";
const AREA = "rounded-control border border-line bg-surface p-2.5 text-[13.5px] leading-relaxed text-ink";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const num = (s: string) => {
  const v = parseFloat(s.replace(/[$,]/g, ""));
  return Number.isFinite(v) && v > 0 ? v : undefined;
};

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink-3">{label}</span>
      <span className="text-[14px] tabular-nums text-ink">{value}</span>
    </div>
  );
}

export function WatchPlanCard({ stock }: { stock: Stock }) {
  const { stocks, updateStockFields } = useStocks();
  const plan: WatchlistPlan = stock.watch ?? {};
  const price = typeof stock.price === "number" && stock.price > 0 ? stock.price : null;
  const names = useMemo(() => addedByOptions(stocks), [stocks]);
  const [editing, setEditing] = useState(false);
  const [thesis, setThesis] = useState("");
  const [breakers, setBreakers] = useState("");
  const [target, setTarget] = useState("");
  const [addedOn, setAddedOn] = useState("");
  const [priceAtAdd, setPriceAtAdd] = useState("");
  const [addedBy, setAddedBy] = useState("");

  const open = () => {
    setThesis(plan.thesis ?? "");
    setBreakers(plan.breakers ?? "");
    setTarget(plan.targetBuyPrice != null ? String(plan.targetBuyPrice) : "");
    setAddedOn(plan.addedOn ?? "");
    setPriceAtAdd(plan.priceAtAdd != null ? String(plan.priceAtAdd) : "");
    setAddedBy(plan.addedBy ?? "");
    setEditing(true);
  };
  const save = () => {
    const next: WatchlistPlan = {};
    if (thesis.trim()) next.thesis = thesis.trim();
    if (breakers.trim()) next.breakers = breakers.trim();
    if (num(target) != null) next.targetBuyPrice = num(target);
    if (/^\d{4}-\d{2}-\d{2}$/.test(addedOn)) next.addedOn = addedOn;
    if (num(priceAtAdd) != null) next.priceAtAdd = num(priceAtAdd);
    if (addedBy.trim()) next.addedBy = addedBy.trim();
    updateStockFields(stock.ticker, { watch: next });
    setEditing(false);
  };

  const gap = plan.targetBuyPrice != null && price != null ? ((price - plan.targetBuyPrice) / plan.targetBuyPrice) * 100 : null;
  const sinceAdd = plan.priceAtAdd != null && price != null ? ((price - plan.priceAtAdd) / plan.priceAtAdd) * 100 : null;
  const empty = !plan.thesis && !plan.breakers && plan.targetBuyPrice == null && !plan.addedOn;
  const listId = `watch-added-by-${stock.ticker}`;

  return (
    <div className="mb-4 rounded-card border border-line bg-surface">
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <span className="text-[12.5px] font-semibold uppercase tracking-[0.14em] text-accent">Watchlist plan</span>
        {!editing && <button type="button" onClick={open} className={`${BTN} ml-auto`}>{empty ? "Add plan" : "Edit"}</button>}
      </div>

      {!editing && (
        empty ? (
          <p className="px-4 py-3 text-[13.5px] text-ink-3">No plan written yet.</p>
        ) : (
          <div className="grid gap-4 px-4 py-3.5 md:grid-cols-2">
            <div className="flex flex-col gap-1">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink-3">Why we would own it</span>
              <p className="whitespace-pre-line text-[14px] leading-relaxed text-ink">{plan.thesis || "—"}</p>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink-3">What would make us drop it</span>
              <p className="whitespace-pre-line text-[14px] leading-relaxed text-ink">{plan.breakers || "—"}</p>
            </div>
            <div className="grid grid-cols-2 gap-4 md:col-span-2 md:grid-cols-4">
              <Fact label="Target buy price" value={plan.targetBuyPrice != null ? `${plan.targetBuyPrice.toFixed(2)}${gap != null ? (gap <= 0 ? " · at or below" : ` · ${gap.toFixed(0)}% above`) : ""}` : "—"} />
              <Fact label="Date added" value={plan.addedOn ?? "—"} />
              <Fact label="Price when added" value={plan.priceAtAdd != null ? `${plan.priceAtAdd.toFixed(2)}${sinceAdd != null ? ` · ${sinceAdd >= 0 ? "+" : ""}${sinceAdd.toFixed(1)}% since` : ""}` : "—"} />
              <Fact label="Added by" value={plan.addedBy || "—"} />
            </div>
          </div>
        )
      )}

      {editing && (
        <div className="grid gap-3 px-4 py-3.5 md:grid-cols-2">
          <label className={LABEL}>
            Why we would own it (a few reasons)
            <textarea value={thesis} onChange={(e) => setThesis(e.target.value)} rows={4} className={AREA} />
          </label>
          <label className={LABEL}>
            What would make us drop it
            <textarea value={breakers} onChange={(e) => setBreakers(e.target.value)} rows={4} className={AREA} />
          </label>
          <div className="grid grid-cols-2 gap-3 md:col-span-2 md:grid-cols-4">
            <label className={LABEL}>
              Target buy price
              <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder={price != null ? `now ${price.toFixed(2)}` : ""} className={INPUT} />
            </label>
            <label className={LABEL}>
              Date added
              <input type="date" value={addedOn} onChange={(e) => setAddedOn(e.target.value)} className={INPUT} />
            </label>
            <label className={LABEL}>
              Price when added
              <input inputMode="decimal" value={priceAtAdd} onChange={(e) => setPriceAtAdd(e.target.value)} className={INPUT} />
            </label>
            <label className={LABEL}>
              Added by
              <input list={listId} value={addedBy} onChange={(e) => setAddedBy(e.target.value)} className={INPUT} />
              <datalist id={listId}>{names.map((n) => <option key={n} value={n} />)}</datalist>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2 md:col-span-2">
            <button type="button" onClick={save} className={`${BTN} !border-accent !bg-accent`}><span className="text-white">Save</span></button>
            <button type="button" onClick={() => setEditing(false)} className={BTN}>Cancel</button>
            {price != null && (
              <button type="button" onClick={() => { setAddedOn(today()); setPriceAtAdd(String(price)); }} className={BTN}>
                Added today at {price.toFixed(2)}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
