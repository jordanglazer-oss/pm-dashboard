"use client";

import React, { useState } from "react";
import type { StrategistReport } from "@/app/lib/strategist-reports";
import { placeOf, places } from "@/app/lib/strategist-sources";

const SMALL_BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const SMALL_BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";

/**
 * Put a filed report right when it landed in the wrong area: move it to
 * another card or shelf, or remove it. Each needs a second click to confirm.
 * POST /api/strategist-reports/manage (that one report only); the page
 * reloads afterwards so every list shows where it now sits.
 */
export function ReportManage({ r, onDone }: { r: StrategistReport; /** Called after a change went through; the default reloads the page. */ onDone?: (note?: string) => void }) {
  const here = placeOf(r);
  const options = places().filter((p) => p.id !== here);
  const [to, setTo] = useState("");
  const [ask, setAsk] = useState<"move" | "remove" | "rename" | null>(null);
  const [title, setTitle] = useState(r.title);
  const TITLE_FIELD = "h-8 min-w-0 flex-1 basis-[280px] rounded-control border border-line bg-surface px-2 text-[13.5px] text-ink";
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const hereLabel = places().find((p) => p.id === here)?.label ?? "Other reports";
  const toLabel = options.find((p) => p.id === to)?.label ?? "";
  const send = async (payload: Record<string, string>) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/strategist-reports/manage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id, ...payload }) });
      const d = (await res.json().catch(() => null)) as { error?: string; note?: string } | null;
      if (!res.ok) setMsg({ ok: false, text: d?.error ?? "It did not go through." });
      else if (onDone) onDone(d?.note);
      else if (d?.note) setMsg({ ok: true, text: d.note });
      else window.location.reload();
    } catch {
      setMsg({ ok: false, text: "It did not go through." });
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };
  return (
    <div className="border-t border-line pt-3">
      <div className="mb-1.5 text-[13px] text-ink-3">Filed under: <span className="font-semibold text-ink-2">{hereLabel}</span></div>
      {ask === "move" ? (
        <div className="flex flex-col gap-2 text-[13.5px] text-ink">
          <span>Move this report to <span className="font-semibold">{toLabel}</span>?{to === "thematic" ? " It is read once more to list its stocks (a few cents to about 50 cents)." : ""}</span>
          <label className="flex flex-wrap items-center gap-2">
            <span className="text-ink-3">Title shown there</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className={TITLE_FIELD} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !title.trim()} onClick={() => send({ action: "move", to, title, confirm: "MOVE" })} className={SMALL_BTN_P}>{busy ? "Moving…" : "Confirm move"}</button>
            <button type="button" disabled={busy} onClick={() => setAsk(null)} className={SMALL_BTN}>Cancel</button>
          </div>
        </div>
      ) : ask === "rename" ? (
        <div className="flex flex-wrap items-center gap-2 text-[13.5px] text-ink">
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-label="Title" className={TITLE_FIELD} />
          <button type="button" disabled={busy || !title.trim() || title.trim() === r.title} onClick={() => send({ action: "rename", title, confirm: "RENAME" })} className={SMALL_BTN_P}>{busy ? "Saving…" : "Save title"}</button>
          <button type="button" disabled={busy} onClick={() => { setTitle(r.title); setAsk(null); }} className={SMALL_BTN}>Cancel</button>
        </div>
      ) : ask === "remove" ? (
        <div className="flex flex-wrap items-center gap-2 text-[13.5px] text-ink">
          <span>Remove this report, its summary and its file? The file cannot be brought back.</span>
          <button type="button" disabled={busy} onClick={() => send({ action: "remove", confirm: "REMOVE" })} className={SMALL_BTN_P}>{busy ? "Removing…" : "Confirm remove"}</button>
          <button type="button" disabled={busy} onClick={() => setAsk(null)} className={SMALL_BTN}>Cancel</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move this report to" className="h-8 max-w-full rounded-control border border-line bg-surface px-2 text-[13px] text-ink">
            <option value="">Move to…</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
          <button type="button" disabled={!to} onClick={() => setAsk("move")} className={SMALL_BTN}>Move</button>
          <button type="button" onClick={() => setAsk("rename")} className={SMALL_BTN}>Edit title</button>
          <button type="button" onClick={() => setAsk("remove")} className={SMALL_BTN}>Remove report</button>
        </div>
      )}
      {msg && (
        <p className={`mt-1.5 text-[13px] ${msg.ok ? "text-ink-2" : "text-neg"}`}>
          {msg.text}{" "}
          {msg.ok && <button type="button" onClick={() => window.location.reload()} className="font-semibold text-accent underline">Reload the page to see it</button>}
        </p>
      )}
    </div>
  );
}
