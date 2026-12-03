/**
 * Ideas — ONE list (Nov 26 2026 team session): every name we do not own that
 * came from somewhere: our watchlist, the Suggested store, any research
 * list, or the SIA movers (names gaining relative strength). Pure — no I/O. READ-ONLY: merges what is already on file, stores
 * nothing, and never feeds a score, a weight or a trade.
 *
 * A name that is on NO source list and has been off them (or on the
 * watchlist) for longer than `dropAfterDays` leaves the active view unless
 * pinned. It moves to the archive view; nothing is deleted.
 */

import type { RankedRow } from "./research-ranked";
import type { RankedHistory } from "./ranked-source-history";
import { THEMATIC_SOURCE, type ThematicMention } from "./thematic-ideas";

export type IdeaStockLike = { ticker: string; name?: string; bucket?: string; sector?: string; watch?: { addedOn?: string } | null; suggestedSince?: string };
export type Idea = {
  key: string;
  ticker: string;
  name: string;
  sector: string;
  /** Where it came from: list short names, plus "Watchlist" (added by hand) / "Suggested". */
  sources: string[];
  /** Bullish research lists it is on now, plus one for each thematic outlook that is positive on it. */
  listCount: number;
  /** The thematic outlooks that are positive on it (each counts in `listCount`). */
  thematic?: ThematicMention["reports"];
  /** Bearish lists it is on (a flag, never counted). */
  bearish: string[];
  onWatchlist: boolean;
  /** Last day it was on any list, or the day it joined the watchlist; null when unknown. */
  lastSeen: string | null;
  /** Off every list for longer than the cut-off, and not pinned. */
  stale: boolean;
  pinned: boolean;
};

const root = (t: string) => t.trim().toUpperCase().replace(/(-T|\.TO|\.U|-U\.TO)$/i, "");
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** The source tag of a name the team added by hand (it sits on our watchlist), shown beside the automatic sources. */
export const WATCH_LIST_SOURCE = "Watchlist";

export type AddNameCheck = { ok: true; ticker: string } | { ok: false; error: string };

/**
 * Check a ticker typed into the Ideas "Add name" box before anything is
 * saved. Pure. A name already in the book is refused with the reason (it is
 * never overwritten); the symbol must look like a ticker.
 */
export function checkAddName(input: string, book: { ticker: string; bucket?: string }[]): AddNameCheck {
  const ticker = input.trim().toUpperCase();
  if (!ticker) return { ok: false, error: "Type a ticker." };
  if (!/^[A-Z0-9][A-Z0-9.\-]{0,13}$/.test(ticker)) return { ok: false, error: "That does not look like a ticker (letters, numbers, a dot or a dash)." };
  const hit = book.find((s) => root(s.ticker) === root(ticker));
  if (hit) return { ok: false, error: hit.bucket === "Portfolio" ? `${hit.ticker} is already a holding.` : `${hit.ticker} is already on the watchlist.` };
  return { ok: true, ticker };
}

export type IdeaMover = { ticker: string; wChg?: number; smax?: number | null; sector?: string | null };

export function buildIdeas(opts: { ranked: RankedRow[]; watchlist: IdeaStockLike[]; suggested: IdeaStockLike[]; history: RankedHistory | null; pinned: string[]; today: string; dropAfterDays: number; movers?: IdeaMover[]; held?: string[]; thematic?: ThematicMention[] }): Idea[] {
  const { ranked, watchlist, suggested, history, today, dropAfterDays } = opts;
  const pinned = new Set(opts.pinned.map(root));
  const out = new Map<string, Idea>();
  const get = (ticker: string, name: string, sector: string): Idea => {
    const k = root(ticker);
    let i = out.get(k);
    if (!i) {
      i = { key: k, ticker, name: name || ticker, sector: sector || "", sources: [], listCount: 0, bearish: [], onWatchlist: false, lastSeen: null, stale: false, pinned: pinned.has(k) };
      out.set(k, i);
    }
    return i;
  };
  for (const r of ranked) {
    if (r.held === "Portfolio") continue; // an idea is a name we do not own
    const i = get(r.heldTicker ?? r.ticker, r.name, r.sector);
    i.listCount = r.listCount;
    for (const l of r.lists) if (!i.sources.includes(l.short)) i.sources.push(l.short);
    i.bearish = r.bearish.map((b) => b.short);
  }
  // Thematic outlooks: a stock a report is positive on counts like a list mention, one per report.
  const heldRoots = new Set((opts.held ?? []).map(root));
  for (const m of opts.thematic ?? []) {
    if (!m?.ticker || !m.reports.length || heldRoots.has(root(m.ticker))) continue;
    const i = get(m.ticker, m.name, "");
    i.listCount += m.reports.length;
    i.thematic = m.reports;
    if (!i.sources.includes(THEMATIC_SOURCE)) i.sources.push(THEMATIC_SOURCE);
  }
  for (const s of suggested) {
    const i = get(s.ticker, s.name ?? "", s.sector ?? "");
    if (!i.sources.includes("Suggested")) i.sources.push("Suggested");
    if (s.suggestedSince && (!i.lastSeen || s.suggestedSince > i.lastSeen)) i.lastSeen = s.suggestedSince.slice(0, 10);
  }
  for (const s of watchlist) {
    const i = get(s.ticker, s.name ?? "", s.sector ?? "");
    i.ticker = s.ticker;
    if (s.name) i.name = s.name;
    i.onWatchlist = true;
    if (!i.sources.includes(WATCH_LIST_SOURCE)) i.sources.unshift(WATCH_LIST_SOURCE);
    const added = s.watch?.addedOn;
    if (added && (!i.lastSeen || added > i.lastSeen)) i.lastSeen = added;
  }
  // SIA movers: names gaining relative strength in the latest SIA export. A source of its own, seen today.
  for (const m of opts.movers ?? []) {
    if (!m?.ticker || heldRoots.has(root(m.ticker))) continue;
    const i = get(m.ticker, "", m.sector ?? "");
    if (!i.sources.includes("SIA mover")) i.sources.push("SIA mover");
    i.lastSeen = today;
  }
  for (const i of out.values()) {
    if (i.sources.includes("SIA mover") && i.listCount === 0) continue;
    if (i.listCount > 0) {
      i.lastSeen = today;
      continue;
    }
    // Off every list: the last day it was on one, from the list history.
    const h = history?.tickers?.[i.key];
    for (const spans of Object.values(h?.lists ?? {})) for (const sp of spans ?? []) {
      const d = sp.to ?? today;
      if (!i.lastSeen || d > i.lastSeen) i.lastSeen = d;
    }
    i.stale = !i.pinned && i.lastSeen != null && daysBetween(i.lastSeen, today) > dropAfterDays;
  }
  return [...out.values()];
}
