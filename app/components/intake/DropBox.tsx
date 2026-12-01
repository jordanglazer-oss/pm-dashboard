"use client";

/**
 * The drop box (Dec 2026): drag any files onto it, or click to choose. Each
 * file is placed by its NAME and filed through the same intake as an email
 * (POST /api/intake/drop). A file whose name does not say where it belongs is
 * never guessed: the row asks where it goes.
 *
 * Takes PDFs, pictures (screenshots), CSV and Excel files. A large file goes
 * straight to file storage with a short-lived token and is deleted as soon as
 * the server has read it.
 */

import React, { useCallback, useRef, useState } from "react";
import { put } from "@vercel/blob/client";
import { DESTINATIONS, NAMING } from "@/app/lib/intake-destinations";
import { usePersistedOpen } from "@/app/lib/useCollapsed";

const MAX_BYTES = 30 * 1024 * 1024;
const BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";
const FIELD = "h-8 rounded-control border border-line bg-surface px-2 text-[13px] text-ink";

type Status = "working" | "choose" | "done" | "error";
type Row = { id: string; file: File; status: Status; step?: string; destination?: string; message?: string; choice?: string; ticker?: string };

const toDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });

/** Where the file goes on its way in: file storage when set up (any size), else inline when small enough. */
async function stage(file: File): Promise<{ blobPathname?: string; dataUrl?: string }> {
  const t = await fetch("/api/intake/token", { method: "POST" }).then((r) => r.json()).catch(() => null);
  if (t?.configured && t.pathname && t.clientToken) {
    await put(t.pathname, file, { access: "private", token: t.clientToken, contentType: file.type || "application/octet-stream" });
    return { blobPathname: t.pathname };
  }
  if (file.size > 3_000_000) throw new Error("This file is too large to add here (file storage is not set up on this copy of the site).");
  return { dataUrl: await toDataUrl(file) };
}

