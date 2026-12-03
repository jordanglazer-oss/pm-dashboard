"use client";

/**
 * Inbox › "Reports filed" (Dec 2026): the strategist, outlook and thematic
 * reports most recently filed, each with where it sits now and the SAME
 * move / edit title / remove controls as its detail on Strategists
 * (ReportManage → POST /api/strategist-reports/manage, one report at a time,
 * a second click to confirm). Here because the Inbox is where a report comes
 * in, so it is where a wrong placement is noticed. Reads the three report
 * lists read-only; the Fundstrat daily notes are left out (they cannot move).
 */

import React, { useCallback, useEffect, useState } from "react";
import type { StrategistReport } from "@/app/lib/strategist-reports";
import { authorOf, placeOf, places } from "@/app/lib/strategist-sources";
import { ReportManage } from "@/app/components/strategists/ReportManage";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { fmtAsOf } from "@/app/components/redesign/ui";

const SHOWN = 8;
const firmLabel = (r: StrategistReport) => (r.firm === "Other" ? r.firmName || "Other" : r.firm === "JPM" ? "J.P. Morgan" : r.firm);

export function FiledReports({ tick = 0 }: { tick?: number }) {
  const [reports, setReports] = useState<StrategistReport[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [own, setOwn] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [open, toggle] = usePersistedOpen("inbox.filedReports", true);
  const [all, toggleAll] = usePersistedOpen("inbox.filedReports.all", false);

  useEffect(() => {
    let alive = true;
    const get = (q: string) =>
      fetch(`/api/strategist-reports${q}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d) => ((d as { reports?: StrategistReport[] })?.reports ?? []) as StrategistReport[]);
    Promise.all([get(""), get("?kind=outlook"), get("?kind=thematic")])
      .then((lists) => {
        if (!alive) return;
        const rows = lists.flat().filter((r) => r.source !== "note").sort((a, b) => (b.receivedAt || "").localeCompare(a.receivedAt || ""));
        setReports(rows);
        setFailed(false);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [tick, own]);

  const [notice, setNotice] = useState<string | null>(null);
  const done = useCallback((note?: string) => { setEditing(null); setNotice(note ?? "Done."); setOwn((n) => n + 1); }, []);
  const label = (r: StrategistReport) => places().find((p) => p.id === placeOf(r))?.label ?? "Other reports";
  const rows = reports ?? [];
  const shown = all ? rows : rows.slice(0, SHOWN);

  return (
    <section className="panel">
      <div className={`panel-h ${open ? "" : "!border-b-0"}`}>
        <button type="button" onClick={toggle} aria-expanded={open} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left">
          <span className="t">Reports filed</span>
          <span className="m">move, rename or remove one</span>
        </button>
        <button type="button" onClick={toggle} className="ml-auto shrink-0 text-[13px] font-medium text-ink-2 underline">{open ? "Hide" : "Show"}</button>
      </div>
      {open && (
        failed ? <p className="px-3.5 py-3 text-[13px] text-neg">The reports could not be loaded.</p> : !reports ? <p className="px-3.5 py-3 text-[13px] text-ink-3">Loading…</p> : !rows.length ? <p className="px-3.5 py-3 text-[13px] text-ink-3">No strategist, outlook or thematic reports on file yet.</p> : (
          <div className="px-3.5 py-1">
            {notice && <p className="border-b border-line-soft py-2 text-[13px] text-ink-2">{notice}</p>}
            {shown.map((r) => (
              <div key={r.id} className="border-b border-line-soft py-2.5 last:border-b-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 basis-[320px] break-words text-[14px] text-ink">
                    <span className="font-semibold">{r.title}</span>
                    <span className="text-ink-3"> · {[authorOf(r) ?? "Author not stated", firmLabel(r), `filed ${fmtAsOf((r.receivedAt || r.date).slice(0, 10))}`].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="text-[13px] text-ink-2">In: <span className="font-semibold text-ink">{label(r)}</span></span>
                  {!r.summary && <span className="text-[13px] text-neg">no summary</span>}
                  <button type="button" onClick={() => setEditing(editing === r.id ? null : r.id)} className="text-[13.5px] font-semibold text-accent underline">{editing === r.id ? "Close" : "Change"}</button>
                </div>
                {editing === r.id && <div className="mt-2"><ReportManage r={r} onDone={done} /></div>}
              </div>
            ))}
            {rows.length > SHOWN && (
              <div className="py-2">
                <button type="button" onClick={toggleAll} className="text-[13.5px] font-semibold text-accent underline">{all ? `Show the newest ${SHOWN}` : `Show all ${rows.length}`}</button>
              </div>
            )}
          </div>
        )
      )}
    </section>
  );
}
