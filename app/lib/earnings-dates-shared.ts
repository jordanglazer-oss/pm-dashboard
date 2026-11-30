/**
 * Next earnings dates, kept live (Nov 30 2026) — the PURE parts: no I/O.
 *
 * The date on each stock's record (`healthData.earningsDate` in pm:stocks)
 * only changes when that stock's data is refreshed, so it goes stale and then
 * reads "no date on file". These helpers decide when a name's date is due for
 * a fresh lookup (once per Eastern day), how a fresh lookup is merged with
 * what is on file (a failed lookup keeps the last known date and when it was
 * fetched), and which date is shown when the sources disagree (the EARLIER
 * upcoming one, marked "sources differ" with both). A date is never invented.
 */

export type EarningsSource = "Yahoo" | "FactSet" | "Yahoo and FactSet" | "stock record";

/** One ticker's entry in the regenerable cache pm:earnings-dates. The two original fields (`date`, `fetchedAt`) keep their meaning. */
export type EarningsDateEntry = {
  /** The date the dashboard shows from the last successful lookup (YYYY-MM-DD), or null when the sources gave none. */
  date: string | null;
  /** When that lookup succeeded (ISO). */
  fetchedAt: string;
  source?: EarningsSource;
  /** Each source's own answer at that lookup. */
  yahoo?: string | null;
  factset?: string | null;
  /** The last lookup ATTEMPT (ISO), successful or not, so a failed one is not retried on every page open. */
  triedAt?: string;
  /** Why the last attempt failed, when it did. */
  failed?: string;
};

export type EarningsDateCache = Record<string, EarningsDateEntry>;

const ET = "America/New_York";
export const easternDay = (iso: string | number | Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: ET }).format(new Date(iso));
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A FactSet date further out than this is not a "next report date" we trust. */
export const FACTSET_MAX_DAYS_AHEAD = 200;

/** Is this ticker due for a lookup? Once per Eastern day: no entry, or the last attempt was on an earlier day. */
export function needsDailyFetch(entry: EarningsDateEntry | undefined, today: string): boolean {
  if (!entry) return true;
  const last = entry.triedAt ?? entry.fetchedAt;
  const t = Date.parse(last ?? "");
  if (!Number.isFinite(t)) return true;
  return easternDay(t) < today;
}

/**
 * A FactSet value read as a date. FactSet returns dates in several forms
 * ("2026-12-11", "12/11/2026", 20261211); anything else is not a date.
 */
