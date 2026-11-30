/**
 * Loader for the signal grid's fundamentals (Nov 2026). One batched FactSet
 * pull for every individual stock we hold, watch or have staged as Suggested,
 * plus the P/E of every S&P 500 + TSX 60 constituent for the market and
 * sector medians.
 *
 * Redis: pm:signal-fundamentals — a PURE REGENERABLE CACHE (safe to nuke).
 * Reads pm:stocks and pm:stocks-suggested READ-ONLY. The "vs its own 5-year
 * average" rows come from the dashboard's own monthly histories
 * (signal-history.ts, pm:signal-history) — no longer from emailed FactSet
 * round-ups or the scoring route's cache.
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
import { CURRENCY_FORMULAS, ccy, currencyBasis, deriveFundamentals, easternDay, isFinancial, listingCurrency, listingOf, median, usablePe, type MedianInfo, type NameFundamentals, type RawFundamentals, type SignalFundamentals } from "./signal-fundamentals-shared";
import { readSignalHistory, refreshHistories, type HistoryStore, type HistoryTarget } from "./signal-history";
import { fxHistory } from "./range-attribution-load";

const log = createLogger("Signal-fundamentals");
/** What the overnight history job needs for one name, in a form that can be saved. */
export type StoredHistoryTarget = { ticker: string; id: string; financial: boolean; priceCcy: string | null; estCcy: string | null; fundCcy: string | null };
export const HISTORY_TARGETS_KEY = "pm:signal-history:targets";

/** The saved list as history targets, with each month's USD/CAD for the currency factors. Empty when the grid has not been built yet. */
export async function loadHistoryTargets(): Promise<HistoryTarget[]> {
  const redis = await getRedis();
  const raw = await redis.get(HISTORY_TARGETS_KEY).catch(() => null);
  let list: StoredHistoryTarget[] = [];
  try {
    const v = raw ? (JSON.parse(raw) as { targets?: StoredHistoryTarget[] }) : null;
    list = Array.isArray(v?.targets) ? v.targets.filter((t) => t && typeof t.ticker === "string" && typeof t.id === "string") : [];
  } catch {
    list = [];
  }
  if (!list.length) return [];
  const fx = await usdCadSeries().catch(() => ({ latest: null as number | null, byMonth: {} as Record<string, number> }));
  return list.map((t) => {
    const at = (other: string | null, what: string) => (month: string) => currencyBasis(t.priceCcy, other, fx.byMonth[month] ?? fx.latest, what).factor;
    return { ticker: t.ticker, id: t.id, financial: t.financial, estFactorAt: at(t.estCcy, "estimates"), fundFactorAt: at(t.fundCcy, "reported figures") };
  });
}

/**
 * The currency of FactSet's estimates and price targets: the currency of the SECURITY (the listing),
 * confirmed by the PM on 2026-11-30 ("the factset street target and general info is quoted in the
 * currency of the security itself"). FactSet itself does not report it and ignores a currency
 * argument on FE_ESTIMATE. So Celestica's C$626.91 target and its estimates sit beside its C$ price
 * with no conversion; only the REPORTED figures (FF_CURN_DOC) may be in another currency.
 */
function estimateCurrency(priceCcy: string | null): string | null {
  return priceCcy;
}

export const SIGNAL_FUNDAMENTALS_KEY = "pm:signal-fundamentals";
const LOCK_KEY = "pm:signal-fundamentals:lock";
const FAILED_KEY = "pm:signal-fundamentals:failed";
const LOCK_SECONDS = 240;
const RETRY_AFTER_SECONDS = 30 * 60;
/** How long one rebuild may spend on the 5-year histories (the lock lasts 240 s; today's figures take well under a minute). */
const HISTORY_BUDGET_MS = 190_000;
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
    // Today's figures are saved first; the 5-year histories that are due then fill in for as long as the lock allows.
    await buildSignalFundamentals(undefined, { historyUntil: Date.now() + HISTORY_BUDGET_MS });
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

type Medians = { markets: { us: MedianInfo; canada: MedianInfo }; sectors: SignalFundamentals["sectors"] };

