"use client";

/**
 * Which tile a report goes in on a shelf (Year-ahead outlooks or Thematic
 * outlooks): a tile of its own, an existing tile, or a new tile with a typed
 * name. Reads the shelf's reports read-only to list the tiles there. Used by
 * the move controls and by the Inbox drop box. `tileChoice` turns the two
 * values into the tile name to send ("" = a tile of its own).
 */

import React, { useEffect, useState } from "react";
import type { StrategistReport } from "@/app/lib/strategist-reports";
import { sameTile, shelfTiles } from "@/app/lib/strategist-sources";

export type Shelf = "outlook" | "thematic";
export const TILE_OWN = "";
export const TILE_NEW = "__new__";
export const tileChoice = (value: string, newName: string) => (value === TILE_NEW ? newName.trim() : value);
export const tileReady = (value: string, newName: string) => value !== TILE_NEW || newName.trim().length > 0;

const SELECT = "h-8 max-w-full rounded-control border border-line bg-surface px-2 text-[13px] text-ink";
const FIELD = "h-8 min-w-0 flex-1 basis-[220px] rounded-control border border-line bg-surface px-2 text-[13.5px] text-ink";

export function TilePicker({ shelf, value, newName, onChange, excludeId, ownTitle }: { shelf: Shelf; value: string; newName: string; onChange: (value: string, newName: string) => void; /** The report being placed, left out of the list of tiles. */ excludeId?: string; /** Its title: a tile of that name is its own tile. */ ownTitle?: string }) {
  const [tiles, setTiles] = useState<{ shelf: Shelf; names: string[] } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/strategist-reports?kind=${shelf}`, { cache: "no-store" })
      .then((x) => (x.ok ? x.json() : null))
      .then((d) => {
        if (!alive) return;
        const others = (((d as { reports?: StrategistReport[] } | null)?.reports ?? []) as StrategistReport[]).filter((x) => x.id !== excludeId);
        setTiles({ shelf, names: shelfTiles(others).map((t) => t.name) });
      })
      .catch(() => { if (alive) setTiles({ shelf, names: [] }); });
    return () => { alive = false; };
  }, [shelf, excludeId]);
  const names = tiles && tiles.shelf === shelf ? tiles.names : null;
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className="text-[13.5px] text-ink-3">Tile</span>
      <select value={value} onChange={(e) => onChange(e.target.value, newName)} aria-label="Tile" className={SELECT}>
        <option value={TILE_OWN}>A tile of its own</option>
        {(names ?? []).filter((n) => !ownTitle || !sameTile(n, ownTitle)).map((n) => (
          <option key={n} value={n}>Add to: {n}</option>
        ))}
        <option value={TILE_NEW}>A new tile, named…</option>
      </select>
      {value === TILE_NEW && <input value={newName} onChange={(e) => onChange(value, e.target.value)} maxLength={200} placeholder="Tile name" aria-label="New tile name" className={FIELD} />}
      {!names && <span className="text-[13px] text-ink-3">Loading the tiles…</span>}
    </label>
  );
}
