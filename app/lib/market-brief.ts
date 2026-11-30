/**
 * Market Brief (Nov 27 2026 team session) — the PURE parts: no I/O.
 *
 *   - the market line at the top of the page (which figures, how each is shown);
 *   - the support / resistance levels, split into the BROAD MARKET (S&P 500,
 *     Nasdaq, small caps) and everything else (one click deeper);
 *   - the Earnings tab: our own names plus a short list of market bellwethers.
 *
 * Facts and the strategists' own levels only. Nothing here is a view of ours,
 * nothing is stored, and nothing feeds a score, a weight or a trade.
 */

import type { ActiveLevel } from "./fundstrat-levels";
import type { StrategistReport } from "./strategist-reports";
import { STRATEGIST_SOURCES, reportsFor, type StrategistSource } from "./strategist-sources";

// ── Market line ───────────────────────────────────────────────────

export type MarketLineSpec = {
  key: string;
  label: string;
  /** Yahoo chart symbol (the same feed the Morning note and the regime read). Absent = no source wired. */
  symbol?: string;
  /** How the level and the day's move are shown. */
  kind: "index" | "fx" | "yield";
  /** Why there is no figure, shown as "source pending". */
  pending?: string;
};

/** The eight figures, in reading order. */
export const MARKET_LINE: MarketLineSpec[] = [
  { key: "spx", label: "S&P 500", symbol: "^GSPC", kind: "index" },
  { key: "tsx", label: "TSX", symbol: "^GSPTSE", kind: "index" },
  { key: "nasdaq", label: "Nasdaq", symbol: "^IXIC", kind: "index" },
  { key: "usdcad", label: "USD/CAD", symbol: "USDCAD=X", kind: "fx" },
  { key: "us10y", label: "US 10-year", symbol: "^TNX", kind: "yield" },
  { key: "ca10y", label: "Canada 10-year", kind: "yield", pending: "no daily Canada 10-year yield on our price feed" },
  { key: "europe", label: "Europe (STOXX 600)", symbol: "^STOXX", kind: "index" },
  { key: "japan", label: "Japan (Nikkei 225)", symbol: "^N225", kind: "index" },
];

export type RawQuote = { price: number; prev: number | null; at: string | null };

export type MarketLineItem = {
  key: string;
  label: string;
  kind: MarketLineSpec["kind"];
  /** The level: index points, the exchange rate, or the yield in per cent. */
  value: number | null;
  /** The day's move: per cent for an index or a currency, percentage points for a yield. */
  change: number | null;
  changeUnit: "%" | "pt";
  /** When the quote is from (ISO). */
  asOf: string | null;
  /** Set when no source is wired for this figure. */
  pending?: string;
};

/** One figure of the line from its quote. A missing quote keeps the row with no value (never a guess). */
export function lineItem(spec: MarketLineSpec, q: RawQuote | null): MarketLineItem {
  const changeUnit = spec.kind === "yield" ? "pt" : "%";
  const base = { key: spec.key, label: spec.label, kind: spec.kind, changeUnit } as const;
  if (!spec.symbol) return { ...base, value: null, change: null, asOf: null, pending: spec.pending ?? "no source wired" };
  if (!q || !Number.isFinite(q.price)) return { ...base, value: null, change: null, asOf: null };
  const change = q.prev == null || !Number.isFinite(q.prev) || q.prev === 0 ? null : spec.kind === "yield" ? q.price - q.prev : (q.price / q.prev - 1) * 100;
  return { ...base, value: q.price, change: change == null ? null : Math.round(change * 100) / 100, asOf: q.at };
}

/** The newest quote time on the line (the line's own "as of"). */
export function lineAsOf(items: MarketLineItem[]): string | null {
  return items.map((i) => i.asOf).filter((x): x is string => Boolean(x)).sort().pop() ?? null;
}

