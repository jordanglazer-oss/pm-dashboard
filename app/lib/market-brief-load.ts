/**
 * Market Brief — the server-side loaders (Nov 27 2026). READ-ONLY apart from
 * the regenerable 24h cache `pm:earnings-dates` the Brief's calendar already
 * owns (Yahoo next-earnings dates for names not in pm:stocks).
 *
 *   - market line: the same Yahoo chart feed the Morning note snapshot and the
 *     regime read (no new provider);
 *   - our own names' earnings dates: the live once-a-day lookup
 *     (`loadBookEarningsDates`, also behind the Snapshot's card), passed into
 *     the calendar so both pages show the same date;
 *   - calendar: `buildCalendarSection` — the SAME loader the Brief's Earnings
 *     and Economic data cards use (pm:stocks, the Suggested store, FactSet
 *     recaps on file, the FRED release calendar, the FOMC dates). It does not
 *     depend on the AI-written brief having been generated;
 *   - market bellwethers' earnings dates: the Brief calendar's own Yahoo
 *     lookup (`earningsDatesFor`), for the names in KEY_EARNINGS_NAMES we do
 *     not already track.
 *
 * No model call, no option-price request. Never throws: a part that fails
 * comes back empty with a reason.
 */

import { buildCalendarSection, earningsDatesFor, type CalendarSection } from "./daily-summary/calendar";
import { createLogger } from "./logger";
import { datesByTicker, loadBookEarningsDates } from "./earnings-dates";
import { KEY_EARNINGS_NAMES, MARKET_LINE, earningsRoot, earningsRows, lineAsOf, lineItem, type BriefEarningsRow, type MarketLineItem, type RawQuote } from "./market-brief";

const log = createLogger("Market-brief");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";
export const CALENDAR_WINDOW_DAYS = 14;

async function quote(symbol: string): Promise<RawQuote | null> {
  try {
    const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`, { cache: "no-store", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const r = (await res.json())?.chart?.result?.[0];
    const price = r?.meta?.regularMarketPrice;
    if (typeof price !== "number" || !Number.isFinite(price)) return null;
    // Prior close = the last daily close BEFORE the bar the latest price sits in (as the Morning note does).
    const closes: number[] = (r?.indicators?.quote?.[0]?.close ?? []).filter((c: unknown): c is number => typeof c === "number" && Number.isFinite(c));
    const metaPrev = r?.meta?.chartPreviousClose;
    const prev = closes.length >= 2 ? closes[closes.length - 2] : typeof metaPrev === "number" ? metaPrev : null;
    const t = r?.meta?.regularMarketTime;
    return { price, prev, at: typeof t === "number" ? new Date(t * 1000).toISOString() : null };
  } catch {
    return null;
  }
}

export async function fetchMarketLine(): Promise<MarketLineItem[]> {
  const quotes = await Promise.all(MARKET_LINE.map((s) => (s.symbol ? quote(s.symbol) : Promise.resolve(null))));
  return MARKET_LINE.map((s, i) => lineItem(s, quotes[i]));
}

export type MarketBriefData = {
  generatedAt: string;
  line: MarketLineItem[];
  lineAsOf: string | null;
  /** The Brief's calendar section, unchanged (null when it could not be built). */
  calendar: CalendarSection | null;
  /** Our names plus the market bellwethers, for the Earnings tab. */
  earnings: BriefEarningsRow[];
  /** How many bellwethers we looked up, and how many came back with a date, so an empty tab can say why. */
  bellwethers: { listed: number; lookedUp: number; dated: number };
  errors: string[];
};

export async function loadMarketBrief(): Promise<MarketBriefData> {
  const errors: string[] = [];
  const [line, calendar] = await Promise.all([
    fetchMarketLine().catch((e) => {
      errors.push(`market line: ${e instanceof Error ? e.message : String(e)}`);
      return MARKET_LINE.map((s) => lineItem(s, null));
    }),
    // Our own names' dates come from the live lookup the Snapshot uses, so the two pages agree.
    loadBookEarningsDates()
      .then((d) => datesByTicker(d.rows))
      .catch(() => undefined)
      .then((bookDates) => buildCalendarSection(CALENDAR_WINDOW_DAYS, bookDates))
      .catch((e) => {
      log.warn("calendar failed:", e);
      errors.push(`calendar: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }),
  ]);

  const book = calendar?.earnings ?? [];
  const tracked = new Set(book.map((r) => earningsRoot(r.ticker)));
  const wanted = KEY_EARNINGS_NAMES.filter((n) => !tracked.has(earningsRoot(n.symbol))).map((n) => n.symbol);
  let dates: Record<string, string | null> = {};
  try {
    dates = await earningsDatesFor(wanted);
  } catch (e) {
    errors.push(`bellwether earnings dates: ${e instanceof Error ? e.message : String(e)}`);
  }
  const today = calendar?.today ?? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + CALENDAR_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);

  return {
    generatedAt: new Date().toISOString(),
    line,
    lineAsOf: lineAsOf(line),
    calendar,
    earnings: earningsRows(book, dates, today, end),
    bellwethers: { listed: KEY_EARNINGS_NAMES.length, lookedUp: wanted.length, dated: Object.values(dates).filter(Boolean).length },
    errors,
  };
}
