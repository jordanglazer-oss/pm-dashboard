/**
 * Next earnings dates for the book, kept live (Nov 30 2026) — the loader.
 *
 * Covers every Portfolio + Watchlist INDIVIDUAL STOCK. Each ticker is looked
 * up at most once per Eastern day (the first request of the day does it, as
 * the signal grid does for its FactSet figures):
 *   - Yahoo's next earnings date: the same lookup the Brief calendar uses;
 *   - FactSet's next report date, as a CANDIDATE: the formulas in
 *     FACTSET_EARNINGS_DATE_CANDIDATES are tried in order and the first one
 *     that returns a plausible FUTURE date is used. None of them has been
 *     confirmed on our entitlement yet (check with
 *     GET /api/admin/earnings-dates-check); until one answers, Yahoo stands.
 *
 * Stored ONLY in the regenerable cache `pm:earnings-dates` (which already held
 * Yahoo dates for names outside the book), read-merge-write of the tickers
 * fetched. NOTHING is written to pm:stocks. `pm:earnings-dates:lock` (SET NX,
 * 2 minutes) stops two tabs from both fetching. A failed lookup keeps the
 * last known date and when it was fetched. Never throws.
 */

import { getRedis } from "./redis";
import { createLogger } from "./logger";
import { bookStocks, type Stock } from "./types";
import { isDirectStock } from "./holdings-earnings";
import { yahooClassShare } from "./yahoo-symbol";
import { EARNINGS_DATES_KEY, yahooCrumb, yahooEarningsLookup } from "./daily-summary/calendar";
import { crossSectional, crossSectionalDiagnostic, factsetConfigured, type FactsetValue } from "./factset";
import { resolveFactsetId } from "./factset-symbols";
import { easternDay, mergeLookup, needsDailyFetch, plausibleFactsetDate, parseFactsetDate, rowFor, type EarningsDateCache, type EarningsDateRow, type Lookup } from "./earnings-dates-shared";

const log = createLogger("Earnings-dates");
const LOCK_KEY = "pm:earnings-dates:lock";
const LOCK_SECONDS = 120;
const YAHOO_AT_A_TIME = 12;
const FACTSET_CHUNK = 40;

/**
 * FactSet formulas that MAY return the next expected report date. CANDIDATES:
 * none is confirmed on our entitlement. Tried in this order; a formula is only
 * used for a ticker when its value is a real date from today to 200 days out.
 * Once the check route shows which one works, keep that one and drop the rest.
 */
export const FACTSET_EARNINGS_DATE_CANDIDATES: readonly string[] = [];

/**
 * Tried on the preview on 2026-11-30 and REFUSED by FactSet for every ticker
 * (error 10003 "Invalid engine/method provided", or 107 "Unknown expression"),
 * so they are no longer asked for each day: Yahoo is the only source until a
 * working formula is found. To test another name without a deploy, open
 * /api/admin/earnings-dates-check?ticker=AAPL&formula=<the formula> (the
 * parameter can be repeated); when one returns a usable date, add it to
 * FACTSET_EARNINGS_DATE_CANDIDATES above.
 */
export const FACTSET_EARNINGS_DATE_REFUSED = [
  "FE_ESTIMATE(EPS,EXP_REPORT_DATE,QTR_ROLL,1,NOW,'')",
  "FE_ESTIMATE(EPS,EXP_REPORT_DATE,ANN_ROLL,1,NOW,'')",
  "FE_ESTIMATE(EPS,REPORT_DATE,QTR_ROLL,1,NOW,'')",
  "FE_EXP_REPORT_DATE(EPS,QTR_ROLL,1,NOW)",
] as const;

const toYahoo = (t: string) => yahooClassShare(t.endsWith("-T") ? t.replace(/-T$/, ".TO") : t.endsWith(".U") ? t.replace(/\.U$/, "-U.TO") : t);

type BookStock = { ticker: string; name: string; bucket: "Portfolio" | "Watchlist"; onFile: string | null };