async function ask(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch("/api/intake/drop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const d = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!d) throw new Error(`The server did not answer (${r.status}).`);
  return d;
}

const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

export function DropBox({ onFiled }: { onFiled?: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [namesOpen, toggleNames] = usePersistedOpen("inbox.dropbox.names", true);
  const patch = useCallback((id: string, p: Partial<Row>) => setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...p } : r))), []);

  /** Upload one file and file it; `choice` is the person's own answer when the name could not place it. */
  const fileOne = useCallback(
    async (row: Row, choice?: { id: string; ticker?: string }) => {
      const { id, file } = row;
      try {
        if (file.size > MAX_BYTES) throw new Error("This file is over 30 MB.");
        if (!choice) {
          patch(id, { status: "working", step: "Reading the name" });
          const where = await ask({ filename: file.name });
          if (where.placed) patch(id, { destination: String(where.destination ?? "") });
          // A name that says nothing: only a PDF is worth uploading (its opening text can place it).
          else if (!isPdf(file)) return patch(id, { status: "choose", step: undefined, message: "The name does not say where this belongs." });
        }
        patch(id, { status: "working", step: "Uploading" });
        const staged = await stage(file);
        patch(id, { step: "Reading and filing" });
        const d = await ask({ filename: file.name, ...staged, ...(choice ? { choice: choice.id, ticker: choice.ticker } : {}) });
        if (d.needsChoice) return patch(id, { status: "choose", step: undefined, message: "The name does not say where this belongs." });
        patch(id, { status: d.ok === true ? "done" : "error", step: undefined, destination: String(d.destination ?? row.destination ?? ""), message: String(d.message ?? d.error ?? "Done.") });
        if (d.ok === true) onFiled?.();
      } catch (e) {
        patch(id, { status: "error", step: undefined, message: e instanceof Error ? e.message : "Could not add this file." });
      }
    },
    [patch, onFiled],
  );

  const add = useCallback(
    async (files: FileList | File[] | null) => {
      const list = Array.from(files ?? []);
      if (!list.length) return;
      const fresh: Row[] = list.map((file, i) => ({ id: `${Date.now()}-${i}-${file.name}`, file, status: "working", step: "Waiting" }));
      setRows((cur) => [...fresh, ...cur]);
      // One at a time: each is a reading by the server, and the lists are saved whole.
      for (const row of fresh) await fileOne(row);
    },
    [fileOne],
  );

  return (
    <section className="panel">
      <div className="panel-h">
        <span className="t">Add files</span>
        <span className="m">placed by file name</span>
      </div>
      <div className="px-3.5 py-3">
        <div
          role="button"
          tabIndex={0}
          aria-label="Add files: drop them here, or press Enter to choose"
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); }}
          className={`flex min-h-[132px] cursor-pointer flex-col items-center justify-center gap-1 rounded-card border-2 border-dashed px-4 py-6 text-center transition-colors ${over ? "border-accent bg-accent/10" : "border-line bg-surface-2 hover:bg-surface-hover"}`}
        >
          <span className="text-[16px] font-semibold text-ink">Drop files here</span>
          <span className="text-[13.5px] text-ink-2">or click to choose. Several at once is fine.</span>
          <span className="text-[12.5px] text-ink-3">PDFs, screenshots and pictures, CSV and Excel files</span>
        </div>
        <input ref={input} type="file" multiple className="hidden" accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.csv,.tsv,.xlsx,.xls,application/pdf,image/*,text/csv" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />

        <div className="mt-3">
          <button type="button" onClick={toggleNames} aria-expanded={namesOpen} className="text-[13.5px] font-semibold text-accent underline">
            {namesOpen ? "Hide the file names" : "How to name a file so it goes to the right place"}
          </button>
          {namesOpen && (
            <div className="mt-2 flex flex-col gap-4">
              <p className="text-[13.5px] text-ink-2">
                Name the file as shown and it is filed with no questions. Capitals do not matter, and a date or anything else after the words is fine. A file with any other name is not guessed: the box asks where it goes.
              </p>
              {NAMING.map((g) => (
                <div key={g.group}>
                  <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
                    <span className="text-[13.5px] font-semibold text-ink">{g.group}</span>
                    {g.note && <span className="text-[12.5px] text-ink-3">{g.note}</span>}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[720px] border-collapse text-[13px]">
                      <thead>
                        <tr className="text-left text-[11.5px] uppercase tracking-wide text-ink-3">
                          <th className="w-[32%] border-b border-line py-1.5 pr-4 font-semibold">Goes to</th>
                          <th className="w-[34%] border-b border-line py-1.5 pr-4 font-semibold">File name</th>
                          <th className="border-b border-line py-1.5 font-semibold">Example</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.rules.map((r) => (
                          <tr key={r.goesTo} className="align-top">
                            <td className="border-b border-line-soft py-1.5 pr-4 font-medium text-ink">{r.goesTo}</td>
                            <td className="border-b border-line-soft py-1.5 pr-4 text-ink-2">{r.rule}</td>
                            <td className="border-b border-line-soft py-1.5"><span className="break-all rounded-control border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-ink">{r.example}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {rows.length > 0 && (
          <div className="mt-3 flex flex-col">
            {rows.map((r) => (
              <div key={r.id} className="flex flex-col gap-1.5 border-b border-line-soft py-2 last:border-b-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[13.5px]">
                  <span className="min-w-0 break-all font-semibold text-ink">{r.file.name}</span>
                  {r.destination && <span className="text-ink-2">→ {r.destination}</span>}
                  <span className={`ml-auto shrink-0 font-semibold ${r.status === "done" ? "text-pos" : r.status === "error" ? "text-neg" : r.status === "choose" ? "text-warn" : "text-ink-3"}`}>
                    {r.status === "done" ? "Filed" : r.status === "error" ? "Not filed" : r.status === "choose" ? "Needs a destination" : `${r.step ?? "Working"}…`}
                  </span>
                </div>
                {r.message && r.status !== "choose" && <div className={`text-[13px] ${r.status === "error" ? "text-neg" : "text-ink-2"}`}>{r.message}</div>}
                {r.status === "choose" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label={`Where ${r.file.name} goes`} className={`${FIELD} max-w-full`} value={r.choice ?? ""} onChange={(e) => patch(r.id, { choice: e.target.value })}>
                      <option value="">Choose where it goes…</option>
                      {DESTINATIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                    </select>
                    {DESTINATIONS.find((d) => d.id === r.choice)?.needs === "ticker" && (
                      <input aria-label="Ticker or fund code" placeholder="Ticker or fund code" className={`${FIELD} w-[170px] uppercase placeholder:normal-case`} value={r.ticker ?? ""} onChange={(e) => patch(r.id, { ticker: e.target.value })} />
                    )}
                    <button type="button" className={BTN_P} disabled={!r.choice || (DESTINATIONS.find((d) => d.id === r.choice)?.needs === "ticker" && !r.ticker?.trim())} onClick={() => void fileOne(r, { id: r.choice!, ticker: r.ticker })}>File it</button>
                    <button type="button" className={BTN} onClick={() => setRows((cur) => cur.filter((x) => x.id !== r.id))}>Remove</button>
                  </div>
                )}
              </div>
            ))}
            <button type="button" className={`${BTN} mt-2 self-start`} onClick={() => setRows((cur) => cur.filter((r) => r.status === "working" || r.status === "choose"))}>Clear finished</button>
          </div>
        )}
      </div>
    </section>
  );
}
