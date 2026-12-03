"use client";

import React, { useEffect, useState } from "react";
import type { StrategistReport } from "@/app/lib/strategist-reports";
import { placeOf, places, sameTile, shelfTiles, tileName } from "@/app/lib/strategist-sources";

const SMALL_BTN = "inline-flex h-8 items-center rounded-control border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const SMALL_BTN_P = "inline-flex h-8 items-center rounded-control border border-accent bg-accent px-3 text-[13px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";
const FIELD = "h-8 min-w-0 flex-1 basis-[280px] rounded-control border border-line bg-surface px-2 text-[13.5px] text-ink";
const SELECT = "h-8 max-w-full rounded-control border border-line bg-surface px-2 text-[13px] text-ink";
const OWN = "";
const NEW = "__new__";
const isShelf = (id: string): id is "outlook" | "thematic" => id === "outlook" || id === "thematic";

/**
 * Put a filed report right when it landed in the wrong area: move it to
 * another card or shelf, change its title, or remove it. On the two shelves
 * (Year-ahead outlooks, Thematic outlooks) a report is a tile of its own or
 * sits in a tile with others: that is chosen on the move, or afterwards with
 * "Change tile". Each change needs a second click to confirm.
 * POST /api/strategist-reports/manage (that one report only).
 */
export function ReportManage({ r, onDone }: { r: StrategistReport; /** Called after a change went through; the default reloads the page. */ onDone?: (note?: string) => void }) {
  const here = placeOf(r);
  const options = places().filter((p) => p.id !== here);
  const [to, setTo] = useState("");
  const [ask, setAsk] = useState<"move" | "remove" | "rename" | "tile" | null>(null);
  const [title, setTitle] = useState(r.title);
  const [author, setAuthor] = useState(r.author ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // The tiles already on the shelf being chosen (the report's own tile left out), for "add it to an existing tile".
  const shelf = ask === "move" && isShelf(to) ? to : ask === "tile" && isShelf(here) ? here : null;
  const [tiles, setTiles] = useState<{ shelf: string; names: string[] } | null>(null);
  const [tile, setTile] = useState(OWN);
  const [newTile, setNewTile] = useState("");
  useEffect(() => {
    if (!shelf) return;
    let alive = true;
    fetch(`/api/strategist-reports?kind=${shelf}`, { cache: "no-store" })
      .then((x) => (x.ok ? x.json() : null))
      .then((d) => {
        if (!alive) return;
        const others = (((d as { reports?: StrategistReport[] } | null)?.reports ?? []) as StrategistReport[]).filter((x) => x.id !== r.id);
        setTiles({ shelf, names: shelfTiles(others).map((t) => t.name) });
      })
      .catch(() => { if (alive) setTiles({ shelf, names: [] }); });
    return () => { alive = false; };
  }, [shelf, r.id]);
  const tileNames = tiles && tiles.shelf === shelf ? tiles.names : null;
  const chosenTile = tile === NEW ? newTile.trim() : tile;
  const tileReady = tile !== NEW || newTile.trim().length > 0;
  const currentTile = isShelf(here) && r.tile ? tileName(r) : null;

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
  const start = (what: "move" | "tile") => {
    setTile(OWN);
    setNewTile("");
    setAsk(what);
  };
  const tilePicker = (
    <label className="flex flex-wrap items-center gap-2">
      <span className="text-ink-3">Tile</span>
      <select value={tile} onChange={(e) => setTile(e.target.value)} aria-label="Tile" className={SELECT}>
        <option value={OWN}>A tile of its own</option>
        {(tileNames ?? []).filter((n) => !sameTile(n, r.title)).map((n) => (
          <option key={n} value={n}>Add to: {n}</option>
        ))}
        <option value={NEW}>A new tile, named…</option>
      </select>
      {tile === NEW && <input value={newTile} onChange={(e) => setNewTile(e.target.value)} maxLength={200} placeholder="Tile name" aria-label="New tile name" className={FIELD} />}
      {!tileNames && <span className="text-[13px] text-ink-3">Loading the tiles…</span>}
    </label>
  );
  return (
    <div className="border-t border-line pt-3">
      <div className="mb-1.5 text-[13px] text-ink-3">
        Filed under: <span className="font-semibold text-ink-2">{hereLabel}</span>
        {isShelf(here) && <> · {currentTile ? <>in the tile <span className="font-semibold text-ink-2">{currentTile}</span></> : "a tile of its own"}</>}
      </div>
      {ask === "move" ? (
        <div className="flex flex-col gap-2 text-[13.5px] text-ink">
          <span>Move this report to <span className="font-semibold">{toLabel}</span>?{to === "thematic" ? " It is read once more to list its stocks (a few cents to about 50 cents)." : ""}</span>
          {isShelf(to) && tilePicker}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !tileReady} onClick={() => send({ action: "move", to, ...(isShelf(to) && chosenTile ? { tile: chosenTile } : {}), confirm: "MOVE" })} className={SMALL_BTN_P}>{busy ? "Moving…" : "Confirm move"}</button>
            <button type="button" disabled={busy} onClick={() => setAsk(null)} className={SMALL_BTN}>Cancel</button>
          </div>
        </div>
      ) : ask === "tile" ? (
        <div className="flex flex-col gap-2 text-[13.5px] text-ink">
          {tilePicker}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !tileReady || (chosenTile === OWN && !currentTile)} onClick={() => send({ action: "tile", tile: chosenTile, confirm: "TILE" })} className={SMALL_BTN_P}>{busy ? "Saving…" : "Confirm tile"}</button>
            <button type="button" disabled={busy} onClick={() => setAsk(null)} className={SMALL_BTN}>Cancel</button>
          </div>
        </div>
      ) : ask === "rename" ? (
        <div className="flex flex-col gap-2 text-[13.5px] text-ink">
          <label className="flex flex-wrap items-center gap-2"><span className="w-[52px] text-ink-3">Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-label="Title" className={FIELD} /></label>
          <label className="flex flex-wrap items-center gap-2"><span className="w-[52px] text-ink-3">Author</span><input value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={200} aria-label="Author" placeholder="Author not stated" className={FIELD} /></label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !title.trim() || (title.trim() === r.title && author.trim() === (r.author ?? ""))} onClick={() => send({ action: "rename", title, author, confirm: "RENAME" })} className={SMALL_BTN_P}>{busy ? "Saving…" : "Save"}</button>
            <button type="button" disabled={busy} onClick={() => { setTitle(r.title); setAuthor(r.author ?? ""); setAsk(null); }} className={SMALL_BTN}>Cancel</button>
          </div>
        </div>
      ) : ask === "remove" ? (
        <div className="flex flex-wrap items-center gap-2 text-[13.5px] text-ink">
          <span>Remove this report, its summary and its file? The file cannot be brought back.</span>
          <button type="button" disabled={busy} onClick={() => send({ action: "remove", confirm: "REMOVE" })} className={SMALL_BTN_P}>{busy ? "Removing…" : "Confirm remove"}</button>
          <button type="button" disabled={busy} onClick={() => setAsk(null)} className={SMALL_BTN}>Cancel</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move this report to" className={SELECT}>
            <option value="">Move to…</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
          <button type="button" disabled={!to} onClick={() => start("move")} className={SMALL_BTN}>Move</button>
          {isShelf(here) && <button type="button" onClick={() => start("tile")} className={SMALL_BTN}>Change tile</button>}
          <button type="button" onClick={() => setAsk("rename")} className={SMALL_BTN}>Edit title or author</button>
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