export function fmtLineValue(i: MarketLineItem): string {
  if (i.value == null) return i.pending ? "source pending" : "n/a";
  if (i.kind === "yield") return `${i.value.toFixed(2)}%`;
  if (i.kind === "fx") return i.value.toFixed(4);
  return i.value.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

export function fmtLineChange(i: MarketLineItem): string {
  if (i.change == null) return "";
  const sign = i.change > 0 ? "+" : i.change < 0 ? "−" : "";
  return `${sign}${Math.abs(i.change).toFixed(2)}${i.changeUnit === "pt" ? " pt" : "%"}`;
}

// ── Levels ────────────────────────────────────────────────────────

export type BroadGroup = "S&P 500" | "Nasdaq" | "Small caps";
export const BROAD_GROUPS: BroadGroup[] = ["S&P 500", "Nasdaq", "Small caps"];

/**
 * Is this instrument one of the three broad-market INDEXES? The ETFs that
 * track them (SPY, QQQ, IWM) are deliberately NOT broad: the team wants index
 * levels at a glance and the ETF levels one click deeper.
 */
export function broadGroup(instrument: string): BroadGroup | null {
  const s = instrument.trim().toUpperCase().replace(/^\$|^\^/, "");
  if (/^(SPX|GSPC|S&P ?500|S&P 500 INDEX|S&P)$/.test(s)) return "S&P 500";
  if (/^(NDX|COMPQ|IXIC|NASDAQ|NASDAQ[- ]?100|NASDAQ COMPOSITE)$/.test(s)) return "Nasdaq";
  if (/^(RUT|RTY|RUSSELL|RUSSELL ?2000|SMALL[- ]CAPS?|S&P ?600)$/.test(s)) return "Small caps";
  return null;
}

/** The ETF that tracks each broad index, and the size above which a level is the INDEX's, not the ETF's. */
const ETF_OF: Record<BroadGroup, { etf: string; index: string; indexAbove: number }> = {
  // SPY trades near a tenth of the S&P 500, QQQ near a fortieth of the Nasdaq-100, IWM near a tenth of the Russell 2000.
  "S&P 500": { etf: "SPY", index: "S&P 500", indexAbove: 2000 },
  Nasdaq: { etf: "QQQ", index: "Nasdaq-100", indexAbove: 5000 },
  "Small caps": { etf: "IWM", index: "Russell 2000", indexAbove: 1000 },
};

/** The first number in a level as written ("2,450-2,480" gives 2450). Null when there is none. */
export function levelNumber(value: string): number | null {
  const m = value.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/**
 * The instrument a FUNDSTRAT level is really about. Until 2026-11-30 the
 * extractor filed "Russell 2000" under IWM, and a note can quote either the
 * index or the ETF, so the stored code alone cannot say which. The level's own
 * size can: an "IWM" level of 2,450 is the Russell 2000 index (IWM trades near
 * 250). A level of ETF size stays the ETF, flagged `etfFor` so the page can
 * still bring the technician's view up front when no index level is on file.
 */
export function fundstratInstrument(subject: string, value: string): { instrument: string; etfFor?: BroadGroup } {
  const s = subject.trim().toUpperCase();
  for (const group of BROAD_GROUPS) {
    const spec = ETF_OF[group];
    if (s !== spec.etf) continue;
    const n = levelNumber(value);
    if (n != null && n >= spec.indexAbove) return { instrument: spec.index };
    return { instrument: s, etfFor: group };
  }
  return { instrument: subject };
}

export type BriefLevel = {
  instrument: string;
  /** Set on a technician's ETF level (IWM, QQQ, SPY): the broad group it stands for when no index level is on file. */
  etfFor?: BroadGroup;
  /** Shown before the level when it is not the group's own index (e.g. "IWM"). */
  label?: string;
  kind: "support" | "resistance" | "target" | "other";
  value: string;
  note?: string;
  /** Whose level it is. */
  who: string;
  /** The date of the note or report it comes from. */
  date: string;
};

const WHO: Record<string, string> = { newton: "Mark Newton", lee: "Tom Lee" };
const KIND_ORDER: Record<BriefLevel["kind"], number> = { resistance: 0, target: 1, support: 2, other: 3 };

/**
 * Every level on file, attributed and dated: the Fundstrat levels as served by
 * /api/fundstrat-view (already the newest per author, instrument and kind) and
 * the levels in each listed source's NEWEST emailed report with a summary.
 */
export function collectLevels(fundstrat: ActiveLevel[], reports: StrategistReport[], sources: StrategistSource[] = STRATEGIST_SOURCES): BriefLevel[] {
  const out: BriefLevel[] = [];
  for (const l of fundstrat) {
    if (!l.subject || !l.value) continue;
    const inst = fundstratInstrument(l.subject, l.value);
    out.push({ instrument: inst.instrument, ...(inst.etfFor ? { etfFor: inst.etfFor } : {}), kind: l.kind, value: l.value, ...(l.note ? { note: l.note } : {}), who: WHO[l.author] ?? l.author, date: l.noteDate });
  }
  for (const s of sources) {
    if (s.fundstrat) continue;
    const newest = reportsFor(s, reports, sources).find((r) => r.source !== "note" && r.summary);
    for (const l of newest?.summary?.levels ?? []) {
      if (!l.instrument || !l.value) continue;
      out.push({ instrument: l.instrument, kind: l.kind, value: l.value, ...(l.note ? { note: l.note } : {}), who: newest!.author || s.name, date: newest!.date });
    }
  }
  return out;
}

export type LevelsView = {
  broad: { group: BroadGroup; levels: BriefLevel[] }[];
  /** Everything else, by instrument (QQQ, IWM, sectors, rates, single names). */
  other: { instrument: string; levels: BriefLevel[] }[];
  otherCount: number;
};

const byKindThenDate = (a: BriefLevel, b: BriefLevel) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.date.localeCompare(a.date) || a.who.localeCompare(b.who);

/**
 * Split the levels into the broad market (always all three groups, empty or
 * not) and the rest. A group shows its INDEX levels. When it has none, the
 * technicians' levels on the ETF that tracks it (a Fundstrat IWM / QQQ / SPY
 * level) are brought up front instead, each labelled with the ETF as given,
 * so the small-cap line is not empty while Newton's view sits a click deeper.
 * An ETF level named in a strategist's report always stays one click deeper.
 */
export function splitLevels(levels: BriefLevel[]): LevelsView {
  const promoted = new Set<BriefLevel>();
  const broad = BROAD_GROUPS.map((group) => {
    const index = levels.filter((l) => broadGroup(l.instrument) === group);
    if (index.length) return { group, levels: index.sort(byKindThenDate) };
    const etf = levels.filter((l) => l.etfFor === group);
    etf.forEach((l) => promoted.add(l));
    return { group, levels: etf.map((l) => ({ ...l, label: l.instrument.trim().toUpperCase() })).sort(byKindThenDate) };
  });
  const rest = levels.filter((l) => !broadGroup(l.instrument) && !promoted.has(l));
  const map = new Map<string, BriefLevel[]>();
  for (const l of rest) {
    const key = l.instrument.trim().toUpperCase();
    map.set(key, [...(map.get(key) ?? []), l]);
  }
  const other = [...map.entries()].map(([instrument, ls]) => ({ instrument, levels: ls.sort(byKindThenDate) })).sort((a, b) => a.instrument.localeCompare(b.instrument));
  return { broad, other, otherCount: rest.length };
}

/** "resistance 6,900 (50-day MA) · Mark Newton, Nov 25" without the date formatting (the page formats dates). */
export const levelText = (l: BriefLevel) => `${l.kind === "other" ? "level" : l.kind} ${l.value}${l.note ? ` (${l.note})` : ""}`;

// ── Earnings tab ──────────────────────────────────────────────────

/**
 * Market bellwethers whose results move the tape. A PLACEHOLDER list for the
 * team to confirm or edit: Yahoo symbols, since the dates come from the same
 * Yahoo earnings-date lookup the Brief already uses for names we do not hold.
 * Kept under 40 names (that lookup fetches at most 40 new dates per run).
 */
export const KEY_EARNINGS_NAMES: { symbol: string; name: string }[] = [
  { symbol: "AAPL", name: "Apple" },
  { symbol: "MSFT", name: "Microsoft" },
  { symbol: "NVDA", name: "Nvidia" },
  { symbol: "AMZN", name: "Amazon" },
  { symbol: "GOOGL", name: "Alphabet" },
  { symbol: "META", name: "Meta Platforms" },
  { symbol: "AVGO", name: "Broadcom" },
  { symbol: "TSLA", name: "Tesla" },
  { symbol: "JPM", name: "JPMorgan Chase" },
  { symbol: "BAC", name: "Bank of America" },
  { symbol: "GS", name: "Goldman Sachs" },
  { symbol: "LLY", name: "Eli Lilly" },
  { symbol: "UNH", name: "UnitedHealth" },
  { symbol: "JNJ", name: "Johnson & Johnson" },
  { symbol: "V", name: "Visa" },
  { symbol: "XOM", name: "Exxon Mobil" },
  { symbol: "WMT", name: "Walmart" },
  { symbol: "COST", name: "Costco" },
  { symbol: "HD", name: "Home Depot" },
  { symbol: "PG", name: "Procter & Gamble" },
  { symbol: "NFLX", name: "Netflix" },
  { symbol: "ORCL", name: "Oracle" },
  { symbol: "CRM", name: "Salesforce" },
  { symbol: "AMD", name: "Advanced Micro Devices" },
  { symbol: "MU", name: "Micron" },
  { symbol: "ADBE", name: "Adobe" },
  { symbol: "CAT", name: "Caterpillar" },
  { symbol: "NKE", name: "Nike" },
  { symbol: "FDX", name: "FedEx" },
  { symbol: "DIS", name: "Walt Disney" },
  { symbol: "RY.TO", name: "Royal Bank of Canada" },
  { symbol: "TD.TO", name: "TD Bank" },
  { symbol: "BMO.TO", name: "Bank of Montreal" },
  { symbol: "BNS.TO", name: "Scotiabank" },
  { symbol: "CM.TO", name: "CIBC" },
  { symbol: "NA.TO", name: "National Bank" },
  { symbol: "SHOP.TO", name: "Shopify" },
  { symbol: "CNR.TO", name: "Canadian National Railway" },
];

/** A listing-neutral root, so RY.TO, RY-T and RY compare equal. */
export const earningsRoot = (t: string) => t.trim().toUpperCase().replace(/(\.TO|-T)$/, "");

export type BookEarningsRow = { ticker: string; name?: string; bucket: "Portfolio" | "Watchlist" | "Suggested"; date: string };

export type BriefEarningsRow = {
  ticker: string;
  name?: string;
  date: string;
  /** "Held" = in our portfolio; "Watching" = watchlist or suggested; "Market" = a bellwether we do not track. */
  tag: "Held" | "Watching" | "Market";
};

/**
 * One list for the Earnings tab: our own names (from the Brief's calendar)
 * and the bellwethers with a date inside the window. A bellwether we already
 * track appears once, under our own tag. A name with no date is left out.
 */
export function earningsRows(book: BookEarningsRow[], marketDates: Record<string, string | null | undefined>, today: string, end: string, names: { symbol: string; name: string }[] = KEY_EARNINGS_NAMES): BriefEarningsRow[] {
  const out: BriefEarningsRow[] = [];
  const seen = new Set<string>();
  for (const r of book) {
    if (!r.date || r.date < today || r.date > end) continue;
    const root = earningsRoot(r.ticker);
    if (seen.has(root)) continue;
    seen.add(root);
    out.push({ ticker: r.ticker, ...(r.name ? { name: r.name } : {}), date: r.date, tag: r.bucket === "Portfolio" ? "Held" : "Watching" });
  }
  for (const n of names) {
    const d = marketDates[n.symbol];
    const root = earningsRoot(n.symbol);
    if (!d || d < today || d > end || seen.has(root)) continue;
    seen.add(root);
    out.push({ ticker: root, name: n.name, date: d, tag: "Market" });
  }
  const rank = { Held: 0, Watching: 1, Market: 2 } as const;
  return out.sort((a, b) => a.date.localeCompare(b.date) || rank[a.tag] - rank[b.tag] || a.ticker.localeCompare(b.ticker));
}