async function readBook(): Promise<BookStock[]> {
  const raw = await (await getRedis()).get("pm:stocks");
  if (!raw) return [];
  const parsed = JSON.parse(raw) as Stock[] | { stocks?: Stock[] };
  const list = bookStocks(Array.isArray(parsed) ? parsed : (parsed?.stocks ?? []));
  return list
    .filter((s) => isDirectStock(s))
    .map((s) => ({ ticker: s.ticker.toUpperCase(), name: s.name, bucket: s.bucket as "Portfolio" | "Watchlist", onFile: s.healthData?.earningsDate ?? null }));
}

async function readCache(): Promise<EarningsDateCache> {
  try {
    const raw = await (await getRedis()).get(EARNINGS_DATES_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? (v as EarningsDateCache) : {};
  } catch {
    return {};
  }
}

/** FactSet's candidate answers for a set of tickers: the first plausible future date per ticker. Empty on any failure. */
async function factsetDates(tickers: string[], today: string): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  if (!factsetConfigured()) return out;
  const idOf = new Map<string, string>();
  for (const t of tickers) {
    const r = resolveFactsetId(t);
    if (r.source === "factset") idOf.set(r.id, t);
  }
  const ids = [...idOf.keys()];
  const formulas = [...FACTSET_EARNINGS_DATE_CANDIDATES];
  // With no confirmed formula nothing is asked of FactSet.
  for (let i = 0; formulas.length > 0 && i < ids.length; i += FACTSET_CHUNK) {
    try {
      const data = await crossSectional(ids.slice(i, i + FACTSET_CHUNK), formulas);
      for (const [id, values] of Object.entries(data)) {
        const t = idOf.get(id);
        if (!t) continue;
        let found: string | null = null;
        for (const f of formulas) {
          found = plausibleFactsetDate((values as Record<string, FactsetValue>)[f], today);
          if (found) break;
        }
        out[t] = found;
      }
    } catch (e) {
      log.warn("FactSet report dates failed (Yahoo stands):", e instanceof Error ? e.message.slice(0, 160) : e);
      return out;
    }
  }
  return out;
}

export type BookEarningsDates = {
  today: string;
  rows: EarningsDateRow[];
  /** How many tickers were looked up by THIS request (0 on every later request that day). */
  fetched: number;
  /** Another request holds the lock: the dates shown are the saved ones and today's lookup is under way. */
  refreshing: boolean;
  error?: string;
};

/**
 * The book's next earnings dates. Looks up the tickers that are due (once per
 * Eastern day each; `force` looks up all of them), saves them to the cache,
 * and returns one row per book stock.
 */
