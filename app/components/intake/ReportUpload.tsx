"use client";

/**
 * Upload a report PDF from the page (Nov 2026) — the same intake the emailed
 * path uses, for testing on the preview and for a one-off without an email.
 *
 *   <StrategyReportUpload />           on Strategists: pick the type and firm, choose the PDF.
 *   <FundReportUpload code="FID5982" /> on a fund's page: preview what was read, then file it.
 *
 * A large file goes straight to Blob with a short-lived token and is deleted
 * as soon as the server has read it.
 */

import React, { useRef, useState } from "react";
import { put } from "@vercel/blob/client";

const BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";
const SEL = "h-8 rounded-control border border-line bg-surface px-2 text-[13px] text-ink";

const toDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });

/** Where the file goes: Blob when configured (any size), else inline when small enough. */
async function stage(file: File): Promise<{ blobPathname?: string; dataUrl?: string }> {
  const t = await fetch("/api/intake/token", { method: "POST" }).then((r) => r.json()).catch(() => null);
  if (t?.configured && t.pathname && t.clientToken) {
    await put(t.pathname, file, { access: "private", token: t.clientToken, contentType: "application/pdf" });
    return { blobPathname: t.pathname };
  }
  if (file.size > 3_000_000) throw new Error("This file is too large to upload here (file storage is not set up on this copy of the site).");
  return { dataUrl: await toDataUrl(file) };
}

async function send(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch("/api/intake/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const d = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!d) throw new Error(`The server did not answer (${r.status}).`);
  return d;
}

export function StrategyReportUpload({ onFiled }: { onFiled?: () => void }) {
  const [kind, setKind] = useState("Strategy");
  const [firm, setFirm] = useState("RBC");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      const where = await stage(file);
      // The title comes from the document itself; the file name helps place the series.
      const plain = file.name.replace(/\.pdf$/i, "").replace(/[_]+/g, " ");
      // A thematic outlook's block is titled by the file's own name (after "Thematic Outlook - "), whatever firm is picked.
      const subject = kind === "Thematic Outlook" ? `Thematic Outlook: ${plain.replace(/^thematic(?:\s+outlooks?)?\s*[-–—:]\s*/i, "")}` : `${kind}: ${firm} – ${plain}`;
      const d = await send({ kind: "strategy", subject, filename: file.name, ...where });
      setMsg({ ok: d.ok === true, text: String(d.message ?? d.error ?? "Done.") });
      if (d.ok === true) onFiled?.();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Upload failed." });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Report type" className={SEL} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="Strategy">Strategy</option>
          <option value="Technical">Technical</option>
          <option value="FX">Currency</option>
          <option value="Outlook">Year-ahead outlook</option>
          <option value="Thematic Outlook">Thematic outlook</option>
        </select>
        <select aria-label="Firm" className={SEL} value={firm} onChange={(e) => setFirm(e.target.value)}>
          <option value="RBC">RBC</option>
          <option value="JPM">J.P. Morgan</option>
          <option value="Other">Other</option>
        </select>
        <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" id="strategy-report-file" onChange={(e) => void onFile(e.target.files?.[0])} />
        <label htmlFor="strategy-report-file" className={busy ? `${BTN_P} pointer-events-none opacity-50` : `${BTN_P} cursor-pointer`}>{busy ? "Reading the report…" : "Choose the PDF"}</label>
        <span className="text-[12.5px] text-ink-3">About a minute for a long report.</span>
      </div>
      {msg && <p className={`text-[13.5px] ${msg.ok ? "text-ink" : "text-neg"}`}>{msg.text}</p>}
    </div>
  );
}

type FundPreview = { message?: string; mode?: string; report?: { fundName?: string; starRating?: number; medalist?: string; mer?: number; holdingsAsOf?: string; sectorsAsOf?: string; holdings?: { name: string; weight: number }[]; sectors?: { sector: string; pct: number }[]; assetMix?: { label: string; pct: number }[] }; issues?: { severity: string; what: string }[]; unresolved?: string[]; error?: string };

