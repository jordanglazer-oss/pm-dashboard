/**
 * Upcoming earnings dates for the stocks a mandate holds directly (Nov 2026,
 * Portfolio Snapshot). PURE: no I/O, stores nothing. Since Nov 30 2026 the
 * date comes from the live lookup (`/api/earnings-dates`: Yahoo, plus FactSet
 * when it answers, refreshed once a day) when a row for the stock is passed
 * in; without one it is the date on the stock's record
 * (`healthData.earningsDate` in pm:stocks), as before.
 *
 * Only individual stocks: ETFs, mutual funds and anything without a stock
 * record are left out, never guessed. A date on file that has already passed
 * is not an upcoming date; the holding is listed as having none on file.
 */

export type EarningsStock = { ticker: string; name?: string; instrumentType?: string; fundData?: unknown; healthData?: { earningsDate?: string } | null };
export type HeldLine = { symbol: string; name?: string };

export type EarningsRow = {
  symbol: string;
  name: string;
  /** YYYY-MM-DD, or null when no upcoming date is on file. */
  date: string | null;
  /** Calendar days from today (0 = today); null with no date. */
  daysAway: number | null;
  /** A date on file that has already passed (shown so the gap is visible). */
  lastOnFile?: string;
  /** Where the date comes from: "Yahoo", "FactSet", "Yahoo and FactSet" or "stock record". */
  source?: string;
  /** When the date was fetched (ISO); absent for a date taken from the stock's record. */
  fetchedAt?: string;
  /** Yahoo and FactSet gave different upcoming dates; the earlier one is shown. */
  differ?: { yahoo: string; factset: string };
};

/** One stock's row from the live lookup (the shape /api/earnings-dates returns). */
export type LiveEarningsDate = { ticker: string; date: string | null; source: string | null; fetchedAt: string | null; differ?: { yahoo: string; factset: string }; lastOnFile?: string };

/** Default look-ahead for the card: six weeks. */
export const EARNINGS_WINDOW_DAYS = 42;

const DAY = 86_400_000;
const isDay = (s: string | undefined | null): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** An individual stock: marked as one, or unmarked with no fund data. */
export function isDirectStock(s: EarningsStock | undefined): boolean {
  if (!s) return false;
  if (s.instrumentType) return s.instrumentType === "stock";
  return !s.fundData;
}

/**
 * One row per directly held stock: dated rows soonest first, then the ones
 * with no upcoming date on file (by name). `match` compares a model symbol
 * with a stock record's ticker (pass `tickerMatch`).
 */
export function holdingsEarnings(held: HeldLine[], stocks: EarningsStock[], today: string, match: (a: string, b: string) => boolean, live: LiveEarningsDate[] = []): EarningsRow[] {
  const rows: EarningsRow[] = [];
  const seen = new Set<string>();
  for (const h of held) {
    const s = stocks.find((x) => match(x.ticker, h.symbol));
    if (!s || !isDirectStock(s) || seen.has(s.ticker)) continue;
    seen.add(s.ticker);
    const raw = s.healthData?.earningsDate?.slice(0, 10);
    const name = h.name || s.name || h.symbol;
    // The live lookup has already chosen between its sources and the stock's record.
    const lv = live.find((x) => x.ticker.toUpperCase() === s.ticker.toUpperCase() || match(x.ticker, s.ticker));
    if (lv) {
      if (isDay(lv.date) && lv.date >= today) rows.push({ symbol: h.symbol, name, date: lv.date, daysAway: daysBetween(today, lv.date), ...(lv.source ? { source: lv.source } : {}), ...(lv.fetchedAt ? { fetchedAt: lv.fetchedAt } : {}), ...(lv.differ ? { differ: lv.differ } : {}) });
      else rows.push({ symbol: h.symbol, name, date: null, daysAway: null, ...(isDay(lv.lastOnFile) ? { lastOnFile: lv.lastOnFile } : isDay(raw) && raw < today ? { lastOnFile: raw } : {}) });
      continue;
    }
    if (isDay(raw) && raw >= today) rows.push({ symbol: h.symbol, name, date: raw, daysAway: daysBetween(today, raw), source: "stock record" });
    else rows.push({ symbol: h.symbol, name, date: null, daysAway: null, ...(isDay(raw) ? { lastOnFile: raw } : {}) });
  }
  return rows.sort((a, b) => {
    if (a.date && b.date) return a.date.localeCompare(b.date) || a.name.localeCompare(b.name);
    if (a.date) return -1;
    if (b.date) return 1;
    return a.name.localeCompare(b.name);
  });
}

/** The rows shown by default: dated rows inside the window. The rest sit behind "show all". */
export function withinWindow(rows: EarningsRow[], days = EARNINGS_WINDOW_DAYS): EarningsRow[] {
  return rows.filter((r) => r.daysAway != null && r.daysAway <= days);
}
