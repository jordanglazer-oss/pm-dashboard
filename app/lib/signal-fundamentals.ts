/**
 * Loader for the signal grid's fundamentals (Nov 2026). One batched FactSet
 * pull for every individual stock we hold, watch or have staged as Suggested,
 * plus the P/E of every S&P 500 + TSX 60 constituent for the market and
 * sector medians.
 *
 * Redis: pm:signal-fundamentals — a PURE REGENERABLE CACHE (safe to nuke).
 * Reads pm:stocks, pm:stocks-suggested, pm:street-takeaways and the scoring
 * route's pm:factset-valband:<TICKER> caches READ-ONLY.
 * An empty or failed build never replaces a good saved copy. Feeds the signal
 * grid only — never a score, a weight or a trade.
 *
 * ONE BUILD A DAY (Nov 27 2026): the figures are rebuilt on the first open of
 * the page each Eastern day and saved; every later open that day reads the
 * saved copy with no FactSet call. Two tiny keys guard that, both expire on
 * their own and nothing is ever deleted:
 *   pm:signal-fundamentals:lock    SET NX, 4 min (shortened to 1 s when the
 *                                  rebuild ends) — one rebuild at a time.
 *   pm:signal-fundamentals:failed  30 min — a failed rebuild is not retried on
 *                                  every page open (a manual Refresh ignores it).
 */

import { getRedis } from "./redis";
import { createLogger } from "./logger";
import { crossSectional, factsetConfigured } from "./factset";
import { resolveFactsetId } from "./factset-symbols";
import { SP500, TSX60, universeTickers } from "./factor-constituents";
import { normalizeFactsetSector } from "./factset-fundamentals";
import { SIGNAL_CONFIG } from "./signal-config";
import { deriveFundamentals, listingOf, median, usablePe, type MedianInfo, type NameFundamentals, type RawFundamentals, type SignalFundamentals } from "./signal-fundamentals-shared";

const log = createLogger("Signal-fundamentals");
export const SIGNAL_FUNDAMENTALS_KEY = "pm:signal-fundamentals";
const LOCK_KEY = "pm:signal-fundamentals:lock";
const FAILED_KEY = "pm:signal-fundamentals:failed";
const LOCK_SECONDS = 240;
const RETRY_AFTER_SECONDS = 30 * 60;
const CHUNK = 40;
const PAUSE_MS = 250;

// All of these are already validated on our FactSet entitlement (factset-fundamentals.ts, growth-score.ts).
const F = {
  pe: "FG_PE",
  mktVal: "FG_MKT_VALUE",
  sector: "FG_GICS_SECTOR",
  debt: "FF_DEBT(ANN,0)",
  cash: "FF_CASH_ST(ANN,0)",
  ebitdaLtm: "FF_EBITDA_OPER(LTM,0)",
  ebitdaAnn: "FF_EBITDA_OPER(ANN,0)",
  operIncLtm: "FF_OPER_INC(LTM,0)",
  intExp: "FF_INT_EXP_DEBT(ANN,0)",
  fcfLtm: "FF_FREE_CF(LTM,0)",
  salesLtm: "FF_SALES(LTM,0)",
  salesLtm4: "FF_SALES(LTM,-4)",
  roic: "FF_ROIC(ANN,0)",
  ltg: "FE_ESTIMATE(LTG,MEAN,ANN_ROLL,0,NOW,'')",
  // Forward P/E = price ÷ consensus EPS, next 12 months; earnings growth = next vs last 12 months.
  price: "P_PRICE",
  epsNtm: "FE_ESTIMATE(EPS,MEAN,NTMA,0,NOW,'')",
  epsLtmA: "FE_ESTIMATE(EPS,MEAN,LTMA,0,NOW,'')",
} as const;

type Raw = Record<string, Record<string, unknown>>;

