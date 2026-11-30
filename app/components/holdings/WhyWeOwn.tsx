"use client";

/**
 * "Why we own it" — for one holding: the plain-language points, the data on
 * file behind each (sub-points, one click), and the key risks. Read, draft
 * from what is on file, draft from the reports, edit, approve, and see earlier
 * versions. Used on Holdings and in the Snapshot pop-up.
 *
 * The points and the thesis are one thing seen two ways: a point drafted from
 * the thesis stays linked to its pillar, and that pillar's signed status and
 * measures appear among its sub-points. Sub-points are facts copied from what
 * is on file, each with its source and date; a point with nothing behind it
 * says so. Saves ONE holding through POST /api/why-we-own; the thesis and
 * every other store are only read.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { draftFromOnFile, whyKey, type WhyEntry, type WhyPoint, type WhyRisk, type WhySource, type WhyStore, type WhySupport } from "@/app/lib/why-we-own";
import { liveSupport, pointsFromLines, risksFromLines, withFacts, type WhyFact } from "@/app/lib/why-facts";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { Explain } from "@/app/components/Explain";

const BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";

type ThesisOnFile = { why?: string; pillars?: unknown[]; killConditions?: unknown[] };
type PagerOnFile = { whyWeOwn?: string[]; headline?: string; risks?: string[] };
type OnFile = { theses: Record<string, ThesisOnFile>; pagers: Record<string, PagerOnFile> };
type Draft = { points: WhyPoint[]; risks: WhyRisk[] };
type SaveInput = { points: WhyPoint[]; risks: WhyRisk[]; status: "draft" | "approved"; source: WhySource; approvedBy?: string };

export type WhyStoreHook = {
  store: WhyStore | null;
  onFile: OnFile;
  /** Facts on file per holding (undefined = not loaded yet). Loaded when a holding's panel opens. */
  facts: Record<string, WhyFact[] | undefined>;
  loadFacts: (symbol: string) => void;
  /** One model call on the watcher key; returns a draft or the reason there is none. Saves nothing. */
  draftFromReports: (symbol: string) => Promise<{ draft?: Draft; dropped?: number; error?: string }>;
  save: (symbol: string, input: SaveInput) => Promise<string | null>;
};