export async function loadBookEarningsDates(opts: { force?: boolean } = {}): Promise<BookEarningsDates> {
  const today = easternDay(Date.now());
  let book: BookStock[] = [];
  try {
    book = await readBook();
  } catch (e) {
    return { today, rows: [], fetched: 0, refreshing: false, error: e instanceof Error ? e.message : String(e) };
  }
  let cache = await readCache();
  const due = book.filter((s) => opts.force || needsDailyFetch(cache[s.ticker], today)).map((s) => s.ticker);
  let fetched = 0;
  let refreshing = false;
  let error: string | undefined;

  if (due.length) {
    try {
      const redis = await getRedis();
      const got = await redis.set(LOCK_KEY, new Date().toISOString(), { NX: true, EX: LOCK_SECONDS });
      if (got === null) refreshing = true;
      else {
        try {
          const nowIso = new Date().toISOString();
          const auth = await yahooCrumb();
          const lookups = new Map<string, Lookup>();
          for (let i = 0; i < due.length; i += YAHOO_AT_A_TIME) {
            const chunk = due.slice(i, i + YAHOO_AT_A_TIME);
            const res = await Promise.all(chunk.map((t) => (auth ? yahooEarningsLookup(toYahoo(t), auth) : Promise.resolve({ ok: false, date: null }))));
            chunk.forEach((t, k) => lookups.set(t, { yahooOk: res[k].ok, yahoo: res[k].date, ...(res[k].ok ? {} : { error: auth ? "Yahoo did not answer" : "Yahoo sign-in failed" }) }));
          }
          const fs = await factsetDates(due, today);
          for (const [t, d] of Object.entries(fs)) {
            const l = lookups.get(t);
            if (l) l.factset = d;
          }
          // Re-read right before the write so another writer's entries (the Brief calendar's own lookups) are kept.
          const fresh = await readCache();
          for (const t of due) fresh[t] = mergeLookup(fresh[t] ?? cache[t], lookups.get(t) ?? { yahooOk: false, yahoo: null, error: "not looked up" }, nowIso, today);
          await redis.set(EARNINGS_DATES_KEY, JSON.stringify(fresh));
          cache = fresh;
          fetched = due.length;
        } finally {
          // Let the lock lapse quickly once the work is done (no DEL: it expires on its own).
          await redis.expire(LOCK_KEY, 1).catch(() => {});
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      log.warn("lookup failed; showing the saved dates:", error);
    }
  }

  const rows = book.map((s) => rowFor(s, cache[s.ticker], today));
  return { today, rows, fetched, refreshing, ...(error ? { error } : {}) };
}

/** The live date per upper-cased ticker (null when none is upcoming), for the calendar builder. */
export function datesByTicker(rows: EarningsDateRow[]): Record<string, string | null> {
  return Object.fromEntries(rows.map((r) => [r.ticker.toUpperCase(), r.date]));
}

export type EarningsDateCheck = {
  ticker: string;
  yahooSymbol: string;
  yahoo: { ok: boolean; date: string | null };
  factsetId: string | null;
  factset: { formula: string; raw: FactsetValue; asDate: string | null; usable: string | null; error: number; errorMessage?: string }[];
  factsetError?: string;
  onStockRecord: string | null;
  inCache: EarningsDateCache[string] | null;
  wouldShow: EarningsDateRow;
};

/** READ-ONLY check of every source for a few tickers (writes nothing, takes no lock). */
export async function checkEarningsDates(tickers: string[], tryFormulas: string[] = []): Promise<{ today: string; candidates: string[]; rows: EarningsDateCheck[] }> {
  const today = easternDay(Date.now());
  const book = await readBook().catch(() => [] as BookStock[]);
  const cache = await readCache();
  const auth = await yahooCrumb();
  const rows: EarningsDateCheck[] = [];
  // The confirmed formulas plus any passed in to try; with none, FactSet is not asked.
  const formulasToTry = [...new Set([...FACTSET_EARNINGS_DATE_CANDIDATES, ...tryFormulas])];
  for (const raw of tickers) {
    const ticker = raw.trim().toUpperCase();
    const stock = book.find((s) => s.ticker === ticker) ?? { ticker, name: ticker, bucket: "Watchlist" as const, onFile: null };
    const yahooSymbol = toYahoo(ticker);
    const yahoo = auth ? await yahooEarningsLookup(yahooSymbol, auth) : { ok: false, date: null };
    const res = resolveFactsetId(ticker);
    const factsetId = res.source === "factset" ? res.id : null;
    let factset: EarningsDateCheck["factset"] = [];
    let factsetError: string | undefined;
    if (!factsetConfigured()) factsetError = "FactSet is not set up on this copy of the site";
    else if (!factsetId) factsetError = res.source === "existing" ? res.reason : "no FactSet id";
    else if (!formulasToTry.length) factsetError = "no FactSet formula to try: add &formula=<name> to test one";
    else {
      try {
        const diag = await crossSectionalDiagnostic(factsetId, formulasToTry);
        factset = diag.map((d) => ({ formula: d.formula, raw: d.value, asDate: parseFactsetDate(d.value), usable: plausibleFactsetDate(d.value, today), error: d.error, ...(d.errorMessage ? { errorMessage: d.errorMessage } : {}) }));
      } catch (e) {
        factsetError = e instanceof Error ? e.message.slice(0, 200) : String(e);
      }
    }
    const firstUsable = factset.find((f) => f.usable)?.usable ?? null;
    const entry = mergeLookup(undefined, { yahooOk: yahoo.ok, yahoo: yahoo.date, ...(factset.length ? { factset: firstUsable } : {}) }, new Date().toISOString(), today);
    rows.push({ ticker, yahooSymbol, yahoo, factsetId, factset, ...(factsetError ? { factsetError } : {}), onStockRecord: stock.onFile, inCache: cache[ticker] ?? null, wouldShow: rowFor(stock, yahoo.ok || firstUsable ? entry : cache[ticker], today) });
  }
  return { today, candidates: formulasToTry, rows };
}