export function FundReportUpload({ code, onFiled }: { code: string; onFiled?: () => void }) {
  const [busy, setBusy] = useState<"" | "reading" | "filing">("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<FundPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const run = async (f: File, confirm: boolean) => {
    setBusy(confirm ? "filing" : "reading");
    setErr(null);
    try {
      const where = await stage(f);
      const d = (await send({ kind: "fund", code, filename: f.name, confirm, ...where })) as FundPreview & { ok?: boolean };
      if (d.ok !== true) {
        setErr(d.error ?? "The report could not be filed.");
        if (d.report) setPreview(d);
      } else if (confirm) {
        setDone(d.message ?? "Filed.");
        setPreview(null);
        setFile(null);
        onFiled?.();
      } else setPreview(d);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy("");
    }
  };

  const r = preview?.report;
  const wrong = (preview?.issues ?? []).some((i) => i.severity === "wrong");
  return (
    <div className="flex flex-col gap-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" id={`fund-report-${code}`} onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setDone(null); setPreview(null); void run(f, false); } if (input.current) input.current.value = ""; }} />
        <label htmlFor={`fund-report-${code}`} className={busy ? `${BTN} pointer-events-none opacity-50` : `${BTN} cursor-pointer`}>{busy === "reading" ? "Reading the report…" : "Upload the Morningstar report (PDF)"}</label>
        <span className="text-ink-3">Nothing is saved until you confirm.</span>
      </div>
      {err && <p className="text-neg">{err}</p>}
      {done && <p className="text-ink">{done} Reload the page to see it.</p>}
      {r && (
        <div className="rounded-control border border-line bg-surface-2 px-3.5 py-3">
          <div className="font-semibold text-ink">{r.fundName || code}</div>
          <div className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-ink-2">
            <span>Stars: <span className="font-semibold text-ink">{r.starRating ?? "not shown"}</span></span>
            <span>Medalist: <span className="font-semibold text-ink">{r.medalist ?? "not shown"}</span></span>
            <span>Fee (MER): <span className="font-semibold text-ink">{r.mer != null ? `${r.mer}%` : "not shown"}</span></span>
            <span>Holdings as of: <span className="font-semibold text-ink">{r.holdingsAsOf ?? "not stated"}</span></span>
            <span>Sectors as of: <span className="font-semibold text-ink">{r.sectorsAsOf ?? "not stated"}</span></span>
          </div>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            <div>
              <div className="font-semibold text-ink">Top holdings ({r.holdings?.length ?? 0})</div>
              <ul>{(r.holdings ?? []).map((h) => <li key={h.name} className="flex justify-between gap-3"><span className="truncate">{h.name}</span><span className="tabular-nums">{h.weight.toFixed(2)}%</span></li>)}</ul>
            </div>
            <div>
              <div className="font-semibold text-ink">Sectors</div>
              <ul>{(r.sectors ?? []).map((s) => <li key={s.sector} className="flex justify-between gap-3"><span>{s.sector}</span><span className="tabular-nums">{s.pct.toFixed(2)}%</span></li>)}</ul>
            </div>
            <div>
              <div className="font-semibold text-ink">Asset mix</div>
              <ul>{(r.assetMix ?? []).map((a) => <li key={a.label} className="flex justify-between gap-3"><span>{a.label}</span><span className="tabular-nums">{a.pct.toFixed(2)}%</span></li>)}</ul>
            </div>
          </div>
          {(preview?.issues?.length ?? 0) > 0 && (
            <ul className="mt-2">{preview!.issues!.map((i) => <li key={i.what} className={i.severity === "wrong" ? "font-semibold text-neg" : "text-ink"}>{i.severity === "wrong" ? "Problem: " : "Check: "}{i.what}</li>)}</ul>
          )}
          {(preview?.unresolved?.length ?? 0) > 0 && <p className="mt-1 text-ink-3">No ticker matched for: {preview!.unresolved!.join(", ")}. They are listed by name.</p>}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="button" className={BTN_P} disabled={Boolean(busy) || wrong || !file} onClick={() => file && void run(file, true)}>{busy === "filing" ? "Filing…" : "These figures match the report: file it"}</button>
            <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => { setPreview(null); setFile(null); }}>Cancel</button>
            {wrong && <span className="text-neg">Cannot be filed until the problem above is resolved.</span>}
          </div>
        </div>
      )}
    </div>
  );
}