/** Loads the points store plus the theses and one-pagers a first draft is written from. */
export function useWhyStore(): WhyStoreHook {
  const [store, setStore] = useState<WhyStore | null>(null);
  const [onFile, setOnFile] = useState<OnFile>({ theses: {}, pagers: {} });
  const [facts, setFacts] = useState<Record<string, WhyFact[] | undefined>>({});
  const asked = useRef<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    fetch("/api/why-we-own").then((r) => (r.ok ? r.json() : null)).then((d: WhyStore | null) => alive && setStore(d && d.entries ? d : { entries: {} })).catch(() => alive && setStore({ entries: {} }));
    Promise.all([
      fetch("/api/kv/position-theses").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/fund-one-pagers").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([t, p]) => alive && setOnFile({ theses: t?.theses ?? {}, pagers: p?.pagers ?? {} }));
    return () => {
      alive = false;
    };
  }, []);
  const loadFacts = useCallback((symbol: string) => {
    const k = whyKey(symbol);
    if (asked.current.has(k)) return;
    asked.current.add(k);
    fetch(`/api/why-we-own/facts?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { facts?: WhyFact[] } | null) => setFacts((f) => ({ ...f, [k]: Array.isArray(d?.facts) ? d!.facts! : [] })))
      .catch(() => setFacts((f) => ({ ...f, [k]: [] })));
  }, []);
  const draftFromReports = useCallback(async (symbol: string) => {
    try {
      const r = await fetch("/api/why-we-own/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol }) });
      const d = (await r.json().catch(() => null)) as { ok?: boolean; points?: WhyPoint[]; risks?: WhyRisk[]; dropped?: number; error?: string } | null;
      if (!r.ok || !d?.ok || !d.points?.length) return { error: d?.error ?? "The draft could not be written." };
      return { draft: { points: d.points, risks: d.risks ?? [] }, dropped: d.dropped ?? 0 };
    } catch {
      return { error: "The draft could not be written." };
    }
  }, []);
  const save = useCallback(async (symbol: string, input: SaveInput) => {
    try {
      const r = await fetch("/api/why-we-own", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol, ...input }) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.entry) return d?.error ?? "Could not save.";
      setStore((s) => ({ ...(s ?? { entries: {} }), entries: { ...(s?.entries ?? {}), [whyKey(symbol)]: d.entry as WhyEntry } }));
      return null;
    } catch {
      return "Could not save.";
    }
  }, []);
  return { store, onFile, facts, loadFacts, draftFromReports, save };
}

const lookup = <T,>(map: Record<string, T>, symbol: string): T | undefined => map[whyKey(symbol)] ?? map[symbol] ?? map[symbol.toUpperCase()] ?? map[symbol.replace(/-T$/i, "").toUpperCase()];
const day = (iso?: string) => (iso ? iso.slice(0, 10) : "");
/** "Nov 28", with the year when it is not this year. */
function shortDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getUTCFullYear() !== new Date().getUTCFullYear() ? { year: "numeric" } : {}), timeZone: "UTC" });
}

/** The data behind one point or risk: each fact with its source and date. */
function Support({ items, loading }: { items: WhySupport[]; loading: boolean }) {
  if (!items.length) return <div className="pl-1 text-[12.5px] text-ink-3">{loading ? "Loading the data on file…" : "No data on file yet."}</div>;
  return (
    <ul className="space-y-0.5 pl-1">
      {items.map((s, i) => (
        <li key={i} className="text-[12.5px] leading-snug text-ink-2">
          <span className="text-ink-3">· </span>
          {s.text} <span className="text-ink-3">({s.source}{s.asOf ? `, ${shortDate(s.asOf)}` : ""})</span>
        </li>
      ))}
    </ul>
  );
}

export function WhyPanel({ symbol, why, fullHref, fullLabel }: { symbol: string; why: WhyStoreHook; fullHref?: string; fullLabel?: string }) {
  const key = whyKey(symbol);
  const entry = why.store ? lookup(why.store.entries, symbol) : undefined;
  const facts = why.facts[key];
  const [showData, toggleData] = usePersistedOpen(`why.support.${key}`, false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [riskText, setRiskText] = useState("");
  const [working, setWorking] = useState<Draft>({ points: [], risks: [] });
  const [source, setSource] = useState<WhySource>("written by hand");
  const [by, setBy] = useState("");
  const [busy, setBusy] = useState<"" | "saving" | "drafting">("");
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const { loadFacts } = why;
  useEffect(() => {
    loadFacts(symbol);
  }, [loadFacts, symbol]);

  const startEdit = (d: Draft, src: WhySource) => {
    setWorking(d);
    setText(d.points.map((p) => p.text).join("\n"));
    setRiskText(d.risks.map((r) => r.text).join("\n"));
    setSource(src);
    setErr(null);
    setEditing(true);
  };
  const onFileDraft = draftFromOnFile(lookup(why.onFile.theses, symbol), lookup(why.onFile.pagers, symbol));
  const startFromOnFile = () => {
    if (!onFileDraft) return;
    setNote(null);
    startEdit(facts ? withFacts(onFileDraft, facts) : { points: onFileDraft.points, risks: onFileDraft.risks }, onFileDraft.source);
  };
  const draftFromReports = async () => {
    setBusy("drafting");
    setErr(null);
    setNote(null);
    const res = await why.draftFromReports(symbol);
    setBusy("");
    if (!res.draft) {
      setErr(res.error ?? "The draft could not be written.");
      return;
    }
    setNote(`Drafted from the reports and data on file${res.dropped ? `; ${res.dropped} ${res.dropped === 1 ? "line was" : "lines were"} left out because nothing on file backed ${res.dropped === 1 ? "it" : "them"}` : ""}. Nothing is saved until you save.`);
    startEdit(res.draft, "from the reports");
  };
  const submit = async (status: "draft" | "approved") => {
    setBusy("saving");
    const points = pointsFromLines(text.split("\n"), working.points, facts);
    const risks = risksFromLines(riskText.split("\n"), working.risks);
    const e = await why.save(symbol, { points, risks, status, source, approvedBy: by || undefined });
    setBusy("");
    setErr(e);
    if (!e) {
      setEditing(false);
      setNote(null);
    }
  };

  if (!why.store) return <p className="text-[13.5px] text-ink-3">Loading…</p>;
  const risks = entry?.risks ?? [];
  const explain = (
    <Explain prefKey="explain.why.panel" label="Where the data behind each point comes from">
      <p className="text-[12.5px]">Each point is a plain-language reason. The lines under it are facts already on file for this holding, copied with their source and date: analyst reports (RBC, J.P. Morgan, Morningstar), FactSet figures and estimates, FactSet alerts (results, guidance, news), the thesis (a pillar&apos;s signed status and its measures) and, for a fund, its one-pager and Morningstar data. A point drafted from the thesis stays tied to its pillar. Where nothing on file matches a point it reads &ldquo;No data on file yet&rdquo;; no figure is ever filled in. A figure refreshes when its source does; a line whose source is gone stays as it was saved, with its date.</p>
      <p className="mt-1 text-[12.5px]">&ldquo;Draft from the reports&rdquo; makes one AI call that is shown only these facts and must name the facts behind every line; a line it cannot back is left out. It is a draft until a person approves it.</p>
    </Explain>
  );

  return (
    <div className="flex flex-col gap-2">
      {note && <p className="text-[12.5px] text-ink-2">{note}</p>}
      {editing ? (
        <>
          <label className="text-[12.5px] text-ink-3">Why we own it: one point per line, up to five. Plain language.</label>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className="w-full rounded-control border border-line bg-surface p-2.5 text-[14px] text-ink" />
          <label className="text-[12.5px] text-ink-3">Key risks: one per line, two or three.</label>
          <textarea value={riskText} onChange={(e) => setRiskText(e.target.value)} rows={3} className="w-full rounded-control border border-line bg-surface p-2.5 text-[14px] text-ink" />
          <p className="text-[12.5px] text-ink-3">A line left as it is keeps the data behind it. A new or reworded line is matched to the data on file when you save.</p>
          <div className="flex flex-wrap items-center gap-2">
            <input value={by} onChange={(e) => setBy(e.target.value)} placeholder="Approved by (name)" className="h-8 w-[180px] rounded-control border border-line bg-surface px-2 text-[13px] text-ink" />
            <button type="button" className={BTN_P} disabled={Boolean(busy)} onClick={() => void submit("approved")}>Approve</button>
            <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => void submit("draft")}>Save as draft</button>
            <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => { setEditing(false); setNote(null); }}>Cancel</button>
            {err && <span className="text-[13px] text-neg">{err}</span>}
          </div>
        </>
      ) : entry ? (
        <>
          <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-snug text-ink">
            {entry.points.map((p, i) => (
              <li key={i}>
                {p.text}
                {showData && <div className="mt-1"><Support items={liveSupport(p, facts)} loading={facts === undefined} /></div>}
              </li>
            ))}
          </ul>
          <div>
            <div className="text-[12.5px] font-semibold uppercase tracking-wide text-ink-3">Key risks</div>
            {risks.length ? (
              <ul className="mt-1 list-disc space-y-1.5 pl-5 text-[14.5px] leading-snug text-ink">
                {risks.map((r, i) => (
                  <li key={i}>
                    {r.text}
                    {showData && (r.support?.length ?? 0) > 0 && <div className="mt-1"><Support items={liveSupport({ text: r.text, support: r.support ?? [] }, null)} loading={false} /></div>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-[13.5px] text-ink-3">None written yet.</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-3">
            {entry.status === "approved" ? <span className="font-semibold text-pos">Approved{entry.approvedBy ? ` by ${entry.approvedBy}` : ""} {day(entry.approvedAt)}</span> : <span className="rounded-full bg-warn-soft px-2 py-0.5 font-semibold text-ink">Draft: needs review</span>}
            <span>{entry.source} · updated {day(entry.updatedAt)}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN} onClick={toggleData} aria-expanded={showData}>{showData ? "Hide" : "Show"} the data behind each point</button>
            <button type="button" className={BTN} onClick={() => startEdit({ points: entry.points, risks }, entry.source)}>Edit</button>
            {entry.status !== "approved" && <button type="button" className={BTN_P} onClick={() => startEdit({ points: entry.points, risks }, entry.source)}>Review and approve</button>}
            <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => void draftFromReports()}>{busy === "drafting" ? "Drafting…" : "Draft from the reports"}</button>
            {(entry.history?.length ?? 0) > 0 && <button type="button" className={BTN} onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide" : "Show"} earlier versions ({entry.history!.length})</button>}
            {fullHref && <Link href={fullHref} className={BTN}>{fullLabel ?? "Open the full page"}</Link>}
          </div>
          {err && <p className="text-[13px] text-neg">{err}</p>}
          {showHistory && (
            <div className="flex flex-col gap-2 border-t border-line-soft pt-2">
              {[...(entry.history ?? [])].reverse().map((v, i) => (
                <div key={i} className="text-[13px] text-ink-2">
                  <div className="text-[12px] text-ink-3">{day(v.updatedAt)} · {v.status === "approved" ? "approved" : "draft"} · {v.source}</div>
                  <ul className="list-disc pl-5">{v.points.map((p, j) => <li key={j}>{p.text}</li>)}</ul>
                </div>
              ))}
            </div>
          )}
          {explain}
        </>
      ) : (
        <>
          <p className="text-[14px] text-ink-2">Not written yet.</p>
          <div className="flex flex-wrap gap-2">
            {onFileDraft && <button type="button" className={BTN_P} onClick={startFromOnFile}>Start {onFileDraft.source === "from one-pager" ? "from the one-pager" : "from the thesis on file"}</button>}
            <button type="button" className={onFileDraft ? BTN : BTN_P} disabled={Boolean(busy)} onClick={() => void draftFromReports()}>{busy === "drafting" ? "Drafting…" : "Draft from the reports"}</button>
            <button type="button" className={BTN} onClick={() => startEdit({ points: [], risks: [] }, "written by hand")}>Write it by hand</button>
            {fullHref && <Link href={fullHref} className={BTN}>{fullLabel ?? "Open the full page"}</Link>}
          </div>
          {err && <p className="text-[13px] text-neg">{err}</p>}
          {explain}
        </>
      )}
    </div>
  );
}

/** Click-to-open pop-up (never hover). */
export function WhyPopup({ symbol, name, why, onClose }: { symbol: string; name: string; why: WhyStoreHook; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Why we own ${name}`}>
      <div className="max-h-[85vh] w-full max-w-[620px] overflow-y-auto rounded-[12px] bg-surface p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <div className="text-[12px] font-semibold uppercase tracking-wide text-ink-3">Why we own it</div>
            <div className="text-[19px] font-bold leading-tight text-ink">{name} <span className="text-[14px] font-medium text-ink-3">{symbol}</span></div>
          </div>
          <button type="button" onClick={onClose} className={BTN} aria-label="Close">Close</button>
        </div>
        <WhyPanel symbol={symbol} why={why} fullHref={`/stock/${encodeURIComponent(symbol.toLowerCase())}`} fullLabel="Open the stock / fund page" />
      </div>
    </div>
  );
}
