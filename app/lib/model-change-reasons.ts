/**
 * "Why?" on a model change (Nov 26 2026 team session) — PURE, no I/O.
 *
 * When a name is added to or removed from a model the page asks why, and the
 * answer is kept in pm:model-change-reasons:
 *   { entries: [{ id, at, date, symbol, action: "added" | "removed", groupId?, reason, by?, trade? }] }
 * newest last, capped at MAX_ENTRIES. Append-only apart from setting the
 * reason on ONE existing entry; nothing is deleted. Written only by
 * POST /api/model-change-reasons (one entry per call, read-merge-write).
 *
 * It is a NOTE about a decision: it never changes a model, a position, a
 * weight or a score, and a model change never waits on it.
 */

export const MODEL_CHANGE_REASONS_KEY = "pm:model-change-reasons";
export const MAX_ENTRIES = 2000;
export const MAX_REASON_CHARS = 600;
/** A reason is shown on a trade line when it is dated within this many days of the trade. */
export const MATCH_WINDOW_DAYS = 10;

export type ChangeAction = "added" | "removed";
export type TradeKind = "Bought" | "Added" | "Trimmed" | "Sold";

export type ModelChangeReason = {
  id: string;
  /** When it was written (ISO). */
  at: string;
  /** The day of the change it explains (Eastern, YYYY-MM-DD). */
  date: string;
  symbol: string;
  action: ChangeAction;
  groupId?: string;
  reason: string;
  by?: string;
  /** Set when the reason was typed on a Trade Log line: that line's kind. */
  trade?: TradeKind;
};

export type ModelChangeReasonStore = { entries: ModelChangeReason[] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS: TradeKind[] = ["Bought", "Added", "Trimmed", "Sold"];

export const cleanReason = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, MAX_REASON_CHARS) : "");
export const cleanSymbol = (v: unknown) => (typeof v === "string" ? v.trim().toUpperCase().slice(0, 24) : "");

/** Parse the stored value. `ok: false` = present but unreadable (leave it alone); a missing value is an empty store. */
export function parseReasonStore(raw: string | null | undefined): { ok: true; store: ModelChangeReasonStore } | { ok: false } {
  if (!raw) return { ok: true, store: { entries: [] } };
  try {
    const v = JSON.parse(raw) as ModelChangeReasonStore;
    if (!v || typeof v !== "object" || !Array.isArray(v.entries)) return { ok: false };
    return { ok: true, store: v };
  } catch {
    return { ok: false };
  }
}

export type NewReason = { date: unknown; symbol: unknown; action: unknown; reason: unknown; groupId?: unknown; by?: unknown; trade?: unknown };

/** Validate one new entry. Returns the reason it was refused, or the entry. */
export function buildEntry(input: NewReason, id: string, at: string): { ok: true; entry: ModelChangeReason } | { ok: false; error: string } {
  const symbol = cleanSymbol(input.symbol);
  if (!symbol) return { ok: false, error: "Which holding is this about?" };
  const action = input.action === "added" || input.action === "removed" ? input.action : null;
  if (!action) return { ok: false, error: "Say whether it was added or removed." };
  const date = typeof input.date === "string" && DATE_RE.test(input.date) ? input.date : "";
  if (!date) return { ok: false, error: "The date of the change is needed." };
  const reason = cleanReason(input.reason);
  if (!reason) return { ok: false, error: "Write the reason." };
  const groupId = typeof input.groupId === "string" ? input.groupId.trim().slice(0, 40) : "";
  const by = typeof input.by === "string" ? input.by.trim().slice(0, 60) : "";
  const trade = KINDS.includes(input.trade as TradeKind) ? (input.trade as TradeKind) : undefined;
  return { ok: true, entry: { id, at, date, symbol, action, ...(groupId ? { groupId } : {}), reason, ...(by ? { by } : {}), ...(trade ? { trade } : {}) } };
}

/** Append one entry (newest last), keeping the newest `max`. Unknown fields on the store are kept. */
export function appendReason(store: ModelChangeReasonStore, entry: ModelChangeReason, max = MAX_ENTRIES): ModelChangeReasonStore {
  const entries = [...store.entries, entry];
  return { ...store, entries: entries.length > max ? entries.slice(entries.length - max) : entries };
}

/** Set the reason on ONE existing entry. Null when no entry has that id. */
export function setReason(store: ModelChangeReasonStore, id: string, reason: string, at: string): ModelChangeReasonStore | null {
  const i = store.entries.findIndex((e) => e.id === id);
  if (i < 0) return null;
  const entries = store.entries.slice();
  entries[i] = { ...entries[i], reason, at };
  return { ...store, entries };
}

/** A listing's root: "CLS-T" and "CLS.TO" are the same holding. */
const root = (s: string) => s.trim().toUpperCase().replace(/(\.TO|-T)$/, "");

/**
 * Names that entered or left a set of model symbols. Compared by listing root,
 * so a symbol merely re-spelled (FID5982 to FID5982-T) is neither.
 */
export function membershipChanges(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const b = new Map(before.map((s) => [root(s), s]));
  const a = new Map(after.map((s) => [root(s), s]));
  return {
    added: [...a.entries()].filter(([k]) => !b.has(k)).map(([, s]) => s),
    removed: [...b.entries()].filter(([k]) => !a.has(k)).map(([, s]) => s),
  };
}

const dayNumber = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);

/** The model action a trade line stands for. */
export const actionForTrade = (kind: TradeKind): ChangeAction => (kind === "Bought" || kind === "Added" ? "added" : "removed");

/**
 * The reason to show on one trade line, or null.
 *   - Bought / Sold: the entry for the same holding whose action fits (Bought =
 *     added, Sold = removed) and whose date is nearest, within MATCH_WINDOW_DAYS.
 *     A reason typed on an Added / Trimmed line is never borrowed.
 *   - Added / Trimmed: only a reason typed on that very line (same kind, same day).
 * `same` decides whether two symbols are one holding (the panel's own matcher).
 */
export function reasonForTrade(
  entries: ModelChangeReason[],
  row: { date: string; symbol: string; kind: TradeKind },
  same: (a: string, b: string) => boolean = (a, b) => root(a) === root(b),
  windowDays = MATCH_WINDOW_DAYS,
): ModelChangeReason | null {
  const mine = entries.filter((e) => e.reason && same(e.symbol, row.symbol));
  if (row.kind === "Added" || row.kind === "Trimmed") {
    return [...mine].reverse().find((e) => e.trade === row.kind && e.date === row.date) ?? null;
  }
  const want = actionForTrade(row.kind);
  const day = dayNumber(row.date);
  let best: ModelChangeReason | null = null;
  let bestGap = Infinity;
  for (const e of mine) {
    if (e.action !== want || e.trade === "Added" || e.trade === "Trimmed") continue;
    const gap = Math.abs(dayNumber(e.date) - day);
    // Nearest wins; on a tie the later-written entry (the list is oldest first).
    if (gap <= windowDays && gap <= bestGap) {
      best = e;
      bestGap = gap;
    }
  }
  return best;
}