async function pull(ids: string[], formulas: string[]): Promise<{ data: Raw; failedChunks: number }> {
  const data: Raw = {};
  let failedChunks = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        Object.assign(data, await crossSectional(chunk, formulas));
        ok = true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/returned 429/.test(msg) && attempt < 2) await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        else {
          log.warn(`chunk of ${chunk.length} failed:`, msg.slice(0, 160));
          break;
        }
      }
    }
    if (!ok) failedChunks++;
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  return { data, failedChunks };
}

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export async function readSignalFundamentals(): Promise<SignalFundamentals | null> {
  try {
    const raw = await (await getRedis()).get(SIGNAL_FUNDAMENTALS_KEY);
    const v = raw ? (JSON.parse(raw) as SignalFundamentals) : null;
    return v && typeof v === "object" && v.names ? v : null;
  } catch {
    return null;
  }
}

// ── one rebuild at a time, once a day ─────────────────────────────

/** Take the rebuild lock. False when another request already holds it. */
export async function takeRefreshLock(): Promise<boolean> {
  try {
    const got = await (await getRedis()).set(LOCK_KEY, new Date().toISOString(), { NX: true, EX: LOCK_SECONDS });
    return got !== null;
  } catch {
    return false; // Redis unreachable: do not start a build nothing can save
  }
}

/** Is a rebuild running right now (the lock has not expired)? */
export async function refreshRunning(): Promise<boolean> {
  try {
    return (await (await getRedis()).exists(LOCK_KEY)) > 0;
  } catch {
    return false;
  }
}

/** The last failed rebuild in the past 30 minutes, if any. */
export async function recentFailure(): Promise<string | null> {
  try {
    return await (await getRedis()).get(FAILED_KEY);
  } catch {
    return null;
  }
}

