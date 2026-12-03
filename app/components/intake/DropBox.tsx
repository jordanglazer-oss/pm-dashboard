"use client";

/**
 * The one place a file comes in (Dec 2026): the drop box, and under it ONE
 * guide for both ways in — how to name a file to drop it, and the subject to
 * type to email it (NAMING in intake-destinations.ts, checked by tests).
 *
 * The drop box: drag any files onto it, or click to choose. Each
 * file is placed by its NAME, and the row shows where it WOULD go. Nothing is
 * filed until the person confirms that destination (or picks another one);
 * then it goes through the same intake as an email (POST /api/intake/drop).
 * A file whose name does not say where it belongs is never guessed: the row
 * asks where it goes. The rows sit right under the box so a drop is seen.
 *
 * Takes PDFs, pictures (screenshots), CSV and Excel files. A large file goes
 * straight to file storage with a short-lived token and is deleted as soon as
 * the server has read it.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { put } from "@vercel/blob/client";
import { DESTINATIONS, NAMING } from "@/app/lib/intake-destinations";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { Explain } from "@/app/components/Explain";
import { TILE_OWN, TilePicker, tileChoice, tileReady, type Shelf } from "@/app/components/strategists/TilePicker";

const MAX_BYTES = 30 * 1024 * 1024;
const INBOX_ADDRESS = "dfwreports123@gmail.com";
const CHIP = "inline-block break-words rounded-control border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-ink";
const BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";
const FIELD = "h-8 rounded-control border border-line bg-surface px-2 text-[13px] text-ink";

/** checking = working out where it goes · confirm = waiting for the person's OK · choose = the person picks · queued / working = being filed. */
type Status = "checking" | "confirm" | "choose" | "queued" | "working" | "done" | "error";
type Row = { id: string; file: File; status: Status; step?: string; destination?: string; message?: string; choice?: string; ticker?: string; /** The outlook section it is headed to, where it sits in a tile. */ shelf?: Shelf | null; tile?: string; newTile?: string };

