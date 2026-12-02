"use client";

/**
 * Support / resistance / target levels as a TABLE (Dec 2026): one level per
 * row, with its type as a tag, the number in bold, what the level is, and
 * whose it is. Replaces the run-on paragraphs on Market Brief and the
 * Strategists detail. Display only; the order of the rows is the caller's.
 */

import React from "react";

export type LevelRow = {
  /** Shown in a first column when any row has one (e.g. "S&P 500", "IWM"). */
  instrument?: string;
  kind: "support" | "resistance" | "target" | "other" | string;
  value: string;
  note?: string;
  who?: string;
  /** Already formatted for display. */
  date?: string;
};

const TAG: Record<string, { label: string; cls: string }> = {
  resistance: { label: "Resistance", cls: "border-neg/30 bg-neg-soft text-neg" },
  support: { label: "Support", cls: "border-pos/30 bg-pos-soft text-pos" },
  target: { label: "Target", cls: "border-accent/40 bg-accent/10 text-accent" },
};
const OTHER = { label: "Level", cls: "border-line bg-surface-2 text-ink-2" };

const TD = "border-b border-line-soft px-3 py-2 align-top text-[14px] last:pr-0 first:pl-0";

export function LevelTable({ rows }: { rows: LevelRow[] }) {
  const hasInstrument = rows.some((r) => r.instrument);
  const hasWho = rows.some((r) => r.who || r.date);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <tbody>
          {rows.map((r, i) => {
            const tag = TAG[r.kind] ?? OTHER;
            return (
              <tr key={`${r.instrument ?? ""}-${r.kind}-${r.value}-${i}`} className="last:[&>td]:border-b-0">
                {hasInstrument && <td className={`${TD} w-[110px] whitespace-nowrap font-semibold text-ink`}>{r.instrument ?? ""}</td>}
                <td className={`${TD} w-[104px]`}><span className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px] font-semibold ${tag.cls}`}>{tag.label}</span></td>
                <td className={`${TD} w-[150px] whitespace-nowrap text-[15px] font-semibold tabular-nums text-ink`}>{r.value}</td>
                <td className={`${TD} text-ink-2`}>{r.note || <span className="text-ink-3">—</span>}</td>
                {hasWho && <td className={`${TD} w-[190px] whitespace-nowrap text-right text-[13px] text-ink-3`}>{[r.who, r.date].filter(Boolean).join(" · ")}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