/** One name's figures from its FactSet rows, read against its market and sector medians. Shared by the daily build and the fill of new names. */
function deriveName(t: string, row: Record<string, unknown>, ccyRow: Record<string, unknown> | undefined, med: Medians, usdCad: number | null): { d: NameFundamentals; raw: RawFundamentals } {
  const firstCode = (list: readonly string[]) => {
    for (const f of list) {
      const c = ccy(ccyRow?.[f]);
      if (c) return c;
    }
    return null;
  };
  const priceCcy = firstCode(CURRENCY_FORMULAS.price) ?? listingCurrency(t);
  const raw: RawFundamentals = {
    pe: n(row[F.pe]), mktVal: n(row[F.mktVal]), debt: n(row[F.debt]), cash: n(row[F.cash]), ebitdaLtm: n(row[F.ebitdaLtm]), ebitdaAnn: n(row[F.ebitdaAnn]),
    operIncLtm: n(row[F.operIncLtm]), intExp: n(row[F.intExp]), fcfLtm: n(row[F.fcfLtm]), salesLtm: n(row[F.salesLtm]), salesLtm4: n(row[F.salesLtm4]),
    roic: n(row[F.roic]), ltg: n(row[F.ltg]), sector: normalizeFactsetSector(s(row[F.sector])),
    price: n(row[F.price]), epsNtm: n(row[F.epsNtm]), epsLtmA: n(row[F.epsLtmA]),
    priceCcy,
    // Estimates and targets are quoted in the security's own currency (PM-confirmed); see estimateCurrency.
    estCcy: estimateCurrency(priceCcy),
    fundCcy: firstCode(CURRENCY_FORMULAS.fundamentals),
  };
  // Market benchmark by listing: the TSX 60 for a Canadian listing, the S&P 500 otherwise.
  const listing = listingOf(t);
  const mkt = listing === "canada" ? med.markets.canada : med.markets.us;
  const sec = raw.sector ? med.sectors[raw.sector] : undefined;
  const d = deriveFundamentals(raw, mkt.peMedian, sec?.peMedian ?? null, usdCad);
  d.marketLabel = listing === "canada" ? "TSX 60" : "S&P 500";
  d.marketNames = mkt.names;
  d.sectorNames = sec?.names ?? null;
  return { d, raw };
}

/** The individual stocks we hold, watch or have staged as Suggested (upper-cased tickers). Read-only. */
async function ourTickers(): Promise<string[]> {
  const redis = await getRedis();
  const [stocksRaw, suggestedRaw] = await Promise.all([redis.get("pm:stocks"), redis.get("pm:stocks-suggested")]);
  const parse = <T,>(raw: string | null, d: T): T => {
    try {
      return raw ? (JSON.parse(raw) as T) : d;
    } catch {
      return d;
    }
  };
  type S = { ticker: string; instrumentType?: string };
  const all = [...parse<S[]>(stocksRaw, []), ...parse<S[]>(suggestedRaw, [])].filter((x) => x?.ticker && (!x.instrumentType || x.instrumentType === "stock"));
  return Array.from(new Set(all.map((x) => x.ticker.toUpperCase())));
}

export type FundamentalsDebug = { raws: Record<string, RawFundamentals>; notOnFactset: string[]; requested: number };

/** USD/CAD: the latest close, and the last close of each month (YYYY-MM) for the 5-year histories. Empty when Yahoo does not answer. */
export async function usdCadSeries(): Promise<{ latest: number | null; byMonth: Record<string, number> }> {
  const since = new Date();
  since.setFullYear(since.getFullYear() - SIGNAL_CONFIG.history.years - 1);
  const fx = await fxHistory(since.toISOString().slice(0, 10));
  const byMonth: Record<string, number> = {};
  fx.dates.forEach((d, i) => (byMonth[d.slice(0, 7)] = fx.adj[i]));
  return { latest: fx.adj.length ? fx.adj[fx.adj.length - 1] : null, byMonth };
}

export type BuildOptions = {
  /** Pull the 5-year histories that are due until this moment (ms epoch). Omitted = use what is on file, pull nothing. */
  historyUntil?: number;
};

