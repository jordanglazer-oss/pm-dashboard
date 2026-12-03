"use client";

/**
 * Strategists (Nov 26 2026 team session). One card per source, in two groups
 * — Strategists and Technicals — from the ONE list in
 * app/lib/strategist-sources.ts (adding a source there needs no change here).
 *
 * Each card: name, firm, stance (Positive / Neutral / Negative, read from the
 * report's own wording or set by hand), 3–4 bullets, the date of the latest
 * update, and the full summary + earlier reports behind one persisted expand.
 * A source with nothing on file says "no report yet" or "source pending".
 * Reports that match no configured source are listed under "Other reports on
 * file", and the full table of everything on file stays under "All reports".
 *
 * Everything shown is the STRATEGIST'S view — never ours. Reads
 * /api/strategist-reports and /api/fundstrat-view (read-only). The only write
 * is a hand-set stance (POST /api/strategist-stance, one id at a time).
 */

import { LevelTable } from "@/app/components/LevelTable";
import { StrategyReportUpload } from "@/app/components/intake/ReportUpload";
import { Currency } from "@/app/components/monitors/Monitors";
import React, { useEffect, useMemo, useState } from "react";
import type { ReportKind, ReportRank, StrategistReport } from "@/app/lib/strategist-reports";
import type { FundstratView, StrategistView } from "@/app/api/fundstrat-view/route";
import {
  GROUP_LABEL,
  REGION_LABEL,
  STRATEGIST_SOURCES,
  fundstratKey,
  placeOf,
  places,
  reportsFor,
  resolveStance,
  stanceTextOf,
  unmatchedReports,
  type SourceGroup,
  type SourceRegion,
  type Stance,
  type StanceOverrides,
  type StrategistSource,
} from "@/app/lib/strategist-sources";
import { useStocks } from "@/app/lib/StockContext";
import { Explain } from "@/app/components/Explain";
import { useGet } from "@/app/components/redesign/data";
import { Bullets, Card, Empty, fmtAsOf, Loading, More, Page, Table, Tag, TD } from "@/app/components/redesign/ui";

const KIND_LABEL: Record<ReportKind, string> = { strategy: "Strategy", technical: "Technical", fx: "Currency", outlook: "Year-ahead outlook", thematic: "Thematic outlook" };
type Filter = "all" | ReportKind;
const STANCES: Stance[] = ["Positive", "Neutral", "Negative"];

const firmLabel = (r: StrategistReport) => (r.firm === "Other" ? r.firmName || "Other" : r.firm === "JPM" ? "J.P. Morgan" : r.firm);
const LINK = "text-[14px] font-semibold text-accent underline";

