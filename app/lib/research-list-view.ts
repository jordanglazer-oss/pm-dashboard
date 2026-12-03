/**
 * One research list as a table (Dec 2026): the names on it and EVERY detail
 * the list's own report or screenshot gave us, read straight from the entries
 * stored in pm:research. Pure: no Redis, no fetch, no React. READ-ONLY: it
 * never changes an entry, and a field no entry on the list carries gets no
 * column (nothing is filled in).
 */

export type ListEntry = Record<string, unknown> & { ticker?: string };

export type ListColumn = {
  key: string;
  label: string;
  kind: "text" | "date" | "price" | "pct" | "signedPct" | "number" | "rank" | "stars" | "yesno" | "cap";
  align: "left" | "right";
};

/** Every detail a list can carry, in display order. A column shows only when at least one name has it. */
const COLUMNS: ListColumn[] = [
  { key: "sector", label: "Sector", kind: "text", align: "left" },
  { key: "industry", label: "Industry", kind: "text", align: "left" },
  { key: "dateAdded", label: "Added", kind: "date", align: "right" },
  { key: "priceWhenAdded", label: "Price when added", kind: "price", align: "right" },
  { key: "support", label: "Support", kind: "text", align: "right" },
  { key: "resistance", label: "Resistance", kind: "text", align: "right" },
  { key: "strategy", label: "Strategy", kind: "text", align: "left" },
  { key: "rating", label: "Rating", kind: "text", align: "left" },
  { key: "priceTarget", label: "Price target", kind: "price", align: "right" },
  { key: "intrinsicValue", label: "Intrinsic value", kind: "price", align: "right" },
  { key: "currentYield", label: "Yield", kind: "pct", align: "right" },
  { key: "qualityRating", label: "Quality", kind: "stars", align: "right" },
  { key: "weight", label: "List weight", kind: "pct", align: "right" },
  { key: "holdingWeight", label: "List weight", kind: "pct", align: "right" },
  { key: "returnSinceAdded", label: "Return since added", kind: "signedPct", align: "right" },
  { key: "equateRank", label: "Rank", kind: "rank", align: "right" },
  { key: "dqmRank", label: "DQM rank", kind: "rank", align: "right" },
  { key: "momentumRating", label: "Momentum", kind: "rank", align: "right" },
  { key: "mktCap", label: "Market cap", kind: "cap", align: "right" },
  { key: "pe", label: "Forward P/E", kind: "number", align: "right" },
  { key: "perf1M", label: "1M vs index", kind: "signedPct", align: "right" },
  { key: "perfYTD", label: "YTD vs index", kind: "signedPct", align: "right" },
  { key: "trendAligned", label: "Trend aligned", kind: "yesno", align: "right" },
];

const has = (v: unknown, kind: ListColumn["kind"]): boolean => {
  if (v == null) return false;
  if (kind === "yesno") return typeof v === "boolean";
  if (kind === "text" || kind === "date") return typeof v === "string" && v.trim() !== "";
  // A weight or price of 0 is "not given" on these lists, never a real reading.
  return typeof v === "number" && Number.isFinite(v) && (kind === "signedPct" || v !== 0);
};

/** The columns this list actually has data for. */
export function listColumns(entries: ListEntry[]): ListColumn[] {
  return COLUMNS.filter((c) => entries.some((e) => has(e?.[c.key], c.kind)));
}

/** One cell as text; "" when the entry does not carry it. */
export function formatCell(e: ListEntry, c: ListColumn): string {
  const v = e?.[c.key];
  if (!has(v, c.kind)) return "";
  const n = v as number;
  switch (c.kind) {
    case "text": return String(v).trim();
    case "date": return String(v).trim().slice(0, 10);
    case "price": return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case "pct": return `${n.toFixed(1)}%`;
    case "signedPct": return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
    case "number": return n.toFixed(1);
    case "rank": return `#${Math.round(n)}`;
    case "stars": return `${n} / 5`;
    case "yesno": return v ? "Yes" : "No";
    case "cap": return n >= 1000 ? `$${(n / 1000).toFixed(1)}B` : `$${Math.round(n)}M`;
  }
}

/** The list's names, in the order the list gives them (its rank when it has one), with a blank ticker dropped. */
export function listEntries(research: Record<string, unknown> | null | undefined, key: string): ListEntry[] {
  const raw = research?.[key];
  if (!Array.isArray(raw)) return [];
  const rows = raw.filter((e): e is ListEntry => !!e && typeof e === "object" && typeof (e as ListEntry).ticker === "string" && (e as ListEntry).ticker!.trim() !== "");
  const rank = (e: ListEntry) => (typeof e.equateRank === "number" ? e.equateRank : typeof e.dqmRank === "number" ? e.dqmRank : null);
  if (rows.some((e) => rank(e) != null)) return [...rows].sort((a, b) => (rank(a) ?? Infinity) - (rank(b) ?? Infinity));
  return rows;
}

/** Newest "date added" on a list (YYYY-MM-DD), or null when no entry carries a date. */
export function newestAdded(entries: ListEntry[]): string | null {
  return entries.map((e) => (typeof e.dateAdded === "string" ? e.dateAdded.slice(0, 10) : "")).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop() ?? null;
}

/** The intake source behind each list: the key its last-read date is stamped under in pm:research `scanDates`. */
export const LIST_SOURCE: Record<string, string> = {
  fundstratTop: "fundstrat-top",
  fundstratBottom: "fundstrat-bottom",
  fundstratSmidTop: "fundstrat-smid-top",
  fundstratSmidBottom: "fundstrat-smid-bottom",
  alphaPicks: "seeking-alpha-picks",
  rbcCanadianFocus: "rbc-focus",
  rbcUsFocus: "rbc-us-focus",
  jpmUsAnalystFocus: "jpm-us-analyst-focus",
  rbccmFew: "rbccm-few",
  veritasVList: "veritas-vlist",
  rbcCadSmallCap: "rbc-cad-smallcap",
  fundstratLcCoreList: "fundstrat-lc-core-list",
  fundstratSmidCoreList: "fundstrat-smid-core-list",
  equateCad: "rbc-equate-cad",
  equateUsd: "rbc-equate-usd",
};

/**
 * The day a list was last read from an upload, an email or its own feed
 * (YYYY-MM-DD), as stamped by the intake in pm:research `scanDates`. Null when
 * no date is on file (never guessed from the names on the list).
 */
export function listUpdatedOn(research: Record<string, unknown> | null | undefined, key: string): string | null {
  const source = LIST_SOURCE[key];
  const dates = research?.scanDates;
  if (!source || !dates || typeof dates !== "object") return null;
  const d = (dates as Record<string, unknown>)[source];
  return typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null;
}