export async function buildSignalFundamentals(debug?: FundamentalsDebug, opts: BuildOptions = {}): Promise<SignalFundamentals> {
  if (!factsetConfigured()) throw new Error("FactSet is not configured for this deployment");
  const redis = await getRedis();
  const tickers = await ourTickers();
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

  // 3. Currencies, in a pull of its own (the formula names are candidates; a refusal here loses nothing else).
  //    The price's currency also follows from the listing; estimates and reported figures are only known if FactSet says.
  const ccyFormulas = [...CURRENCY_FORMULAS.price, ...CURRENCY_FORMULAS.estimates, ...CURRENCY_FORMULAS.fundamentals];
  const ccyPull = await pull(ids, ccyFormulas).catch(() => ({ data: {} as Raw, failedChunks: 1 }));
  const fx = await usdCadSeries().catch(() => ({ latest: null as number | null, byMonth: {} as Record<string, number> }));
  if (fx.latest == null) notes.push("USD/CAD was not available: figures in two currencies are not converted in this build.");

  // 4. The 5-year monthly histories already on file (pulled below when due).
  let history: HistoryStore | null = await readSignalHistory();

  const targets: HistoryTarget[] = [];
  const targetList: StoredHistoryTarget[] = [];
  const names: Record<string, NameFundamentals> = {};
  let withData = 0;
  for (const t of tickers) {
    const id = idOf.get(t);
    const row = id ? mine.data[id] : undefined;
    if (!row) continue;
    const { d, raw } = deriveName(t, row, id ? ccyPull.data[id] : undefined, { markets, sectors }, fx.latest);
    const h = history?.names?.[t];
    d.history = h ? { at: h.at, reads: h.reads } : null;
    if (id) {
      // Each month's own USD/CAD for the history; today's rate where a month is missing.
      const at = (other: string | null | undefined, what: string) => (month: string) => currencyBasis(raw.priceCcy, other, fx.byMonth[month] ?? fx.latest, what).factor;
      targets.push({ ticker: t, id, financial: isFinancial(raw.sector), estFactorAt: at(raw.estCcy, "estimates"), fundFactorAt: at(raw.fundCcy, "reported figures") });
      targetList.push({ ticker: t, id, financial: isFinancial(raw.sector), priceCcy: raw.priceCcy ?? null, estCcy: raw.estCcy ?? null, fundCcy: raw.fundCcy ?? null });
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
  const confirmed = Object.values(names).filter((x) => x.currency?.estimates && x.currency?.fundamentals).length;
  notes.push(confirmed ? `FactSet reported the currency of the estimates and the reported figures for ${confirmed} of ${Object.keys(names).length} names.` : "FactSet did not report the currency of the estimates or the reported figures (the currency formulas returned nothing): figures that put a price against them are marked \"currency not confirmed\".");
  const coverage = () => ({ done: Object.values(names).filter((x) => x.history?.reads?.trailingPe?.stat).length, of: targets.length });
  // Names that returned nothing today are not asked again until tomorrow (the page would otherwise ask for them on every open).
  const now = new Date();
  const tried: Record<string, string> = {};
  for (const t of tickers) if (!names[t]) tried[t] = easternDay(now);
  const out: SignalFundamentals = { at: now.toISOString(), source: "FactSet", market: marketAll, markets, sectors, names, notes, usdCad: fx.latest, historyCoverage: coverage(), tried };
  // An empty build never replaces a good saved copy.
  if (withData > 0) await redis.set(SIGNAL_FUNDAMENTALS_KEY, JSON.stringify(out));
  // The list the overnight history job works through (regenerable; safe to drop).
  if (withData > 0) await redis.set(HISTORY_TARGETS_KEY, JSON.stringify({ at: out.at, targets: targetList })).catch(() => undefined);
  else throw new Error("FactSet returned no figures for any name; the saved copy was kept");
  log.info(`built: ${withData} names, S&P 500 P/E ${markets.us.peMedian}, TSX 60 P/E ${markets.canada.peMedian}`);

  // 5. Pull the histories that are due, then save again with them. A failure here keeps what was just saved.
  if (SIGNAL_CONFIG.history.autoFill && opts.historyUntil && targets.length) {
    try {
      const run = await refreshHistories(targets, opts.historyUntil);
      history = run.store;
      for (const t of Object.keys(names)) {
        const h = history.names[t];
        if (h) names[t].history = { at: h.at, reads: h.reads };
      }
      if (run.note) out.notes.push(run.note);
      out.historyCoverage = coverage();
      if (run.pulled > 0) await redis.set(SIGNAL_FUNDAMENTALS_KEY, JSON.stringify(out));
    } catch (e) {
      log.warn("history refresh failed (today's figures were saved):", e instanceof Error ? e.message : e);
    }
  }
  return out;
}

// ── new names: pull only what today's copy is missing ─────────────

/** Most names pulled in one fill (two FactSet batches). */
export const MAX_FILL = 80;
const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,13}$/;

/** The names a fill would pull: ours plus the ones the page asked for, minus those with figures and those already tried today. Pure. */
export function missingNames(saved: Pick<SignalFundamentals, "names" | "tried">, ours: string[], asked: string[], today: string): string[] {
  const has = (t: string) => Boolean(saved.names[t] ?? saved.names[t.replace(/\.TO$/, "-T")] ?? saved.names[t.replace(/-T$/, ".TO")]);
  const want = Array.from(new Set([...ours, ...asked].map((t) => t.trim().toUpperCase()).filter((t) => TICKER_RE.test(t))));
  return want.filter((t) => !has(t) && saved.tried?.[t] !== today).slice(0, MAX_FILL);
}

/** The names today's copy lacks (ours, plus any the page asked for). Read-only. */
export async function namesToFill(saved: SignalFundamentals, asked: string[]): Promise<string[]> {
  const ours = await ourTickers().catch(() => [] as string[]);
  return missingNames(saved, ours, asked, easternDay(new Date()));
}

/**
 * Pull FactSet figures for the given names ONLY and add them to today's saved
 * copy, read against the medians already in it. A name pulled today is never
 * pulled again here; a name FactSet returns nothing for is marked tried for
 * the day. The copy is re-read right before the write and only gains names.
 * Runs under the rebuild lock the caller holds, and hands it back. Never throws.
 */
export async function fillAndRecord(list: string[]): Promise<{ ok: boolean; added: number; error?: string }> {
  try {
    if (!factsetConfigured()) throw new Error("FactSet is not configured for this deployment");
    const today = easternDay(new Date());
    const wanted = list.slice(0, MAX_FILL);
    const idOf = new Map<string, string>();
    for (const t of wanted) {
      const r = resolveFactsetId(t);
      if (r.source === "factset") idOf.set(t, r.id);
    }
    const ids = Array.from(new Set(idOf.values()));
    const none = { data: {} as Raw, failedChunks: 0 };
    const mine = ids.length ? await pull(ids, Object.values(F)) : none;
    const ccyPull = ids.length ? await pull(ids, [...CURRENCY_FORMULAS.price, ...CURRENCY_FORMULAS.estimates, ...CURRENCY_FORMULAS.fundamentals]).catch(() => none) : none;

    const redis = await getRedis();
    const saved = await readSignalFundamentals();
    // Only today's copy is added to: an older one is replaced whole by the daily rebuild.
    if (!saved || easternDay(saved.at) !== today) return { ok: true, added: 0 };
    const med: Medians = { markets: saved.markets ?? { us: saved.market, canada: saved.market }, sectors: saved.sectors ?? {} };
    const history = await readSignalHistory().catch(() => null);
    const names = { ...saved.names };
    const tried = { ...(saved.tried ?? {}) };
    let added = 0;
    for (const t of wanted) {
      if (names[t]) continue;
      const id = idOf.get(t);
      const row = id ? mine.data[id] : undefined;
      if (!row) {
        // A failed request is not "nothing on FactSet": leave the name to be asked again.
        if (!id || !mine.failedChunks) tried[t] = today;
        continue;
      }
      const { d } = deriveName(t, row, ccyPull.data[id!], med, saved.usdCad ?? null);
      const h = history?.names?.[t];
      d.history = h ? { at: h.at, reads: h.reads } : null;
      names[t] = d;
      added++;
    }
    await redis.set(SIGNAL_FUNDAMENTALS_KEY, JSON.stringify({ ...saved, names, tried }));
    log.info(`filled ${added} of ${wanted.length} new names`);
    return { ok: true, added };
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.warn("fill failed:", error);
    return { ok: false, added: 0, error };
  } finally {
    try {
      await (await getRedis()).expire(LOCK_KEY, 1);
    } catch {
      /* it expires on its own within 4 minutes */
    }
  }
}
