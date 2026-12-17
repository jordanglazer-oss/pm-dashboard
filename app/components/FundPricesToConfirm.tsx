"use client";

import { useEffect, useRef, useState } from "react";
import { Explain } from "./Explain";
import { displayTicker } from "@/app/lib/ticker";
import { typedBuys, waitingBuys, type Confirmed, type FundBuy } from "@/app/lib/fund-price-confirm";
import type { PimPortfolioState } from "@/app/lib/pim-types";

const BTN = "inline-flex h-9 items-center rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });

/** Fund buys recorded at an estimated price, and recent ones entered at a typed
 *  price that can be checked. Nothing is shown when there are none. */
export function FundPricesToConfirm({ state, busy, onChanged }: { state: PimPortfolioState; busy: boolean; onChanged: () => Promise<void> }) {
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [now] = useState(() => new Date());
  const waiting = waitingBuys(state);
  const recent = typedBuys(state, now);

  const run = async (body: Record<string, unknown>, quiet = false) => {
    setRunning(true);
    if (!quiet) setNote("");
    try {
      const res = await fetch("/api/fund-price-confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json()) as { ok?: boolean; error?: string; confirmed?: Confirmed[]; marked?: number };
      const done = out.confirmed ?? [];
      if (done.length > 0) {
        setNote(done.map((c) => `${displayTicker(c.symbol)} confirmed at ${c.nav} (price of ${dayLabel(c.navDate)}; recorded at ${c.estimate}). ${c.booksCorrected} book(s) corrected.${c.booksLeft.length ? ` Units NOT corrected in ${c.booksLeft.join(", ")}: the position changed since the trade, or was not bought only by it.` : ""}`).join(" "));
      } else if (!out.ok) { if (!quiet) setNote(out.error || "The price could not be checked."); }
      else if (!quiet) setNote(out.marked ? "On the list. It will be corrected once the price is published." : "Not published yet.");
      if (done.length > 0 || out.marked) await onChanged();
    } catch {
      if (!quiet) setNote("The price could not be checked. Try again.");
    }
    setRunning(false);
  };

  // Opening the page checks once, so a price published since is picked up.
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current || busy || waiting.length === 0) return;
    checked.current = true;
    const timer = setTimeout(() => void run({}, true), 0);
    return () => clearTimeout(timer);
  });

  if (waiting.length === 0 && recent.length === 0 && !note) return null;
  const off = running || busy;
  const id = (b: FundBuy) => `${b.symbol}|${b.day}`;
  return (
    <section className="panel" aria-label="Fund prices to confirm">
      <div className="panel-h"><span className="t">Fund prices to confirm</span></div>
      <div className="flex flex-col gap-2 p-3.5 text-[13px]">
        {waiting.map((b) => (
          <div key={id(b)} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="font-mono font-medium text-ink">{displayTicker(b.symbol)}</span>
            <span className="text-ink-2">recorded at {b.estimate} (estimate), waiting for the {dayLabel(b.day)} price</span>
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <input type="number" step="0.0001" placeholder="Price" aria-label={`Published price of ${b.symbol}`} value={typed[id(b)] ?? ""} disabled={off}
                onChange={(e) => setTyped((p) => ({ ...p, [id(b)]: e.target.value }))}
                className="h-9 w-24 rounded-control border border-line bg-surface px-2 font-mono text-[13.5px]" />
              {parseFloat(typed[id(b)] ?? "") > 0
                ? <button className={BTN} disabled={off} onClick={() => void run({ byHand: { symbol: b.symbol, day: b.day, nav: parseFloat(typed[id(b)]) } })}>Use this price</button>
                : <button className={BTN} disabled={off} onClick={() => void run({})}>{running ? "Checking…" : "Check now"}</button>}
            </span>
            {b.problem && <p className="w-full font-medium text-warn">{b.problem}</p>}
          </div>
        ))}
        {recent.map((b) => (
          <div key={id(b)} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="font-mono font-medium text-ink">{displayTicker(b.symbol)}</span>
            <span className="text-ink-2">bought {dayLabel(b.day)} at {b.estimate}, a typed price</span>
            <button className={`${BTN} ml-auto`} disabled={off} onClick={() => void run({ mark: { symbol: b.symbol, day: b.day } })}>Correct to the published price</button>
          </div>
        ))}
        {note && <p role="status" className="text-ink-2">{note}</p>}
        <Explain prefKey="explain.positioning.fundPrices" label="How this works">
          A fund&apos;s price for the trade day is published that evening or the next morning. Until then the buy is recorded at the latest price.
          When the price arrives, the amount spent stays the same and the units, average cost and trade log are corrected. Model weights do not
          change. The check runs overnight, in the morning and when this page opens. A price more than 10% away from the estimate is not applied
          on its own. A copy of the positions and trade log is kept from before each correction.
        </Explain>
      </div>
    </section>
  );
}