/** The outlook section a hand-picked destination files to, if any. */
const shelfOfChoice = (id: string | undefined): Shelf | null => (!id ? null : id === "thematic" ? "thematic" : id.startsWith("outlook") ? "outlook" : null);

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
  /** Filing runs one file at a time: each is a reading by the server, and the lists are saved whole. */
  const chain = useRef<Promise<void>>(Promise.resolve());

  // A file dropped beside the box must not make the browser open it and leave the page.
  useEffect(() => {
    const stop = (e: DragEvent) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); };
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => { window.removeEventListener("dragover", stop); window.removeEventListener("drop", stop); };
  }, []);

  /** Work out where one file would go and show it. NOTHING is filed here: the person confirms first. */
  const propose = useCallback(
    async (row: Row) => {
      const { id, file } = row;
      try {
        if (file.size > MAX_BYTES) throw new Error("This file is over 30 MB.");
        patch(id, { status: "checking", step: "Reading the name" });
        let where = await ask({ filename: file.name });
        // A PDF whose name says nothing (a Fundstrat daily): its first page can place it.
        if (!where.placed && isPdf(file)) {
          patch(id, { step: "Reading the first page" });
          where = await ask({ filename: file.name, ...(await stage(file)), preview: true });
        }
        if (where.placed) patch(id, { status: "confirm", step: undefined, destination: String(where.destination ?? ""), shelf: where.shelf === "outlook" || where.shelf === "thematic" ? where.shelf : null });
        else patch(id, { status: "choose", step: undefined, destination: undefined });
      } catch (e) {
        patch(id, { status: "error", step: undefined, message: e instanceof Error ? e.message : "Could not read this file." });
      }
    },
    [patch],
  );

  /** Upload one file and file it, after the person confirmed; `choice` is their own pick when they changed or set the destination. */
  const fileOne = useCallback(
    async (row: Row, choice?: { id: string; ticker?: string }) => {
      const { id, file } = row;
      try {
        patch(id, { status: "working", step: "Uploading" });
        const staged = await stage(file);
        patch(id, { step: "Reading and filing" });
        const onShelf = choice ? shelfOfChoice(choice.id) : row.shelf;
        const tile = onShelf ? tileChoice(row.tile ?? TILE_OWN, row.newTile ?? "") : "";
        const d = await ask({ filename: file.name, ...staged, ...(choice ? { choice: choice.id, ticker: choice.ticker } : {}), ...(tile ? { tile } : {}) });
        if (d.needsChoice) return patch(id, { status: "choose", step: undefined, destination: undefined });
        patch(id, { status: d.ok === true ? "done" : "error", step: undefined, destination: String(d.destination ?? row.destination ?? ""), message: String(d.message ?? d.error ?? "Done.") });
        if (d.ok === true) onFiled?.();
      } catch (e) {
        patch(id, { status: "error", step: undefined, message: e instanceof Error ? e.message : "Could not add this file." });
      }
    },
    [patch, onFiled],
  );

  /** The person's OK for one file: it joins the line and is filed in turn. */
  const confirm = useCallback(
    (row: Row, choice?: { id: string; ticker?: string }) => {
      patch(row.id, { status: "queued", step: "Waiting its turn", ...(choice ? { destination: DESTINATIONS.find((d) => d.id === choice.id)?.label } : {}) });
      chain.current = chain.current.then(() => fileOne(row, choice));
    },
    [patch, fileOne],
  );

  const add = useCallback(
    async (files: FileList | File[] | null) => {
      const list = Array.from(files ?? []);
      if (!list.length) return;
      const fresh: Row[] = list.map((file, i) => ({ id: `${Date.now()}-${i}-${file.name}`, file, status: "checking", step: "Waiting" }));
      setRows((cur) => [...fresh, ...cur]);
      for (const row of fresh) await propose(row);
    },
    [propose],
  );

  const waiting = rows.filter((r) => r.status === "confirm");
  const unplaced = rows.filter((r) => r.status === "choose").length;
  const busy = rows.filter((r) => r.status === "checking" || r.status === "queued" || r.status === "working").length;
  const filed = rows.filter((r) => r.status === "done").length;
  const failed = rows.filter((r) => r.status === "error").length;
  const STATUS: Record<Status, { text: (r: Row) => string; cls: string }> = {
    checking: { text: (r) => `${r.step ?? "Checking"}…`, cls: "border-line bg-surface-2 text-ink-2" },
    confirm: { text: () => "Confirm where it goes", cls: "border-warn/40 bg-warn-soft text-warn" },
    choose: { text: () => "Choose where it goes", cls: "border-warn/40 bg-warn-soft text-warn" },
    queued: { text: () => "Waiting its turn…", cls: "border-line bg-surface-2 text-ink-2" },
    working: { text: (r) => `${r.step ?? "Working"}…`, cls: "border-line bg-surface-2 text-ink-2" },
    done: { text: () => "Filed", cls: "border-pos/30 bg-pos-soft text-pos" },
    error: { text: () => "Not filed", cls: "border-neg/30 bg-neg-soft text-neg" },
  };

  return (
    <section className="panel">
      <div className="panel-h">
        <span className="t">Add files</span>
        <span className="m">drop them here, or send them by email</span>
      </div>
      <div className="px-3.5 py-3">
        <div
          role="button"
          tabIndex={0}
          aria-label="Add files: drop them here, or press Enter to choose"
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
          onDragEnter={(e) => { e.preventDefault(); setOver(true); }}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); }}
          className={`flex min-h-[132px] cursor-pointer flex-col items-center justify-center gap-1 rounded-card border-2 border-dashed px-4 py-6 text-center transition-colors ${over ? "border-accent bg-accent/10" : "border-line bg-surface-2 hover:bg-surface-hover"}`}
        >
          <span className="pointer-events-none text-[16px] font-semibold text-ink">{over ? "Let go to add these files" : "Drop files here"}</span>
          <span className="pointer-events-none text-[13.5px] text-ink-2">or click to choose. Several at once is fine. Nothing is filed until you confirm where each file goes.</span>
          <span className="pointer-events-none text-[12.5px] text-ink-3">PDFs, screenshots and pictures, CSV and Excel files</span>
        </div>
        <input ref={input} type="file" multiple className="hidden" accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.csv,.tsv,.xlsx,.xls,application/pdf,image/*,text/csv" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />


        {rows.length > 0 && (
          <div className="mt-3 rounded-card border border-line bg-surface" aria-live="polite">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-soft px-3.5 py-2.5">
              <span className="text-[13.5px] font-semibold text-ink">{rows.length} file{rows.length === 1 ? "" : "s"} added</span>
              <span className="text-[13px] text-ink-2">
                {[waiting.length && `${waiting.length} to confirm`, unplaced && `${unplaced} need a destination`, busy && `${busy} in progress`, filed && `${filed} filed`, failed && `${failed} not filed`].filter(Boolean).join(" · ")}
              </span>
              <span className="ml-auto flex flex-wrap items-center gap-2">
                {waiting.length > 1 && <button type="button" className={BTN_P} onClick={() => waiting.forEach((r) => confirm(r))}>Confirm all {waiting.length}</button>}
                {filed + failed > 0 && <button type="button" className={BTN} onClick={() => setRows((cur) => cur.filter((r) => r.status !== "done" && r.status !== "error"))}>Clear finished</button>}
              </span>
            </div>
            {rows.map((r) => {
              const st = STATUS[r.status];
              const pick = DESTINATIONS.find((d) => d.id === r.choice);
              return (
                <div key={r.id} className="flex flex-col gap-1.5 border-b border-line-soft px-3.5 py-2.5 last:border-b-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
                    <span className="min-w-0 break-all font-semibold text-ink">{r.file.name}</span>
                    <span className={`ml-auto shrink-0 rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold ${st.cls}`}>{st.text(r)}</span>
                  </div>
                  {r.destination && r.status !== "choose" && (
                    <div className="text-[13.5px] text-ink-2">
                      {r.status === "done" ? "Filed to" : r.status === "confirm" ? "Will go to" : "Going to"} <span className="font-semibold text-ink">{r.destination}</span>
                    </div>
                  )}
                  {r.status === "confirm" && r.shelf && <TilePicker shelf={r.shelf} value={r.tile ?? TILE_OWN} newName={r.newTile ?? ""} onChange={(tile, newTile) => patch(r.id, { tile, newTile })} />}
                  {r.status === "confirm" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className={BTN_P} disabled={Boolean(r.shelf) && !tileReady(r.tile ?? TILE_OWN, r.newTile ?? "")} onClick={() => confirm(r)}>Confirm and file</button>
                      <button type="button" className={BTN} onClick={() => patch(r.id, { status: "choose" })}>Send it somewhere else</button>
                      <button type="button" className={BTN} onClick={() => setRows((cur) => cur.filter((x) => x.id !== r.id))}>Remove</button>
                    </div>
                  )}
                  {r.status === "choose" && (
                    <>
                      <div className="text-[13px] text-ink-2">{r.destination ? <>Suggested: <span className="font-semibold text-ink">{r.destination}</span>. Pick where it should go instead.</> : "The name does not say where this belongs. Pick where it goes."}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select aria-label={`Where ${r.file.name} goes`} className={`${FIELD} max-w-full`} value={r.choice ?? ""} onChange={(e) => patch(r.id, { choice: e.target.value })}>
                          <option value="">Choose where it goes…</option>
                          {DESTINATIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                        </select>
                        {pick?.needs === "ticker" && (
                          <input aria-label="Ticker or fund code" placeholder="Ticker or fund code" className={`${FIELD} w-[170px] uppercase placeholder:normal-case`} value={r.ticker ?? ""} onChange={(e) => patch(r.id, { ticker: e.target.value })} />
                        )}
                        {shelfOfChoice(r.choice) && <TilePicker shelf={shelfOfChoice(r.choice)!} value={r.tile ?? TILE_OWN} newName={r.newTile ?? ""} onChange={(tile, newTile) => patch(r.id, { tile, newTile })} />}
                        <button type="button" className={BTN_P} disabled={!r.choice || (pick?.needs === "ticker" && !r.ticker?.trim()) || (Boolean(shelfOfChoice(r.choice)) && !tileReady(r.tile ?? TILE_OWN, r.newTile ?? ""))} onClick={() => confirm(r, { id: r.choice!, ticker: r.ticker })}>Confirm and file</button>
                        {r.destination && <button type="button" className={BTN} onClick={() => patch(r.id, { status: "confirm", choice: undefined })}>Back</button>}
                        <button type="button" className={BTN} onClick={() => setRows((cur) => cur.filter((x) => x.id !== r.id))}>Remove</button>
                      </div>
                    </>
                  )}
                  {r.message && (r.status === "done" || r.status === "error") && <div className={`text-[13px] ${r.status === "error" ? "text-neg" : "text-ink-2"}`}>{r.message}</div>}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-4">
          <button type="button" onClick={toggleNames} aria-expanded={namesOpen} className="text-[13.5px] font-semibold text-accent underline">
            {namesOpen ? "Hide the guide" : "How to name a file or send it by email"}
          </button>
          {namesOpen && (
            <div className="mt-2 flex flex-col gap-4">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-card border border-line-soft bg-surface-2 px-4 py-3">
                  <div className="text-[12.5px] font-semibold uppercase tracking-[0.1em] text-accent">To drop a file here</div>
                  <p className="mt-1 text-[13.5px] text-ink-2">Name it as shown under &ldquo;File name&rdquo;, then drop it in the box above. Capitals do not matter, and a date after the words is fine. A file with any other name is not guessed: the box asks where it goes.</p>
                </div>
                <div className="rounded-card border border-line-soft bg-surface-2 px-4 py-3">
                  <div className="text-[12.5px] font-semibold uppercase tracking-[0.1em] text-accent">To send it by email</div>
                  <p className="mt-1 text-[13.5px] text-ink-2">Email <span className="font-semibold text-ink">{INBOX_ADDRESS}</span> from any account with the subject shown under &ldquo;Email subject&rdquo;. A leading &ldquo;FW:&rdquo; or &ldquo;RE:&rdquo; is ignored. It shows under Recent ingestion events within about 5 minutes.</p>
                </div>
              </div>
              {NAMING.map((g) => (
                <div key={g.group}>
                  <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
                    <span className="text-[13.5px] font-semibold text-ink">{g.group}</span>
                    {g.note && <span className="text-[12.5px] text-ink-3">{g.note}</span>}
                  </div>
                  <div>
                    <table className="w-full table-fixed border-collapse break-words text-[13px]">
                      <thead>
                        <tr className="text-left text-[11.5px] uppercase tracking-wide text-ink-3">
                          <th className="w-[24%] border-b border-line py-1.5 pr-4 font-semibold">Goes to</th>
                          <th className="w-[32%] border-b border-line py-1.5 pr-4 font-semibold">File name (to drop it)</th>
                          <th className="w-[24%] border-b border-line py-1.5 pr-4 font-semibold">Email subject</th>
                          <th className="border-b border-line py-1.5 font-semibold">Attach</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.rules.map((r) => (
                          <tr key={r.goesTo} className="align-top">
                            <td className="border-b border-line-soft py-1.5 pr-4 font-medium text-ink">{r.goesTo}</td>
                            <td className="border-b border-line-soft py-1.5 pr-4 text-ink-2">
                              {r.example ? (
                                <>
                                  {r.rule}
                                  <div className="mt-0.5"><span className={CHIP}>{r.example}</span></div>
                                </>
                              ) : (
                                <span className="text-ink-3">Email only</span>
                              )}
                            </td>
                            <td className="border-b border-line-soft py-1.5 pr-4">{r.keepSubject ? <span className="text-ink-2">Forward {r.email.charAt(0).toLowerCase() + r.email.slice(1)} unchanged</span> : <span className={CHIP}>{r.email}</span>}</td>
                            <td className="border-b border-line-soft py-1.5 text-ink-2">{r.attach}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
              <Explain prefKey="explain.inbox.intake" label="Details and limits">
                <p>A dropped file can be up to 30 MB; an emailed attachment about 15 MB. One email can carry several files.</p>
                <p className="mt-1">A report subject has three parts: the type (<span className="font-mono">Strategy:</span>, <span className="font-mono">Technical:</span> or <span className="font-mono">FX:</span>), the firm (<span className="font-mono">RBC</span>, <span className="font-mono">JPM</span> or <span className="font-mono">Other</span>) and a title. The first page of the report is read for the author, so <span className="font-mono">Strategy: RBC</span> on its own is enough.</p>
                <p className="mt-1">A Fundstrat daily note keeps its own file name (FND and a long code): its first page says whether it is Newton&rsquo;s or Lee&rsquo;s. The two Fundstrat core lists update themselves from Tom Lee&rsquo;s note; to correct one by hand, use <span className="font-mono">Fundstrat Large-Cap Core</span> or <span className="font-mono">Fundstrat SMID Core</span>.</p>
                <p className="mt-1">RBC, J.P. Morgan and Morningstar reports on a stock or fund must be the PDF. No longer filed: Boosted.ai files, and the RBC Equate PDF sent as &ldquo;Equate CAD&rdquo; or &ldquo;Equate USD&rdquo;.</p>
              </Explain>
            </div>
          )}
        </div>

      </div>
    </section>
  );
}