/** Build under the lock the caller already holds; a failure is remembered for 30 minutes. Never throws. */
export async function rebuildAndRecord(): Promise<{ ok: boolean; error?: string }> {
  try {
    await buildSignalFundamentals();
    return { ok: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.warn("rebuild failed:", error);
    try {
      await (await getRedis()).set(FAILED_KEY, error.slice(0, 300), { EX: RETRY_AFTER_SECONDS });
    } catch {
      /* best effort */
    }
    return { ok: false, error };
  } finally {
    // Hand the lock back by letting it lapse in a second (no DEL anywhere in this file).
    try {
      await (await getRedis()).expire(LOCK_KEY, 1);
    } catch {
      /* it expires on its own within 4 minutes */
    }
  }
}

export type FundamentalsDebug = { raws: Record<string, RawFundamentals>; notOnFactset: string[]; requested: number };

type Band = { median?: number; n?: number; fetchedAt?: string };

export async function buildSignalFundamentals(debug?: FundamentalsDebug): Promise<SignalFundamentals> {
  if (!factsetConfigured()) throw new Error("FactSet is not configured for this deployment");
  const redis = await getRedis();
  const [stocksRaw, suggestedRaw, streetRaw, priorRaw] = await Promise.all([redis.get("pm:stocks"), redis.get("pm:stocks-suggested"), redis.get("pm:street-takeaways"), redis.get(SIGNAL_FUNDAMENTALS_KEY)]);
  const parse = <T,>(raw: string | null, d: T): T => {
    try {
      return raw ? (JSON.parse(raw) as T) : d;
    } catch {
      return d;
    }
  };
  type S = { ticker: string; instrumentType?: string };
  const all = [...parse<S[]>(stocksRaw, []), ...parse<S[]>(suggestedRaw, [])].filter((x) => x?.ticker && (!x.instrumentType || x.instrumentType === "stock"));
  const tickers = Array.from(new Set(all.map((x) => x.ticker.toUpperCase())));
  const idOf = new Map<string, string>();
  for (const t of tickers) {
    const r = resolveFactsetId(t);
    if (r.source === "factset") idOf.set(t, r.id);
  }
  const notes: string[] = [];
  const cfg = SIGNAL_CONFIG.medians;

  // 1. The universe's P/E → a median per market (S&P 500, TSX 60) and per sector (both together).
  const idsOf = (list: string[]) => new Set(list.map((t) => resolveFactsetId(t)).filter((r): r is { source: "factset"; id: string } => r.source === "factset").map((r) => r.id));
  const usIds = idsOf(SP500);
  const caIds = idsOf(TSX60);
  const uniIds = Array.from(new Set(universeTickers().map((t) => resolveFactsetId(t)).filter((r): r is { source: "factset"; id: string } => r.source === "factset").map((r) => r.id)));
  const uni = await pull(uniIds, [F.pe, F.sector]);
  const bySector: Record<string, number[]> = {};
  const allPe: number[] = [];
  const usPe: number[] = [];
  const caPe: number[] = [];
  for (const id of uniIds) {
    const pe = n(uni.data[id]?.[F.pe]);
    if (!usablePe(pe)) continue;
    allPe.push(pe);
    if (caIds.has(id)) caPe.push(pe);
    else if (usIds.has(id)) usPe.push(pe);
    const sec = normalizeFactsetSector(s(uni.data[id]?.[F.sector]));
    if (sec) (bySector[sec] ??= []).push(pe);
  }
  const info = (xs: number[], min: number): MedianInfo => {
    const m = xs.length >= min ? median(xs) : null;
    return { peMedian: m != null ? parseFloat(m.toFixed(1)) : null, names: xs.length };
  };
  const markets = { us: info(usPe, cfg.minUs), canada: info(caPe, cfg.minCanada) };
  const marketAll = info(allPe, cfg.minUs);
  if (markets.us.peMedian == null) notes.push(`S&P 500 P/E median not formed: only ${usPe.length} constituents returned a usable P/E.`);
  if (markets.canada.peMedian == null) notes.push(`TSX 60 P/E median not formed: only ${caPe.length} constituents returned a usable P/E.`);
  if (uni.failedChunks) notes.push(`${uni.failedChunks} request batch(es) for the market universe failed.`);
  const sectors: SignalFundamentals["sectors"] = {};
  for (const [sec, xs] of Object.entries(bySector)) {
    const m = median(xs);
    if (m != null && xs.length >= cfg.minSector) sectors[sec] = { peMedian: parseFloat(m.toFixed(1)), names: xs.length };
  }

  // 2. Our names.
  const ids = Array.from(new Set(idOf.values()));
  const mine = await pull(ids, Object.values(F));
  if (mine.failedChunks) notes.push(`${mine.failedChunks} request batch(es) for our names failed.`);

  // 3. Own 5-year average FORWARD multiples, from the FactSet analyst round-ups on file.
  const street = parse<Record<string, { date?: string; valuation?: { ntmPe?: number; ntmPeFiveYrAvg?: number; evEbitda?: number; evEbitdaFiveYrAvg?: number } }[]>>(streetRaw, {});
  const valuation = (t: string) => {
    const list = street[t] ?? street[t.replace(/-T$/, ".TO")] ?? street[t.replace(/\.TO$/, "-T")] ?? [];
    return [...list].filter((x) => x?.valuation && (x.valuation.ntmPeFiveYrAvg != null || x.valuation.evEbitdaFiveYrAvg != null)).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0] ?? null;
  };

  // 4. Own 5-year median TRAILING P/E: the monthly FG_PE history the scoring route pulls and caches for a week
  //    (pm:factset-valband:<TICKER>). Read-only here; when that cache has lapsed, the last value saved in OUR
  //    copy is carried forward with the day it was pulled, so its age stays visible.
  const prior = parse<SignalFundamentals | null>(priorRaw, null);
  const bandRaws = tickers.length ? await redis.mGet(tickers.map((t) => `pm:factset-valband:${t}`)).catch(() => [] as (string | null)[]) : [];
  const bands = new Map<string, Band>();
  tickers.forEach((t, i) => {
    const b = parse<Band | null>(bandRaws[i] ?? null, null);
    if (b && typeof b.median === "number" && b.median > 0) bands.set(t, b);
  });

  const names: Record<string, NameFundamentals> = {};
  let withData = 0;
  for (const t of tickers) {
    const id = idOf.get(t);
    const row = id ? mine.data[id] : undefined;
    if (!row) continue;
    const raw: RawFundamentals = {
      pe: n(row[F.pe]), mktVal: n(row[F.mktVal]), debt: n(row[F.debt]), cash: n(row[F.cash]), ebitdaLtm: n(row[F.ebitdaLtm]), ebitdaAnn: n(row[F.ebitdaAnn]),
      operIncLtm: n(row[F.operIncLtm]), intExp: n(row[F.intExp]), fcfLtm: n(row[F.fcfLtm]), salesLtm: n(row[F.salesLtm]), salesLtm4: n(row[F.salesLtm4]),
      roic: n(row[F.roic]), ltg: n(row[F.ltg]), sector: normalizeFactsetSector(s(row[F.sector])),
      price: n(row[F.price]), epsNtm: n(row[F.epsNtm]), epsLtmA: n(row[F.epsLtmA]),
    };
    // Market benchmark by listing: the TSX 60 for a Canadian listing, the S&P 500 otherwise.
    const listing = listingOf(t);
    const mkt = listing === "canada" ? markets.canada : markets.us;
    const sec = raw.sector ? sectors[raw.sector] : undefined;
    const d = deriveFundamentals(raw, mkt.peMedian, sec?.peMedian ?? null);
    d.marketLabel = listing === "canada" ? "TSX 60" : "S&P 500";
    d.marketNames = mkt.names;
    d.sectorNames = sec?.names ?? null;
    const v = valuation(t);
    if (v?.valuation) {
      d.ntmPe = v.valuation.ntmPe ?? null;
      d.forwardPE5yAvg = v.valuation.ntmPeFiveYrAvg ?? null;
      d.evEbitdaForHistory = v.valuation.evEbitda ?? null;
      d.evEbitda5yAvg = v.valuation.evEbitdaFiveYrAvg ?? null;
      d.valuationAsOf = v.date ?? null;
    }
    const band = bands.get(t);
    const was = prior?.names?.[t];
    if (band) {
      d.trailingPe5yMedian = parseFloat((band.median as number).toFixed(1));
      d.trailingPe5yAsOf = band.fetchedAt ? band.fetchedAt.slice(0, 10) : null;
      d.trailingPe5yMonths = typeof band.n === "number" ? band.n : null;
    } else if (was?.trailingPe5yMedian != null) {
      d.trailingPe5yMedian = was.trailingPe5yMedian;
      d.trailingPe5yAsOf = was.trailingPe5yAsOf ?? null;
      d.trailingPe5yMonths = was.trailingPe5yMonths ?? null;
    }
    if (d.pe != null || d.fcfMargin != null || d.roic != null) withData++;
    names[t] = d;
    if (debug) debug.raws[t] = raw;
  }
  notes.push(`${withData} of ${tickers.length} names returned FactSet figures; ${tickers.length - idOf.size} are not on FactSet (kept on the existing source).`);

  if (debug) {
    debug.notOnFactset = tickers.filter((t) => !idOf.has(t));
    debug.requested = tickers.length;
  }
  const out: SignalFundamentals = { at: new Date().toISOString(), source: "FactSet", market: marketAll, markets, sectors, names, notes };
  // An empty build never replaces a good saved copy.
  if (withData > 0) await redis.set(SIGNAL_FUNDAMENTALS_KEY, JSON.stringify(out));
  else throw new Error("FactSet returned no figures for any name; the saved copy was kept");
  log.info(`built: ${withData} names, S&P 500 P/E ${markets.us.peMedian}, TSX 60 P/E ${markets.canada.peMedian}`);
  return out;
}
