"use client";

/**
 * The monthly devil's advocate write-ups (moved out of the Watchers page file
 * Dec 2 2026 so the Review page can show them too: they are read with the
 * monthly review, not as individual notifications). Same component, same
 * routes (GET / POST /api/agents/devils-advocate), same persisted toggles.
 */

import React, { useCallback, useEffect, useState } from "react";
import { displayTicker } from "@/app/lib/ticker";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { Explain } from "@/app/components/Explain";
import type { DaMonthView, DaResult, DaRunResult } from "@/app/lib/agents/devils-advocate-shared";

const BTN =
  "inline-flex h-9 items-center gap-1.5 rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";

const DA_TONE: Record<DaResult["verdict"], string> = {
  "would not buy today": "text-neg",
  "hold, would not add": "text-ink-2",
  "would buy today": "text-pos",
};

/** Monthly devil's advocate — the case against every individual holding we own
 *  (stocks and Managed Alpha funds; not Core, bonds or alternatives), for the
 *  first-Monday review. Read-only apart from "Run now / continue". */
export function DevilsAdvocateSection() {
  const [view, setView] = useState<DaMonthView | null | undefined>(undefined);
  const [open, toggle] = usePersistedOpen("monitor.advocate.open", true);
  // Each holding shows its verdict and strongest point; the rest of every write-up is one persisted click away.
  const [full, toggleFull] = usePersistedOpen("monitor.advocate.full", false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = (await fetch("/api/agents/devils-advocate").then((r) => r.json())) as DaMonthView & { error?: string };
      setView(d?.error || !d?.month ? null : d);
    } catch {
      setView(null);
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const runNow = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const d = (await fetch("/api/agents/devils-advocate", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.json())) as DaRunResult;
      const bits = [`${d.written?.length ?? 0} written`, d.pending?.length ? `${d.pending.length} still to do — press again to continue` : "all holdings done"];
      if (d.failed?.length) bits.push(`${d.failed.length} not written (${d.failed[0].reason})`);
      setMsg(d.error ?? (d.skipped && !d.written?.length ? d.skipped : bits.join(" · ")));
      await load();
    } catch {
      setMsg("Could not run.");
    } finally {
      setBusy(false);
    }
  };

  const results = view?.results ?? [];
  const total = view?.held.length ?? 0;
  const done = total - (view?.pending.length ?? 0);
  const wouldNot = results.filter((r) => r.verdict === "would not buy today").length;
  return (
    <section className="panel">
      <button className="panel-h w-full text-left" onClick={toggle}>
        <span className="t">Devil&apos;s advocate</span>
        <span className="m">
          {view ? `review ${view.reviewOn} · ${done} of ${total} done${results.length ? ` · ${wouldNot} would not buy` : ""}` : view === null ? "could not load" : "…"} · {open ? "hide" : "show"}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2.5 px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button className={BTN} disabled={busy} onClick={runNow}>
              {busy ? "Writing… (up to 2 minutes)" : done > 0 && done < total ? "Continue" : "Run now"}
            </button>
            {results.length > 0 && (
              <button className={BTN} onClick={toggleFull}>
                {full ? "Top point only" : "Show full write-ups"}
              </button>
            )}
            {msg && <span className="text-[12.5px] text-ink-2">{msg}</span>}
            {view && view.usd > 0 && <span className="text-[12px] text-ink-faint">Cost this month: ${view.usd.toFixed(2)}</span>}
          </div>
          {view && view.pending.length > 0 && results.length > 0 && <p className="text-[12.5px] text-ink-3">Still to do: {view.pending.map(displayTicker).join(", ")}</p>}
          <Explain prefKey="explain.monitor.advocate" label="How this works">
            Once a month, the strongest case against every individual stock and Managed Alpha fund we hold (not the Core ETFs, bonds or alternatives), for the first-Monday review. It argues against each position on purpose, using only what is on file and no web
            search: for a stock, the thesis, pillar statuses, FactSet alerts and analyst consensus; for a fund, our signed one-pager, its record against its category and the Manager Evaluator. It runs by itself in the evenings from{" "}
            {view?.startsOn ?? "the Wednesday before"}; a holding already written this month is not rewritten. For a name we do not own yet, generate one from that name&apos;s own page (Checks).
          </Explain>
        </div>
      )}
      {open &&
        results.map((r) => (
          <div key={r.ticker} className="border-t border-line px-3.5 py-3">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="font-mono text-[13.5px] font-semibold text-ink">{displayTicker(r.ticker)}</span>
              {r.name && <span className="text-[12.5px] text-ink-3">{r.name}</span>}
              {r.kind === "fund" && <span className="text-[12px] text-ink-3">Managed Alpha fund</span>}
              <span className={`text-[12.5px] font-semibold ${DA_TONE[r.verdict] ?? "text-ink-2"}`}>{r.verdict.charAt(0).toUpperCase() + r.verdict.slice(1)}</span>
              <span className="text-[12px] text-ink-faint">
                confidence {r.confidence} · written {r.at.slice(0, 10)}
                {r.kind === "fund" ? (!r.onFile.onePager ? " · no signed one-pager on file" : "") : !r.onFile.thesis ? " · no signed thesis on file" : ""}
                {view?.noLongerHeld.includes(r.ticker) ? " · no longer held" : ""}
              </span>
            </div>
            <ul className="mt-1.5 list-disc pl-5 text-[13px] leading-relaxed text-ink-2">
              {(full ? r.strongestCaseAgainst : r.strongestCaseAgainst.slice(0, 1)).map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
            {!full && r.strongestCaseAgainst.length > 1 && <p className="mt-1 text-[12px] text-ink-faint">+{r.strongestCaseAgainst.length - 1} more point{r.strongestCaseAgainst.length === 2 ? "" : "s"}</p>}
            {full && r.weakestPillar && (
              <p className="mt-1.5 text-[12.5px] text-ink-3">
                <span className="font-semibold text-ink-2">Weakest {r.kind === "fund" ? "point" : "pillar"}:</span> {r.weakestPillar}
              </p>
            )}
            {full && r.whatWouldChangeMind && (
              <p className="mt-1 text-[12.5px] text-ink-3">
                <span className="font-semibold text-ink-2">What would change this:</span> {r.whatWouldChangeMind}
              </p>
            )}
          </div>
        ))}
    </section>
  );
}