const ORDINAL = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** A ranked list as the report prints it (SIA's Asset Class Rank): place, name, and the move in rank. */
function RankTable({ ranks, title, date }: { ranks: ReportRank[]; title?: string; date?: string }) {
  return (
    <div className="w-full max-w-[460px]">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <span className="text-[14px] font-bold text-ink">{title || "Ranking"}</span>
        {date && <span className="text-[13px] text-ink-3">{fmtAsOf(date)}</span>}
      </div>
      <table className="w-full border-collapse text-[14.5px]">
        <thead>
          <tr className="bg-ink text-[11.5px] uppercase tracking-wide">
            <th className="px-3 py-1.5 text-left font-semibold"><span className="text-white">Rank</span></th>
            <th className="px-3 py-1.5 text-left font-semibold"><span className="text-white">Asset class</span></th>
            <th className="px-3 py-1.5 text-right font-semibold"><span className="text-white">Change</span></th>
          </tr>
        </thead>
        <tbody>
          {ranks.map((r) => (
            <tr key={r.rank} className="border-b border-line-soft">
              <td className="px-3 py-1.5 font-bold tabular-nums text-ink">{ORDINAL(r.rank)}</td>
              <td className="px-3 py-1.5 font-semibold text-ink">{r.name}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">
                {r.change ? <span className={r.change > 0 ? "font-semibold text-pos" : "font-semibold text-neg"}>{r.change > 0 ? `+${r.change} ▲` : `${r.change} ▼`}</span> : <span className="text-ink-3">no change</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StanceTag({ stance, byHand }: { stance: Stance | null; byHand: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Tag kind={stance === "Positive" ? "green" : stance === "Negative" ? "red" : "neutral"} title="The strategist's stance, not ours">{stance ?? "Not stated"}</Tag>
      {byHand && <span className="text-[13px] text-ink-3">set by hand</span>}
    </span>
  );
}

/** Set, change or clear the hand-set stance for one read. */
function StanceSetter({ id, current, byHand, onSaved }: { id: string; current: Stance | null; byHand: boolean; onSaved: (o: StanceOverrides) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    fetch("/api/strategist-stance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok || !d?.overrides) throw new Error(d?.error ?? "Could not save.");
        onSaved(d.overrides as StanceOverrides);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not save."))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
      <span className="font-semibold text-ink-2">Set the stance by hand:</span>
      {STANCES.map((s) => (
        <button key={s} type="button" disabled={busy} onClick={() => send({ stance: s })} className={`h-8 rounded-control border px-3 text-[13.5px] font-semibold disabled:opacity-50 ${byHand && current === s ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink-2 hover:bg-surface-hover"}`}>
          {s}
        </button>
      ))}
      {byHand && (
        <button type="button" disabled={busy} onClick={() => send({ clear: true })} className="text-[13.5px] font-semibold text-accent underline disabled:opacity-50">
          Use the report&apos;s wording
        </button>
      )}
      {error && <span className="text-neg">{error}</span>}
    </div>
  );
}

/** The complete summary of one emailed report, with its levels, currency views and original text on request. */
const SMALL_BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const SMALL_BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";

/**
 * Put a filed report right when it landed in the wrong area: move it to
 * another card or shelf, or remove it. Each needs a second click to confirm.
 * POST /api/strategist-reports/manage (that one report only); the page
 * reloads afterwards so every list shows where it now sits.
 */
function ReportManage({ r }: { r: StrategistReport }) {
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

function FullSummary({ r }: { r: StrategistReport }) {
  const [text, setText] = useState<{ id: string; body: string | null; loading: boolean } | null>(null);
  // One chart page open at a time (each is the browser's own PDF viewer).
  const [chart, setChart] = useState<number | null>(null);
  const s = r.summary;
  const loadText = () => {
    setText({ id: r.id, body: null, loading: true });
    fetch(`/api/strategist-reports?id=${encodeURIComponent(r.id)}`, { cache: "no-store" })
      .then((x) => (x.ok ? x.json() : null))
      .then((d) => setText({ id: r.id, body: d?.report?.fullText ?? null, loading: false }))
      .catch(() => setText({ id: r.id, body: null, loading: false }));
  };
  const charts = s?.charts ?? [];
  const pdf = r.pdfRef ? `/api/strategist-reports/file?id=${encodeURIComponent(r.id)}` : null;
  return (
    <div className="flex flex-col gap-4 rounded-control bg-surface-2 px-4 py-3.5">
      {charts.length > 0 && (
        <div>
          <div className="mb-1 text-[14px] font-bold text-ink">Key charts</div>
          <div className="flex flex-col gap-1.5">
            {charts.map((c) => (
              <div key={c.page} className="text-[14.5px] leading-snug text-ink-2">
                <span className="font-semibold text-ink">{c.title}</span>
                <span className="text-ink-3"> · page {c.page}</span>
                {c.takeaway ? <span> — {c.takeaway}</span> : null}
                {pdf && (
                  <>
                    {" "}
                    <button type="button" onClick={() => setChart(chart === c.page ? null : c.page)} className="text-[13.5px] font-semibold text-accent underline">{chart === c.page ? "Hide" : "Show"}</button>
                    {" · "}
                    <a href={`${pdf}#page=${c.page}`} target="_blank" rel="noreferrer" className="text-[13.5px] font-semibold !text-accent underline">Open full size</a>
                  </>
                )}
                {pdf && chart === c.page && (
                  <object key={c.page} data={`${pdf}#page=${c.page}&view=FitH&toolbar=0`} type="application/pdf" className="mt-2 h-[560px] w-full rounded-control border border-line bg-surface">
                    <a href={`${pdf}#page=${c.page}`} target="_blank" rel="noreferrer" className={LINK}>Open page {c.page} of the report</a>
                  </object>
                )}
              </div>
            ))}
          </div>
          {!pdf && <p className="mt-1 text-[13px] text-ink-3">The report file was not kept, so the pages cannot be shown here.</p>}
        </div>
      )}
      {s?.ranks?.length ? <RankTable ranks={s.ranks} title={s.ranksTitle} date={r.date} /> : null}
      {r.readPages && r.pages && r.readPages < r.pages ? <p className="text-[13px] text-ink-3">Charts read on pages 1 to {r.readPages} of {r.pages}; the remaining pages were read as text.</p> : null}
      {s?.full.length ? (
        s.full.map((sec, i) => (
          <div key={i}>
            {sec.heading && <div className="mb-1 text-[14px] font-bold text-ink">{sec.heading}</div>}
            <Bullets items={sec.points} />
          </div>
        ))
      ) : (
        <Empty>{r.source === "note" ? "A daily note: the original text is below." : r.summaryError ? `No summary: ${r.summaryError}` : "No summary on file for this report."}</Empty>
      )}
      {s && s.levels.length > 0 && (
        <div>
          <div className="mb-1 text-[14px] font-bold">Levels named in the report</div>
          <LevelTable rows={s.levels.map((l) => ({ instrument: l.instrument, kind: l.kind, value: l.value, note: l.note }))} />
        </div>
      )}
      {s && s.fx.length > 0 && (
        <div>
          <div className="mb-1 text-[14px] font-bold">Currency views</div>
          <Bullets items={s.fx.map((f) => <><span className="font-semibold">{f.pair}</span> · {f.view}{f.forecast ? ` · ${f.forecast}` : ""}{f.horizon ? ` (${f.horizon})` : ""}</>)} />
        </div>
      )}
      {pdf && (
        <div>
          <a href={pdf} target="_blank" rel="noreferrer" className={LINK}>
            Open the full PDF{r.pages ? ` (${r.pages} pages)` : ""}
          </a>
        </div>
      )}
      <div>
        {text?.id === r.id && text.loading ? (
          <Loading what="Loading the original text" />
        ) : text?.id === r.id && text.body ? (
          <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-control border border-line bg-surface p-3 text-[13px] leading-relaxed text-ink-2">{text.body}</pre>
        ) : text?.id === r.id ? (
          <Empty>The original text is not available.</Empty>
        ) : (
          r.chars > 0 ? (
            <button type="button" onClick={loadText} className={LINK}>
              Show the original report text ({r.chars.toLocaleString()} characters)
            </button>
          ) : (
            <Empty>{r.source === "image" ? "Filed from a picture: there is no text to show." : "No original text on file."}</Empty>
          )
        )}
      </div>
      {r.source !== "note" && <ReportManage r={r} />}
    </div>
  );
}

/**
 * One thematic outlook: a block of its own, titled by the name the team gave
 * the file. Headline, the main points and the stocks the report favours are on
 * the block; the full summary, every stock it names and the PDF are one click
 * away. The report's view, never ours.
 */
function ThematicBlock({ r, plain }: { r: StrategistReport; /** Any other report: the same block without the stock list. */ plain?: boolean }) {
  const [open, setOpen] = useState(false);
  const s = r.summary;
  const stocks = s?.stocks ?? [];
  const favoured = stocks.filter((x) => x.stance === "positive");
  const pdf = r.pdfRef ? `/api/strategist-reports/file?id=${encodeURIComponent(r.id)}` : null;
  const sub = [firmLabel(r), r.author, plain ? KIND_LABEL[r.kind] : null, fmtAsOf(r.date), r.pages ? `${r.pages} pages` : null].filter(Boolean).join(" · ");
  return (
    <section className="flex flex-col gap-3 rounded-card border border-line-soft bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
      <div>
        <h3 className="text-[18px] font-bold leading-tight tracking-tight text-ink">{r.title}</h3>
        <div className="text-[13px] text-ink-3">{sub}</div>
      </div>
      {s ? (
        <>
          {s.headline && <p className="text-[15px] font-semibold leading-snug text-ink">{s.headline}</p>}
          <Bullets items={s.bullets.slice(0, 5)} />
          {!plain && <div>
            <div className="mb-1 text-[12.5px] font-semibold uppercase tracking-[0.12em] text-accent">Stocks the report favours{favoured.length ? ` · ${favoured.length}` : ""}</div>
            {favoured.length ? (
              <div className="flex flex-wrap gap-1.5">
                {favoured.map((x) => (
                  <span key={x.ticker} title={`${x.name}${x.theme ? ` · ${x.theme}` : ""}${x.why ? `: ${x.why}` : ""}`} className="rounded-full border border-pos-border bg-pos-soft px-2 py-0.5 text-[12.5px] font-semibold tabular-nums text-pos">{x.ticker}</span>
                ))}
              </div>
            ) : (
              <span className="text-[13.5px] text-ink-3">None named.</span>
            )}
          </div>}
        </>
      ) : (
        <Empty>{r.summaryError ? `Filed without a summary: ${r.summaryError}` : "No summary yet."}</Empty>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" onClick={() => setOpen(true)} className={LINK}>Show the detail</button>
        {pdf && <a href={pdf} target="_blank" rel="noreferrer" className={LINK}>Open the full PDF</a>}
      </div>
      {open && (
        <DetailWindow title={r.title} sub={sub} onClose={() => setOpen(false)}>
          {stocks.length > 0 && (
            <div>
              <div className="mb-1 text-[14px] font-bold text-ink">Stocks named in the report · {stocks.length}</div>
              <table className="w-full table-fixed border-collapse text-left text-[13.5px]">
                <colgroup><col style={{ width: 84 }} /><col style={{ width: "18%" }} /><col style={{ width: 92 }} /><col style={{ width: "22%" }} /><col /></colgroup>
                <thead>
                  <tr className="text-[12.5px] text-ink-3">
                    {["Ticker", "Company", "Report says", "Theme", "Why it is named"].map((h) => <th key={h} className="border-b border-line py-1.5 pr-3 font-semibold">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {stocks.map((x) => (
                    <tr key={x.ticker} className="align-top">
                      <td className="border-b border-line-soft py-1.5 pr-3 font-semibold tabular-nums text-ink">{x.ticker}</td>
                      <td className="border-b border-line-soft py-1.5 pr-3 text-ink">{x.name}</td>
                      <td className="border-b border-line-soft py-1.5 pr-3" data-sort={x.stance === "positive" ? 3 : x.stance === "neutral" ? 2 : 1}><Tag kind={x.stance === "positive" ? "green" : x.stance === "negative" ? "red" : "neutral"}>{x.stance === "positive" ? "Positive" : x.stance === "negative" ? "Negative" : "Mentioned"}</Tag></td>
                      <td className="border-b border-line-soft py-1.5 pr-3 text-ink-2">{x.theme}</td>
                      <td className="border-b border-line-soft py-1.5 text-ink-2">{x.why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <FullSummary r={r} />
        </DetailWindow>
      )}
    </section>
  );
}

/** A dated list of reports; one opens at a time. */
function ReportList({ reports, overrides, showFirm }: { reports: StrategistReport[]; overrides: StanceOverrides; showFirm?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      {reports.map((r) => {
        const st = resolveStance(stanceTextOf(r), r.id, overrides);
        return (
          <div key={r.id} className="border-b border-line-soft py-2 last:border-b-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="w-[64px] shrink-0 text-[13px] text-ink-3">{fmtAsOf(r.date)}</span>
              <span className="min-w-0 flex-1 text-[14.5px]">
                {showFirm && <span className="font-semibold">{firmLabel(r)}{r.author ? ` · ${r.author}` : ""} · </span>}
                <span className={showFirm ? "" : "font-semibold"}>{r.summary?.stance ?? r.title}</span>
                {r.summary ? <span className="text-ink-3"> · {r.title}</span> : null}
              </span>
              {r.source !== "note" && <StanceTag stance={st.stance} byHand={st.byHand} />}
              <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="text-[13.5px] font-semibold text-accent underline">{open === r.id ? "Hide" : "Open"}</button>
            </div>
            {open === r.id && <div className="mt-2"><FullSummary r={r} /></div>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The detail of one source, in a window over the page: it scrolls inside
 * itself, the page behind stays where it was. Closes on Close, Escape or a
 * click outside (the same pattern as the Snapshot's "Why" pop-up).
 */
function DetailWindow({ title, sub, tag, onClose, children }: { title: string; sub: string; tag?: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    // The page behind does not scroll while the window is open.
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = was;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={`${title}: the detail`}>
      <div className="flex max-h-[88vh] w-full max-w-[980px] flex-col overflow-hidden rounded-[12px] bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-line-soft px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[19px] font-bold leading-tight tracking-tight text-ink">{title}</span>
              {tag}
            </div>
            <div className="text-[13.5px] text-ink-3">{sub}</div>
          </div>
          <button type="button" onClick={onClose} className="inline-flex h-8 shrink-0 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover" aria-label="Close">Close</button>
        </div>
        <div className="flex flex-col gap-3 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

function SourceCard({ source, reports, view, overrides, onSaved }: { source: StrategistSource; reports: StrategistReport[]; view: StrategistView | null; overrides: StanceOverrides; onSaved: (o: StanceOverrides) => void }) {
  // The detail opens in a window over the page (a modal: not saved between visits).
  const [open, setOpen] = useState(false);
  const emailed = reports.filter((r) => r.source !== "note");
  const notes = reports.length - emailed.length;
  const fs = source.fundstrat && view ? view : null;
  const latest = fs ? null : (emailed[0] ?? null);
  const has = Boolean(fs || latest);

  // Their wording is shown; the three-way tag is read from the fixed view set at filing when there is one.
  const stanceText = fs ? fs.stance : (latest?.summary?.stance ?? "");
  const key = fs && source.fundstrat ? fundstratKey(source.fundstrat, fs.date) : (latest?.id ?? null);
  const st = resolveStance(fs ? fs.stance : stanceTextOf(latest), key, overrides);
  const headline = fs ? fs.headline : latest?.summary?.headline;
  const change = fs ? null : latest?.summary?.changeVsPrior;
  const bullets = fs ? fs.bullets : (latest?.summary?.bullets ?? []);
  const date = fs ? fs.date : latest?.date;
  // A report that is itself a ranked list (SIA's Asset Class Rank) is shown as that list.
  const ranks = fs ? null : latest?.summary?.ranks;
  const earlier = fs ? emailed : emailed.slice(1);

  return (
    <section className="flex flex-col gap-2 rounded-card border border-line-soft bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[19px] font-bold tracking-tight">{source.name}</span>
        <span className="text-[14px] text-ink-3">{source.firm}</span>
        {has ? <StanceTag stance={st.stance} byHand={st.byHand} /> : <Tag kind={source.pending ? "yellow" : "neutral"}>{source.pending ? "Source pending" : "No report yet"}</Tag>}
        <span className="ml-auto text-[13px] text-ink-3">{date ? fmtAsOf(date) : source.fundstrat ? "no recent note" : "no update on file"}</span>
      </div>

      {has ? (
        <>
          <div className="text-[15px] leading-snug text-ink-2">
            <span className="text-ink-3">In their words: </span>
            <span className="font-semibold capitalize text-ink">{stanceText || "no stance stated"}</span>
            {headline ? <span> — {headline}</span> : null}
          </div>
          {!fs && latest?.summary?.viewBasis ? <div className="text-[13.5px] text-ink-3">Based on: &ldquo;{latest.summary.viewBasis}&rdquo;</div> : null}
          {latest && <div className="text-[13.5px] text-ink-3">{latest.title}</div>}
          {ranks?.length ? (
            <RankTable ranks={ranks} title={latest?.summary?.ranksTitle} />
          ) : bullets.length ? (
            <Bullets items={bullets.slice(0, 4)} className="mt-1" />
          ) : (
            <Empty>{latest?.summaryError ? `No summary: ${latest.summaryError}` : "No summary on file."}</Empty>
          )}
          {change ? <p className="text-[14.5px] text-ink-2"><span className="font-semibold text-ink">Change from the prior report: </span>{change}</p> : null}
        </>
      ) : (
        <div className="text-[14.5px] text-ink-2">
          {source.pending ? <p><span className="font-semibold text-ink">Source pending:</span> {source.pending}.</p> : source.fundstrat ? <p>No note in the last 30 days.</p> : <p>No report on file yet.</p>}
          {source.subject && <p className="mt-1 text-[13.5px] text-ink-3">To file one, email it to the dashboard inbox with the subject <span className="font-semibold text-ink-2">{source.subject}</span></p>}
        </div>
      )}

      {(has || earlier.length > 0 || notes > 0) && (
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className={`self-start pt-1 ${LINK}`}>
          {`Show the detail${latest?.summary?.charts?.length ? `, ${latest.summary.charts.length} key ${latest.summary.charts.length === 1 ? "chart" : "charts"}` : ""}${earlier.length ? ` and ${earlier.length} earlier ${earlier.length === 1 ? "report" : "reports"}` : ""}`}
        </button>
      )}
      {open && (
        <DetailWindow title={source.name} sub={`${source.firm}${date ? ` · ${fmtAsOf(date)}` : ""}`} tag={has ? <StanceTag stance={st.stance} byHand={st.byHand} /> : null} onClose={() => setOpen(false)}>
          {has && (
            <div className="text-[15px] leading-snug text-ink-2">
              <span className="text-ink-3">In their words: </span>
              <span className="font-semibold capitalize text-ink">{stanceText || "no stance stated"}</span>
              {headline ? <span> — {headline}</span> : null}
              {latest && <div className="mt-0.5 text-[13.5px] text-ink-3">{latest.title}</div>}
            </div>
          )}
          {fs && (
            <div className="flex flex-col gap-2 rounded-control bg-surface-2 px-4 py-3.5">
              <Bullets items={fs.bullets} />
              {fs.watch?.length ? <p className="text-[14.5px] text-ink-2"><span className="font-semibold text-ink">Favoured: </span>{fs.watch.join(", ")}</p> : null}
              {fs.changeVsPrior ? <p className="text-[14.5px] text-ink-2"><span className="font-semibold text-ink">Change from the prior note: </span>{fs.changeVsPrior}</p> : null}
            </div>
          )}
          {latest && <FullSummary r={latest} />}
          {key && <StanceSetter id={key} current={st.stance} byHand={st.byHand} onSaved={onSaved} />}
          {earlier.length > 0 && (
            <div>
              <div className="text-[14px] font-bold text-ink">{fs ? "Reports on file" : "Earlier reports"}</div>
              <ReportList reports={earlier} overrides={overrides} />
            </div>
          )}
        </DetailWindow>
      )}
      {notes > 0 && <div className="text-[13px] text-ink-3">{notes} daily {notes === 1 ? "note" : "notes"} in the one-year archive</div>}
    </section>
  );
}

export default function StrategistsPage() {
  const { uiPrefs, setUiPref } = useStocks();
  const reports = useGet<StrategistReport[]>("/api/strategist-reports", (raw) => (raw as { reports?: StrategistReport[] })?.reports ?? null);
  // Year-ahead outlooks are their own shelf (kept a year, with the whole PDF); the list above never includes one.
  const outlookReports = useGet<StrategistReport[]>("/api/strategist-reports?kind=outlook", (raw) => (raw as { reports?: StrategistReport[] })?.reports ?? null);
  const outlooks = outlookReports.data ?? [];
  // Thematic outlooks: one block per report (kept two years, with the whole PDF), newest first.
  const thematicReports = useGet<StrategistReport[]>("/api/strategist-reports?kind=thematic", (raw) => (raw as { reports?: StrategistReport[] })?.reports ?? null);
  const thematic = thematicReports.data ?? [];
  const fs = useGet<FundstratView>("/api/fundstrat-view", (raw) => (raw as { result?: FundstratView | null })?.result ?? null);
  const stored = useGet<StanceOverrides>("/api/strategist-stance");
  const [saved, setSaved] = useState<StanceOverrides | null>(null);
  // What was just saved in this tab wins over the copy loaded with the page.
  const overrides = saved ?? stored.data ?? {};
  const filter: Filter = (["strategy", "technical", "fx"] as const).find((k) => k === uiPrefs["strategists.filter"]) ?? "all";

  const all = useMemo(() => reports.data ?? [], [reports.data]);
  const { bySource, other, table } = useMemo(() => {
    const emailed = all.filter((r) => r.source !== "note");
    return {
      bySource: new Map(STRATEGIST_SOURCES.map((s) => [s.id, reportsFor(s, all)])),
      other: unmatchedReports(emailed),
      table: emailed,
    };
  }, [all]);
  const shown = filter === "all" ? table : table.filter((r) => r.kind === filter);

  const pill = (id: Filter, label: string) => (
    <button key={id} type="button" onClick={() => setUiPref("strategists.filter", id)} className={`h-9 rounded-control border px-3.5 text-[14px] font-semibold ${filter === id ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-2 hover:bg-surface-hover"}`}>{label}</button>
  );
  const cards = (list: StrategistSource[]) => (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      {list.map((s) => (
        <SourceCard key={s.id} source={s} reports={bySource.get(s.id) ?? []} view={s.fundstrat ? (fs.data?.[s.fundstrat] ?? null) : null} overrides={overrides} onSaved={setSaved} />
      ))}
    </div>
  );
  // Strategists are split by the market they write about; Technicals stay one list.
  const group = (g: SourceGroup) => {
    const inGroup = STRATEGIST_SOURCES.filter((s) => s.group === g);
    return (
      <div key={g} className="flex flex-col gap-3">
        <h2 className="px-1 text-[20px] font-bold tracking-tight text-ink">{GROUP_LABEL[g]}</h2>
        {g === "strategists"
          ? (["us", "canada"] as SourceRegion[]).map((region) => (
              <div key={region} className="flex flex-col gap-3">
                <h3 className="px-1 text-[15px] font-bold uppercase tracking-wide text-ink-3">{REGION_LABEL[region]}</h3>
                {cards(inGroup.filter((s) => s.region === region))}
              </div>
            ))
          : cards(inGroup)}
      </div>
    );
  };

  return (
    <Page title="Strategists" lede="What each strategist is saying. Their views, not ours.">
      {reports.loading && <Card><Loading what="Loading reports" /></Card>}
      <Card title="Add a report" sub="PDF · filed the same way as an emailed one">
        <StrategyReportUpload onFiled={() => window.location.reload()} />
      </Card>
      {group("strategists")}
      {group("technicals")}

      {/* Year-ahead outlooks: the same summary as any report, the whole PDF kept, on file for a year. */}
      <div className="flex flex-col gap-3">
        <h2 className="px-1 text-[20px] font-bold tracking-tight text-ink">Year-ahead outlooks</h2>
        <Card title="Outlooks on file" sub={`${outlooks.length} · kept a year, with the full PDF`}>
          {outlooks.length ? (
            <ReportList reports={outlooks} overrides={overrides} showFirm />
          ) : (
            <Empty>{outlookReports.loading ? "Loading…" : "None on file yet. Drop the PDF on the Inbox, or email it with a subject that starts \"Outlook: RBC –\" (or JPM, or Other – the firm). For Newton or Lee: \"Outlook: Fundstrat – Newton –\"."}</Empty>
          )}
        </Card>
      </div>

      {/* Thematic outlooks: each report is its own block, titled by the name its file was given. */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 px-1">
          <h2 className="text-[20px] font-bold tracking-tight text-ink">Thematic outlooks</h2>
          <span className="text-[13px] text-ink-3">{thematic.length} on file · kept two years, with the full PDF</span>
        </div>
        {thematic.length ? (
          <div className="grid items-start gap-4 lg:grid-cols-2">{thematic.map((r) => <ThematicBlock key={r.id} r={r} />)}</div>
        ) : (
          <Card><Empty>{thematicReports.loading ? "Loading…" : "None on file yet. Name the PDF \"Thematic Outlook - REPORT NAME\" and drop it on the Inbox."}</Empty></Card>
        )}
        <Explain prefKey="explain.strategists.thematic" label="How thematic outlooks work">
          <p>Name the file &ldquo;Thematic Outlook - REPORT NAME&rdquo;: the report name becomes the title of its block. Each report is read once when it is filed. The stocks it speaks of positively (a beneficiary, a favoured name, rated Outperform in the text) show on Ideas with the tag &ldquo;Thematic&rdquo; and count like one list mention per report for a year from the report&apos;s date. A stock we already hold is not added. This is the report&apos;s view, never ours, and it never feeds a score or a weight.</p>
        </Explain>
      </div>

      {/* Currency: every FX view or forecast stated in ANY report on file surfaces here on its own. */}
      <div className="flex flex-col gap-3">
        <h2 className="px-1 text-[20px] font-bold tracking-tight text-ink">Currency outlook</h2>
        <Currency onStrategists />
      </div>

      <Explain prefKey="explain.strategists.stance" label="How the stance is set" className="px-1">
        <p className="text-[13px]">For reports filed from Nov 27 2026 on, the three-way view is set when the report is read, from the author&apos;s own stated conclusion for the report&apos;s main horizon, with the phrase it rests on shown as &ldquo;Based on&rdquo;; a report with no overall conclusion reads &ldquo;Not stated&rdquo;. &ldquo;Change from the prior report&rdquo; compares it with the same source&apos;s previous report on file.</p>
        <p className="mt-1 text-[13px]">For earlier reports, Positive, Neutral or Negative is read from the report&apos;s own wording (for example &ldquo;constructive&rdquo; reads Positive, &ldquo;cautious&rdquo; reads Negative; the first such word decides). Wording that fits none shows &ldquo;Not stated&rdquo;. It is the author&apos;s view, never ours. Open a card to set the stance by hand; that is marked &ldquo;set by hand&rdquo; and can be undone. Summaries are extracted from each report by AI. Newton and Lee come from the Fundstrat daily notes; the summary covers their latest note. No economists are listed.</p>
      </Explain>

      {/* Other reports: anything worth keeping that belongs to no listed strategist, one block each. */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 px-1">
          <h2 className="text-[20px] font-bold tracking-tight text-ink">Other reports</h2>
          <span className="text-[13px] text-ink-3">{other.length} on file · not tied to a listed strategist · kept 90 days</span>
        </div>
        {other.length ? (
          <div className="grid items-start gap-4 lg:grid-cols-2">{other.map((r) => <ThematicBlock key={r.id} r={r} plain />)}</div>
        ) : (
          <Card><Empty>{reports.loading ? "Loading…" : "None on file yet. Name the file \"Strategy - Other - Firm - Title\" and drop it on the Inbox, or move a report here from its detail."}</Empty></Card>
        )}
      </div>

      <Card title="All reports" sub={`${table.length} on file · kept 90 days`} pad={false}>
        {!reports.loading && !table.length ? (
          <div className="px-5 py-4">
            <Empty>No RBC, J.P. Morgan or other reports on file yet.</Empty>
            <Bullets
              items={[
                <>Forward the report (PDF attached, or the text pasted in) to the dashboard inbox address.</>,
                <>Start the subject with what it is and who it is from: <span className="font-semibold">Strategy: RBC – …</span>, <span className="font-semibold">Technical: JPM – …</span>, <span className="font-semibold">FX: RBC – …</span>, <span className="font-semibold">Strategy: Other – BCA Research – …</span></>,
                <>It appears here within about five minutes, with a short summary and a full one. Reports are kept for 90 days.</>,
              ]}
            />
          </div>
        ) : (
          <More prefKey="strategists.allReports" label="every report on file" count={table.length}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {pill("all", "All")}
              {pill("strategy", "Strategy")}
              {pill("technical", "Technical")}
              {pill("fx", "Currency")}
            </div>
            <div className="-mx-5">
              <Table head={[{ label: "Date" }, { label: "Firm" }, { label: "Author" }, { label: "Type" }, { label: "Stance" }, { label: "In their words" }, { label: "Title" }]} minWidth={980}>
                {shown.map((r) => {
                  const st = resolveStance(stanceTextOf(r), r.id, overrides);
                  return (
                    <tr key={r.id}>
                      <td className={`${TD} whitespace-nowrap`}>{fmtAsOf(r.date)}</td>
                      <td className={`${TD} whitespace-nowrap font-semibold`}>{firmLabel(r)}</td>
                      <td className={`${TD} whitespace-nowrap`}>{r.author || "—"}</td>
                      <td className={TD}>{KIND_LABEL[r.kind]}</td>
                      <td className={`${TD} whitespace-nowrap`}><StanceTag stance={st.stance} byHand={st.byHand} /></td>
                      <td className={`${TD} max-w-[240px] text-[14.5px]`}>{r.summary?.stance ?? <span className="text-ink-3">no summary</span>}</td>
                      <td className={`${TD} max-w-[300px] text-[14px] text-ink-2`}>{r.title}</td>
                    </tr>
                  );
                })}
                {!shown.length && (
                  <tr><td colSpan={7} className={`${TD} text-ink-3`}>No reports of this type on file.</td></tr>
                )}
              </Table>
            </div>
          </More>
        )}
      </Card>
    </Page>
  );
}
