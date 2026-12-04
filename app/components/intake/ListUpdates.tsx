"use client";

/**
 * Research lists: when each was last updated (Dec 2026). One tile per list
 * with the day the dashboard last READ it (from a dropped file, an email or
 * the list's own feed; stamped by the intake in pm:research `scanDates`) and
 * the number of names on it, so nobody has to guess whether the newest version
 * went in. READ-ONLY. A list with no date on file says so; nothing is guessed.
 */

import React, { useEffect, useState } from "react";
import { RANKED_LISTS } from "@/app/lib/research-ranked";
import { listEntries, listUpdatedOn } from "@/app/lib/research-list-view";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { daysOld, fmtAsOf } from "@/app/components/redesign/ui";

const ago = (d: number | null) => (d == null ? "" : d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`);

export function ListUpdates({ tick = 0 }: { tick?: number }) {
  const [research, setResearch] = useState<Record<string, unknown> | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, toggle] = usePersistedOpen("inbox.listUpdates", true);

  useEffect(() => {
    let alive = true;
    fetch(`/api/kv/research?lite=1&t=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) { setResearch(((d as { research?: Record<string, unknown> })?.research ?? null) as Record<string, unknown> | null); setFailed(false); } })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [tick]);

  const lists = RANKED_LISTS.map((l) => ({ ...l, names: listEntries(research, l.key).length, on: listUpdatedOn(research, l.key) }));

  return (
    <section className="panel">
      <div className={`panel-h ${open ? "" : "!border-b-0"}`}>
        <button type="button" onClick={toggle} aria-expanded={open} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left">
          <span className="t">Research lists: last updated</span>
          <span className="m">the day each list was last read in</span>
        </button>
        <button type="button" onClick={toggle} className="ml-auto shrink-0 text-[13px] font-medium text-ink-2 underline">{open ? "Hide" : "Show"}</button>
      </div>
      {open && (
        failed ? <p className="px-3.5 py-3 text-[13px] text-neg">The lists could not be loaded.</p> : !research ? <p className="px-3.5 py-3 text-[13px] text-ink-3">Loading…</p> : (
          <div className="grid grid-cols-1 gap-2 px-3.5 py-3 sm:grid-cols-2 lg:grid-cols-4">
            {lists.map((l) => (
              <div key={l.key} className="min-w-0 rounded-card border border-line-soft bg-surface-2 px-3 py-2">
                <div className="break-words text-[13px] font-semibold text-ink">{l.label}</div>
                <div className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink">{l.on ? fmtAsOf(l.on) : <span className="text-[13px] font-medium text-ink-3">No date on file</span>}</div>
                <div className="text-[12.5px] text-ink-3">{[l.on ? ago(daysOld(l.on)) : "", `${l.names} name${l.names === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</div>
              </div>
            ))}
          </div>
        )
      )}
    </section>
  );
}