export function parseFactsetDate(v: unknown): string | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 19000101 && v < 21000101) {
    const s = String(v);
    const d = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    return Number.isFinite(Date.parse(`${d}T00:00:00Z`)) ? d : null;
  }
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return Number.isFinite(Date.parse(`${t.slice(0, 10)}T00:00:00Z`)) ? t.slice(0, 10) : null;
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) {
    const d = `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
    return Number.isFinite(Date.parse(`${d}T00:00:00Z`)) ? d : null;
  }
  if (/^\d{8}$/.test(t)) return parseFactsetDate(Number(t));
  return null;
}

/** A FactSet date is used only when it is a real date from today to FACTSET_MAX_DAYS_AHEAD days out. */
export function plausibleFactsetDate(v: unknown, today: string): string | null {
  const d = parseFactsetDate(v);
  return d && d >= today && d <= addDays(today, FACTSET_MAX_DAYS_AHEAD) ? d : null;
}

export type Chosen = {
  /** The upcoming date to show, or null when no source has one. */
  date: string | null;
  source: EarningsSource | null;
  /** Set when Yahoo and FactSet both give an upcoming date and they are different. */
  differ?: { yahoo: string; factset: string };
};

/**
 * Which date to show. Only UPCOMING dates count (a date that has passed is
 * not a next earnings date). Yahoo and FactSet agreeing = that date; differing
 * = the earlier one, with both reported; one of them alone = that one; neither
 * = the date on the stock's record when it is still upcoming; else none.
 */
export function chooseDate(input: { yahoo?: string | null; factset?: string | null; onFile?: string | null }, today: string): Chosen {
  const up = (d: string | null | undefined) => (isDay(d) && d >= today ? d : null);
  const y = up(input.yahoo);
  const f = up(input.factset);
  if (y && f) {
    if (y === f) return { date: y, source: "Yahoo and FactSet" };
    return { date: y < f ? y : f, source: y < f ? "Yahoo" : "FactSet", differ: { yahoo: y, factset: f } };
  }
  if (y) return { date: y, source: "Yahoo" };
  if (f) return { date: f, source: "FactSet" };
  const o = up(input.onFile?.slice(0, 10));
  if (o) return { date: o, source: "stock record" };
  return { date: null, source: null };
}

export type Lookup = {
  /** Did the Yahoo request itself succeed (whatever it returned)? */
  yahooOk: boolean;
  yahoo: string | null;
  /** FactSet's answer, already checked for plausibility; undefined = FactSet was not asked or did not answer. */
  factset?: string | null;
  error?: string;
};

/**
 * Merge one lookup into the entry on file. A lookup counts as successful when
 * Yahoo answered or FactSet gave a date; then the entry is replaced. A FAILED
 * lookup keeps the last known date and its fetch date and only records the
 * attempt, so the page keeps showing what it had and does not retry until the
 * next day.
 */
export function mergeLookup(prev: EarningsDateEntry | undefined, got: Lookup, nowIso: string, today: string): EarningsDateEntry {
  const ok = got.yahooOk || Boolean(got.factset);
  if (!ok) {
    return { date: prev?.date ?? null, fetchedAt: prev?.fetchedAt ?? "", ...(prev?.source ? { source: prev.source } : {}), ...(prev?.yahoo !== undefined ? { yahoo: prev.yahoo } : {}), ...(prev?.factset !== undefined ? { factset: prev.factset } : {}), triedAt: nowIso, failed: got.error ?? "lookup failed" };
  }
  // When Yahoo failed but FactSet answered, keep Yahoo's last known answer for the comparison.
  const yahoo = got.yahooOk ? got.yahoo : (prev?.yahoo ?? null);
  const factset = got.factset === undefined ? (prev?.factset ?? null) : got.factset;
  const chosen = chooseDate({ yahoo, factset }, today);
  return { date: chosen.date, fetchedAt: nowIso, ...(chosen.source ? { source: chosen.source } : {}), yahoo, factset, triedAt: nowIso };
}

export type EarningsDateRow = {
  ticker: string;
  name: string;
  bucket: "Portfolio" | "Watchlist";
  /** The upcoming date shown, or null. */
  date: string | null;
  source: EarningsSource | null;
  /** When the shown date was fetched (ISO); null for a date taken from the stock's record. */
  fetchedAt: string | null;
  differ?: { yahoo: string; factset: string };
  /** A date on file that has already passed (so the gap is visible). */
  lastOnFile?: string;
  /** The last lookup failed; the date shown is the last known one. */
  stale?: string;
};

/** The row the pages show for one book stock, from its cache entry and the date on its record. */
export function rowFor(stock: { ticker: string; name?: string; bucket: "Portfolio" | "Watchlist"; onFile?: string | null }, entry: EarningsDateEntry | undefined, today: string): EarningsDateRow {
  const chosen = chooseDate({ yahoo: entry?.yahoo ?? (entry?.source === undefined || entry?.source === "Yahoo" ? entry?.date : null), factset: entry?.factset, onFile: stock.onFile }, today);
  const past = [entry?.date, stock.onFile?.slice(0, 10)].filter((d): d is string => isDay(d) && d < today).sort().pop();
  return {
    ticker: stock.ticker,
    name: stock.name || stock.ticker,
    bucket: stock.bucket,
    date: chosen.date,
    source: chosen.source,
    fetchedAt: chosen.source && chosen.source !== "stock record" && entry?.fetchedAt ? entry.fetchedAt : null,
    ...(chosen.differ ? { differ: chosen.differ } : {}),
    ...(!chosen.date && past ? { lastOnFile: past } : {}),
    ...(entry?.failed ? { stale: entry.failed } : {}),
  };
}
