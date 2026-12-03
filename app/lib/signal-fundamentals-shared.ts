/**
 * Fundamentals behind the signal grid — pure types and maths (no I/O).
 * The loaders are signal-fundamentals.ts (today's figures) and
 * signal-history.ts (the 5-year monthly histories). Every figure is from
 * FactSet; a figure that cannot be formed is null and reads "no data" or
 * "source pending", never a guess.
 *
 * Nov 30 2026: every "vs its own 5-year average" comparison is computed here
 * from a monthly history, the same way for every name (median as the headline,
 * the average beside it), and every figure that puts a PRICE against an
 * ESTIMATE or a REPORTED number is checked for currency first.
 */

import { SIGNAL_CONFIG } from "./signal-config";

export type RawFundamentals = {
  pe?: number | null;
  mktVal?: number | null;
  debt?: number | null;
  cash?: number | null;
  ebitdaLtm?: number | null;
  ebitdaAnn?: number | null;
  operIncLtm?: number | null;
  intExp?: number | null;
  fcfLtm?: number | null;
  salesLtm?: number | null;
  salesLtm4?: number | null;
  roic?: number | null;
  ltg?: number | null;
  sector?: string | null;
  /** Latest price, and consensus EPS for the next / last 12 months (estimates basis). */
  price?: number | null;
  epsNtm?: number | null;
  epsLtmA?: number | null;
  /** ISO currency codes as FactSet reports them: the price, the estimates, the reported fundamentals. Null = FactSet did not say. */
  priceCcy?: string | null;
  estCcy?: string | null;
  fundCcy?: string | null;
};

export type Listing = "us" | "canada";

// ── own history ───────────────────────────────────────────────────

export type HistoryMetric = "trailingPe" | "forwardPe" | "evEbitda" | "pFcf";
export const HISTORY_METRICS: HistoryMetric[] = ["trailingPe", "forwardPe", "evEbitda", "pFcf"];
export const HISTORY_LABEL: Record<HistoryMetric, string> = { trailingPe: "Trailing P/E", forwardPe: "Forward P/E", evEbitda: "EV/EBITDA", pFcf: "Price to free cash flow" };

/** A 5-year monthly history, summarised. `months` = months used; `dropped` = months left out (a loss, a near-zero denominator, or no value). */
/** `months` = months in the median; `dropped` = months left out (a loss, zero or no figure); `high` = months above the upper limit, which count in the median but not in the average. */
export type HistoryStat = { median: number; average: number; months: number; dropped: number; first: string; last: string; high?: number; /** Fewer usable months than `minMonths`: shown, marked "short history" (the team's call, 2026-12-03). */ short?: true };
/** One metric's history for one name: the summary and the formula that produced it, or why there is none. */
/**
 * `basis: "filings"` = computed by the dashboard from SEC filings and month-end prices
 * (filings-history.ts) because FactSet refuses dated requests; `current` is then today's
 * multiple worked out the SAME way, so the comparison is like for like.
 */
export type HistoryRead = { stat?: HistoryStat; source?: string; pending?: string; basis?: "filings"; current?: number; /** The quarter `current` rests on (YYYY-MM-DD): filings lag an earnings release until the 10-Q / 10-K is filed. */ currentQuarter?: string };
export type NameHistory = { at: string; reads: Partial<Record<HistoryMetric, HistoryRead>> };

export type NameFundamentals = {
  sector: string | null;
  /** Trailing 12-month P/E (FactSet FG_PE). */
  pe: number | null;
  /** % above (+) or below (−) the median P/E of ITS OWN market: the TSX 60 for a Canadian listing, the S&P 500 otherwise. */
  peVsMarketPct: number | null;
  /** Which market that was, its median P/E, and how many companies formed it. */
  marketLabel?: string | null;
  marketPe?: number | null;
  marketNames?: number | null;
  /** % above or below the median P/E of its GICS sector (S&P 500 + TSX 60 together). */
  peVsSectorPct: number | null;
  sectorPe?: number | null;
  /** How many companies formed the sector median (a large number = a broad comparison). */
  sectorNames?: number | null;
  evEbitda: number | null;
  /** Market value ÷ free cash flow, last 12 months. Not formed for banks and insurers, or when free cash flow is not positive. */
  pFcf?: number | null;
  /** (Total debt − cash) ÷ EBITDA. Negative = net cash. */
  netDebtEbitda: number | null;
  /** Operating income ÷ interest expense. */
  interestCoverage: number | null;
  /** True when the company has no debt on file (coverage is not meaningful, and that is good). */
  noDebt: boolean;
  fcfMargin: number | null;
  roic: number | null;
  revenueGrowth: number | null;
  peg: number | null;
  /** Operating income ÷ sales, last 12 months, %. */
  operMargin?: number | null;
  /** Consensus EPS next 12 months vs last 12 months, %. */
  epsGrowth?: number | null;
  /** Price ÷ consensus EPS for the next 12 months, both in the price's currency. Null when it cannot be formed (`forwardPeNote` says why). */
  forwardPe?: number | null;
  forwardPeNote?: string | null;
  /** FactSet's latest price for this listing (the price side of the forward P/E), for a cross-check against the price on file. */
  factsetPrice?: number | null;
  /** Currencies as FactSet reported them. */
  currency?: { price: string | null; estimates: string | null; fundamentals: string | null };
  /** How the price was matched to the estimates / the reported figures: same currency, converted at USD/CAD, or FactSet did not say. */
  estBasis?: CurrencyState;
  fundBasis?: CurrencyState;
  /** Said once on the page when a conversion was made or could not be. */
  currencyNote?: string | null;
  /** The company's own 5-year monthly histories (signal-history.ts). */
  history?: NameHistory | null;
};

export type MedianInfo = { peMedian: number | null; names: number };

export type SignalFundamentals = {
  at: string;
  source: "FactSet";
  /** Every constituent together (kept for older readers). */
  market: MedianInfo;
  /** By listing: the S&P 500 and the TSX 60 on their own. */
  markets?: { us: MedianInfo; canada: MedianInfo };
  sectors: Record<string, { peMedian: number; names: number }>;
  names: Record<string, NameFundamentals>;
  notes: string[];
  /** USD/CAD used for any conversion in this build. */
  usdCad?: number | null;
  /** How many names have a 5-year history on file, of how many. */
  historyCoverage?: { done: number; of: number };
  /** Names asked of FactSet that returned nothing, with the Eastern day they were last tried (not asked again that day). */
  tried?: Record<string, string>;
  error?: string;
  /** Set by the route: a rebuild for today is running; ask again shortly. */
  refreshing?: boolean;
};

const pos = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const fin = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const round = (v: number, d = 2) => parseFloat(v.toFixed(d));

export function median(xs: number[]): number | null {
  const s = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** P/E values that can be ranked: positive and not absurd (a near-zero-earnings 900x is not a valuation). */
export const usablePe = (v: number | null | undefined): v is number => pos(v) && v < 150;

/** Banks, insurers and the like: debt, EBITDA, interest cover and free cash flow do not describe them (checked 2026-11-26: Goldman read a 102% cash-flow margin). */
export const isFinancial = (sector: string | null | undefined) => /financ/i.test(sector ?? "");

/** A Canadian listing by its ticker (`-T`, `.TO`, `-U.TO`, `.NE`, `.V`). Everything else is read against the S&P 500. */
export function listingOf(ticker: string): Listing {
  return /(-T|\.TO|\.NE|\.V|-NE|-V)$/i.test(ticker.trim()) ? "canada" : "us";
}

/** The Eastern calendar day (YYYY-MM-DD) of a moment. */
export function easternDay(at: Date | string): string {
  const d = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(d);
}

/** The saved figures are due a refresh when they were not built on today's Eastern day. */
export function needsDailyRefresh(savedAt: string | null | undefined, now: Date): boolean {
  if (!savedAt) return true;
  const built = easternDay(savedAt);
  return !built || built !== easternDay(now);
}

// ── currency ──────────────────────────────────────────────────────

/** A three-letter currency code, upper-cased; anything else is null. */
export function ccy(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(s) ? s : null;
}

/** Multiply an amount in `from` by this to state it in `to`. Only USD and CAD are converted (at `usdCad`, Canadian dollars per US dollar); any other pair is null. */
export function fxFactor(from: string | null | undefined, to: string | null | undefined, usdCad: number | null | undefined): number | null {
  const a = ccy(from), b = ccy(to);
  if (!a || !b) return null;
  if (a === b) return 1;
  if (!pos(usdCad)) return null;
  if (a === "USD" && b === "CAD") return usdCad;
  if (a === "CAD" && b === "USD") return 1 / usdCad;
  return null;
}

/** same = both sides in one currency; converted = USD/CAD applied; unconfirmed = FactSet did not report a currency; mismatch = two currencies that cannot be converted here. */
export type CurrencyState = "same" | "converted" | "unconfirmed" | "mismatch";
export type CurrencyBasis = { state: CurrencyState; /** Multiply the OTHER side by this to state it in the price's currency. Null on a mismatch. */ factor: number | null; note: string | null };

/**
 * How a figure in `otherCcy` (an estimate, a target, a reported number) is put
 * beside a price in `priceCcy`. Never guesses: with a code missing the figures
 * are used as they came and the state says so; two known currencies that are
 * not USD / CAD give no factor at all.
 */
/**
 * Stands for "FactSet does not say which currency this estimate / target is in, and it matters":
 * the listing is priced in one currency and the company reports in another. Checked on Celestica
 * (CLS-CA, 2026-11-30): FE_ESTIMATE returns the SAME number whether asked in 'USD', 'CAD' or '' for
 * both the EPS estimate and the price target, and no currency item exists for estimates. Such a
 * figure is never compared with the price.
 */
export const ESTIMATE_CCY_UNKNOWN = "UNKNOWN";

export function currencyBasis(priceCcy: string | null | undefined, otherCcy: string | null | undefined, usdCad: number | null | undefined, what = "figures"): CurrencyBasis {
  if (otherCcy === ESTIMATE_CCY_UNKNOWN) {
    return { state: "mismatch", factor: null, note: `source pending: the shares are priced in ${ccy(priceCcy) ?? "one currency"} and the company reports in another, and FactSet does not say which one the ${what} are in; they are not compared.` };
  }
  const p = ccy(priceCcy), o = ccy(otherCcy);
  if (!p || !o) return { state: "unconfirmed", factor: 1, note: null };
  if (p === o) return { state: "same", factor: 1, note: null };
  const f = fxFactor(o, p, usdCad);
  if (f == null) return { state: "mismatch", factor: null, note: `source pending: the price is in ${p} and the ${what} are in ${o}; they are not compared.` };
  return { state: "converted", factor: f, note: `The ${what} are in ${o}; converted to ${p} at USD/CAD ${(usdCad as number).toFixed(4)}.` };
}

/**
 * Two prices for the same listing from two sources. Within `tolerancePct` they
 * agree. When their ratio is USD/CAD (either way) they are the same price in
 * two currencies. Otherwise they simply disagree (one of them is out of date).
 */
export function priceCheck(onFile: number | null | undefined, factset: number | null | undefined, usdCad: number | null | undefined, tolerancePct: number = SIGNAL_CONFIG.currency.priceCheckPct): { state: "agree" | "currency" | "differ" | "unknown"; pct: number | null } {
  if (!pos(onFile) || !pos(factset)) return { state: "unknown", pct: null };
  const pct = round((onFile / factset - 1) * 100, 1);
  if (Math.abs(pct) <= tolerancePct) return { state: "agree", pct };
  if (pos(usdCad)) {
    const near = (x: number) => Math.abs(x - 1) * 100 <= 4;
    if (near(onFile / factset / usdCad) || near((onFile / factset) * usdCad)) return { state: "currency", pct };
  }
  return { state: "differ", pct };
}

/**
 * Forward P/E from price and next-12-month consensus EPS, both stated in the
 * price's currency (`estFactor` converts the estimate). When FactSet did not
 * report the currencies, a result far from the trailing P/E is left out and
 * the note says exactly that; with the currencies known it is kept.
 */
export function forwardPeOf(
  price: number | null | undefined,
  epsNtm: number | null | undefined,
  trailingPe: number | null,
  basis: CurrencyBasis = { state: "unconfirmed", factor: 1, note: null },
  sanity: { minOfTrailing: number; maxOfTrailing: number } = SIGNAL_CONFIG.forwardPeSanity,
): { value: number | null; note: string | null } {
  if (!pos(price) || !pos(epsNtm)) return { value: null, note: null };
  if (basis.factor == null) return { value: null, note: basis.note };
  const f = price / (epsNtm * basis.factor);
  if (!usablePe(f)) return { value: null, note: "Forward P/E left out: not a usable multiple." };
  if (basis.state === "unconfirmed" && trailingPe != null && (f < trailingPe * sanity.minOfTrailing || f > trailingPe * sanity.maxOfTrailing)) {
    return { value: null, note: `Forward P/E left out: ${round(f, 1)}x against a trailing ${round(trailingPe, 1)}x, and FactSet did not report the currencies of the price and the estimates, so the two could not be checked.` };
  }
  return { value: round(f, 1), note: basis.note };
}

export function deriveFundamentals(raw: RawFundamentals, marketPe: number | null, sectorPe: number | null, usdCad: number | null = null): NameFundamentals {
  const fincl = isFinancial(raw.sector);
  const ebitda = pos(raw.ebitdaLtm) ? raw.ebitdaLtm : pos(raw.ebitdaAnn) ? raw.ebitdaAnn : null;
  const pe = usablePe(raw.pe) ? raw.pe : null;
  const netDebt = fin(raw.debt) && fin(raw.cash) ? raw.debt - raw.cash : null;
  const noDebt = fin(raw.debt) && raw.debt <= 0;
  // Market value is in the price's currency; debt, EBITDA and free cash flow are in the reporting currency.
  const est = currencyBasis(raw.priceCcy, raw.estCcy, usdCad, "estimates");
  const fund = currencyBasis(raw.priceCcy, raw.fundCcy, usdCad, "reported figures");
  const k = fund.factor;
  const ev = pos(raw.mktVal) && netDebt != null && k != null ? raw.mktVal + netDebt * k : null;
  const fwd = forwardPeOf(raw.price, raw.epsNtm, pe, est);
  const pFcfRaw = !fincl && pos(raw.mktVal) && pos(raw.fcfLtm) && k != null ? raw.mktVal / (raw.fcfLtm * k) : null;
  const lim = SIGNAL_CONFIG.history.limits;
  const notes = [est.note, fund.note].filter((x, i, a): x is string => Boolean(x) && a.indexOf(x) === i && !/^Forward/.test(x as string));
  return {
    sector: raw.sector ?? null,
    pe: pe != null ? round(pe, 1) : null,
    peVsMarketPct: pe != null && pos(marketPe) ? round((pe / marketPe - 1) * 100, 1) : null,
    marketPe: pos(marketPe) ? marketPe : null,
    peVsSectorPct: pe != null && pos(sectorPe) ? round((pe / sectorPe - 1) * 100, 1) : null,
    sectorPe: pos(sectorPe) ? sectorPe : null,
    evEbitda: !fincl && ev != null && ebitda != null && k != null && ev > 0 ? round(ev / (ebitda * k), 1) : null,
    pFcf: pFcfRaw != null && pFcfRaw > lim.pFcf.above && pFcfRaw < lim.pFcf.below ? round(pFcfRaw, 1) : null,
    netDebtEbitda: !fincl && netDebt != null && ebitda != null ? round(netDebt / ebitda, 2) : null,
    interestCoverage: !fincl && pos(raw.intExp) && fin(raw.operIncLtm) ? round(raw.operIncLtm / raw.intExp, 1) : null,
    noDebt: !fincl && noDebt,
    fcfMargin: !fincl && fin(raw.fcfLtm) && pos(raw.salesLtm) ? round((raw.fcfLtm / raw.salesLtm) * 100, 1) : null,
    roic: fin(raw.roic) ? round(raw.roic, 1) : null,
    revenueGrowth: pos(raw.salesLtm) && pos(raw.salesLtm4) ? round((raw.salesLtm / raw.salesLtm4 - 1) * 100, 1) : null,
    peg: pe != null && pos(raw.ltg) ? round(pe / raw.ltg, 2) : null,
    operMargin: !fincl && fin(raw.operIncLtm) && pos(raw.salesLtm) ? round((raw.operIncLtm / raw.salesLtm) * 100, 1) : null,
    epsGrowth: pos(raw.epsNtm) && pos(raw.epsLtmA) ? round((raw.epsNtm / raw.epsLtmA - 1) * 100, 1) : null,
    forwardPe: fwd.value,
    forwardPeNote: fwd.value == null ? fwd.note : null,
    factsetPrice: pos(raw.price) ? raw.price : null,
    currency: { price: ccy(raw.priceCcy), estimates: raw.estCcy === ESTIMATE_CCY_UNKNOWN ? ESTIMATE_CCY_UNKNOWN : ccy(raw.estCcy), fundamentals: ccy(raw.fundCcy) },
    estBasis: est.state,
    fundBasis: fund.state,
    currencyNote: notes.length ? notes.join(" ") : null,
  };
}

// ── 5-year monthly histories ──────────────────────────────────────

/**
 * The formulas pulled once per name as a monthly history. FG_PE is PROVEN in
 * this form (the scoring route's valuation band has used it since Sep 2026).
 * The rest are the point-in-time formulas the daily pull already uses, asked
 * for as a history; whether FactSet walks each one back through time is what
 * /api/admin/signal-history-check reports. A series that comes back as the
 * same value at every date did not, and is rejected.
 */
export const HISTORY_BLOCKS = {
  pe: "FG_PE",
  price: "P_PRICE",
  mktVal: "FG_MKT_VALUE",
  /** Consensus EPS, next 12 months, as of each date (date argument 0 = the date being evaluated). */
  epsNtm: "FE_ESTIMATE(EPS,MEAN,NTMA,0,0,'')",
  /** The form the daily pull uses (date argument NOW). Kept as the second candidate; FactSet may hold it at today's value. */
  epsNtmNow: "FE_ESTIMATE(EPS,MEAN,NTMA,0,NOW,'')",
  ebitda: "FF_EBITDA_OPER(LTM,0)",
  debt: "FF_DEBT(ANN,0)",
  cash: "FF_CASH_ST(ANN,0)",
  fcf: "FF_FREE_CF(LTM,0)",
} as const;

/** FactSet's own ratio items, tried only when the derived series cannot be formed. The NAMES are unverified until the probe is run. */
export const HISTORY_RATIOS = {
  forwardPe: "FE_VALUATION(PE,MEAN,NTMA,0,0,'')",
  evEbitda: "FF_ENTRPR_VAL_EBITDA_OPER(LTM,0)",
  pFcf: "FF_PFCF(LTM,0)",
} as const;

/**
 * Currency codes, asked of FactSet per name. The first candidate that returns
 * a three-letter code is used. The NAMES are unverified until the probe is
 * run; an unknown one simply returns nothing and the currency reads
 * "not confirmed". The price's currency also follows from the listing itself
 * (a -CA id is priced in Canadian dollars, a -US id in US dollars).
 */
export const CURRENCY_FORMULAS: { price: string[]; estimates: string[]; fundamentals: string[] } = {
  // Confirmed on the preview 2026-11-30 (Celestica, CLS-CA): P_CURRENCY_CODE = "CAD", FF_CURN_DOC = "USD".
  // Refused there (error 107, unknown): FE_ESTIMATE_CURRENCY, FE_CURRENCY, FF_CURRENCY. P_CURRENCY returns a
  // name ("Canadian Dollar"), not a code. With no item for the estimates' currency, the reporting currency
  // stands in for it (signal-fundamentals.ts).
  price: ["P_CURRENCY_CODE"],
  estimates: [],
  fundamentals: ["FF_CURN_DOC"],
};
export const listingCurrency = (ticker: string): "CAD" | "USD" => (listingOf(ticker) === "canada" ? "CAD" : "USD");

export type HistoryTier = "full" | "blocks" | "peOnly";
export function historyFormulas(tier: HistoryTier): string[] {
  if (tier === "peOnly") return [HISTORY_BLOCKS.pe];
  const blocks = Object.values(HISTORY_BLOCKS);
  return tier === "blocks" ? blocks : [...blocks, ...Object.values(HISTORY_RATIOS)];
}

export type Series = (number | null)[];
export type ParsedHistory = { dates: string[] | null; series: Record<string, { values: Series; error?: string }> };

/**
 * Read a finished history payload: one data item per formula, in the order
 * asked, each holding one value per date. A date item, when FactSet sends
 * one, gives the dates; otherwise the caller labels the months from the end
 * date. Tolerant of a nested result ([[…]]) and of an item-level error.
 */
export function parseHistoryPayload(result: unknown, formulas: string[]): ParsedHistory {
  const out: ParsedHistory = { dates: null, series: {} };
  const data = (result as { data?: unknown })?.data;
  if (!Array.isArray(data)) return out;
  type Item = { dataItemName?: string; result?: unknown; error?: number; errorMessage?: string };
  const flat = (r: unknown): unknown[] => (Array.isArray(r) ? (r.length === 1 && Array.isArray(r[0]) ? (r[0] as unknown[]) : r) : []);
  const items = (data as Item[]).filter((d) => String(d?.dataItemName ?? "").toLowerCase() !== "requestid");
  const isDateItem = (d: Item) => /^dates?$/i.test(String(d?.dataItemName ?? ""));
  const dateItem = items.find(isDateItem);
  if (dateItem) {
    const ds = flat(dateItem.result).map((x) => (typeof x === "string" ? x.slice(0, 10) : ""));
    if (ds.length && ds.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))) out.dates = ds;
  }
  const formulaItems = items.filter((d) => !isDateItem(d));
  formulas.forEach((f, i) => {
    const item = formulaItems[i];
    if (!item) return void (out.series[f] = { values: [], error: "no data item returned" });
    const err = typeof item.error === "number" && item.error !== 0 ? `error ${item.error}${item.errorMessage ? `: ${item.errorMessage}` : ""}` : undefined;
    const values = flat(item.result).map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null));
    out.series[f] = { values: err ? [] : values, ...(err ? { error: err.slice(0, 200) } : {}) };
  });
  return out;
}

/** YYYY-MM labels for `n` monthly points ending in the month of `endDay` (YYYY-MM-DD), oldest first. */
export function monthLabels(endDay: string, n: number): string[] {
  const y = Number(endDay.slice(0, 4)), m = Number(endDay.slice(5, 7));
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const idx = y * 12 + (m - 1) - i;
    out.push(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Did FactSet walk this series back through time? A series with fewer than `minDistinct` different values over the window did not. */
export function isPointInTime(values: Series, cfg = SIGNAL_CONFIG.history): boolean {
  const nums = values.filter((v): v is number => fin(v));
  if (nums.length < cfg.minMonths) return false;
  return new Set(nums.map((v) => v.toPrecision(6))).size >= cfg.minDistinct;
}

const ratio = (a: Series, b: Series, factorAt: (i: number) => number | null = () => 1): Series =>
  a.map((x, i) => {
    const d = b[i], k = factorAt(i);
    return fin(x) && fin(d) && k != null && d * k !== 0 ? x / (d * k) : null;
  });

/**
 * Summarise one monthly series over the last `years`: the median and the
 * average of the usable months, how many were used and left out, and the
 * first and last month used. Fewer than `minMonths` usable months is not a
 * history and says so.
 */
export function historyStat(values: Series, labels: string[], limits: { above: number; below: number }, cfg = SIGNAL_CONFIG.history): HistoryRead {
  const window = cfg.years * 12;
  const start = Math.max(0, values.length - window);
  // The MEDIAN counts every month with a real multiple, however high: a median is not moved by a few
  // extreme months, and leaving them out understated it (Tesla: 25 of 60 months were above 150x, so its
  // "5-year median" was the median of the cheaper 35; the PM's call, 2026-12-02). The AVERAGE still
  // leaves out months at or above the upper limit, which one 1,497x month would wreck.
  const used: { v: number; label: string }[] = [];
  let seen = 0;
  for (let i = start; i < values.length; i++) {
    seen++;
    const v = values[i];
    if (fin(v) && v > limits.above) used.push({ v, label: labels[i] ?? "" });
  }
  if (!seen) return { pending: "source pending: FactSet returned no monthly history" };
  // A short history is shown, marked, rather than withheld (the team's call, 2026-12-03: Celestica has filed
  // US-style quarterly reports only since 2024). Under `shortMinMonths` it is still not a history.
  const short = used.length < cfg.minMonths;
  if (used.length < cfg.shortMinMonths) return { pending: `source pending: only ${used.length} usable month${used.length === 1 ? "" : "s"} of history (${cfg.shortMinMonths} needed)` };
  const xs = used.map((u) => u.v);
  const med = median(xs) as number;
  const inRange = xs.filter((v) => v < limits.below);
  const avg = inRange.length ? inRange.reduce((a, b) => a + b, 0) / inRange.length : med;
  const high = xs.length - inRange.length;
  return { stat: { median: round(med, 1), average: round(avg, 1), months: used.length, dropped: seen - used.length, first: used[0].label, last: used[used.length - 1].label, ...(high ? { high } : {}), ...(short ? { short: true as const } : {}) } };
}

export type HistoryInputs = {
  parsed: ParsedHistory;
  /** The day the history ends (YYYY-MM-DD); labels the months when FactSet sent no dates. */
  endDay: string;
  financial: boolean;
  /** Per month (YYYY-MM): multiply an ESTIMATE / a REPORTED figure by this to state it in the price's currency. Null = they cannot be compared. Default: no conversion. */
  estFactorAt?: (month: string) => number | null;
  fundFactorAt?: (month: string) => number | null;
};

/**
 * The four own-history reads for one name. For each metric the candidates are
 * tried in a fixed order and the FIRST that gives a usable history wins; the
 * read records which one. The derived series come first because they are
 * built exactly as today's figure is, so the comparison is like for like.
 */
export function computeNameHistory(inp: HistoryInputs, cfg = SIGNAL_CONFIG.history): Partial<Record<HistoryMetric, HistoryRead>> {
  const B = HISTORY_BLOCKS, R = HISTORY_RATIOS;
  const get = (f: string): Series => inp.parsed.series[f]?.values ?? [];
  const n = Math.max(0, ...Object.values(inp.parsed.series).map((s) => s.values.length));
  const labels = inp.parsed.dates && inp.parsed.dates.length === n ? inp.parsed.dates.map((d) => d.slice(0, 7)) : monthLabels(inp.endDay, n);
  const estK = (i: number) => (inp.estFactorAt ? inp.estFactorAt(labels[i] ?? "") : 1);
  const fundK = (i: number) => (inp.fundFactorAt ? inp.fundFactorAt(labels[i] ?? "") : 1);
  const walked = (f: string) => isPointInTime(get(f), cfg);
  type Candidate = { source: string; series: () => Series | null; why?: () => string | null };
  const flatWhy = (f: string) => (get(f).length ? (walked(f) ? null : `${f} came back as the same value at every date`) : (inp.parsed.series[f]?.error ?? `${f} returned nothing`));

  const ev = (): Series | null => {
    if (!walked(B.mktVal) || !walked(B.ebitda) || !get(B.debt).length || !get(B.cash).length) return null;
    const mkt = get(B.mktVal), debt = get(B.debt), cash = get(B.cash), ebitda = get(B.ebitda);
    return mkt.map((m, i) => {
      const k = fundK(i);
      const d = debt[i], c = cash[i], e = ebitda[i];
      return fin(m) && fin(d) && fin(c) && fin(e) && k != null && e * k !== 0 ? (m + (d - c) * k) / (e * k) : null;
    });
  };

  const candidates: Record<HistoryMetric, Candidate[]> = {
    trailingPe: [{ source: B.pe, series: () => (get(B.pe).length ? get(B.pe) : null), why: () => inp.parsed.series[B.pe]?.error ?? null }],
    forwardPe: [
      { source: `${B.price} ÷ ${B.epsNtm}`, series: () => (walked(B.price) && walked(B.epsNtm) ? ratio(get(B.price), get(B.epsNtm), estK) : null), why: () => flatWhy(B.epsNtm) ?? flatWhy(B.price) },
      { source: `${B.price} ÷ ${B.epsNtmNow}`, series: () => (walked(B.price) && walked(B.epsNtmNow) ? ratio(get(B.price), get(B.epsNtmNow), estK) : null), why: () => flatWhy(B.epsNtmNow) },
      { source: R.forwardPe, series: () => (walked(R.forwardPe) ? get(R.forwardPe) : null), why: () => flatWhy(R.forwardPe) },
    ],
    evEbitda: [
      { source: `(${B.mktVal} + ${B.debt} − ${B.cash}) ÷ ${B.ebitda}`, series: ev, why: () => flatWhy(B.ebitda) ?? flatWhy(B.mktVal) },
      { source: R.evEbitda, series: () => (walked(R.evEbitda) ? get(R.evEbitda) : null), why: () => flatWhy(R.evEbitda) },
    ],
    pFcf: [
      { source: `${B.mktVal} ÷ ${B.fcf}`, series: () => (walked(B.mktVal) && walked(B.fcf) ? ratio(get(B.mktVal), get(B.fcf), fundK) : null), why: () => flatWhy(B.fcf) ?? flatWhy(B.mktVal) },
      { source: R.pFcf, series: () => (walked(R.pFcf) ? get(R.pFcf) : null), why: () => flatWhy(R.pFcf) },
    ],
  };

  const out: Partial<Record<HistoryMetric, HistoryRead>> = {};
  for (const metric of HISTORY_METRICS) {
    if (inp.financial && (metric === "evEbitda" || metric === "pFcf")) {
      out[metric] = { pending: "not used for banks and insurers" };
      continue;
    }
    let best: HistoryRead | null = null;
    const tried: string[] = [];
    for (const c of candidates[metric]) {
      const s = c.series();
      const read = s ? historyStat(s, labels, cfg.limits[metric], cfg) : null;
      if (read?.stat) {
        best = { stat: read.stat, source: c.source };
        break;
      }
      tried.push(`${c.source}${read?.pending ? ` (${read.pending.replace(/^source pending: /, "")})` : c.why?.() ? ` (${c.why()})` : ""}`);
      // A short history from the first candidate is the most useful thing to say.
      if (read?.pending && !best) best = { pending: read.pending, source: c.source };
    }
    out[metric] = best?.stat ? best : { pending: best?.pending && /only \d+/.test(best.pending) ? best.pending : `source pending: no 5-year monthly history from FactSet (tried: ${tried.join("; ")})` };
  }
  return out;
}

/** The comparison shown for one metric: % vs the 5-year median, with the words that go beside it. Null when either side is missing. */
export function vsOwnHistory(current: number | null | undefined, read: HistoryRead | null | undefined): { pct: number; text: string } | null {
  const st = read?.stat;
  if (!fin(current) || !st || !(st.median > 0)) return null;
  const pct = (current / st.median - 1) * 100;
  const sign = pct >= 0 ? "+" : "−";
  return { pct, text: `${sign}${Math.abs(pct).toFixed(1)}% (${current.toFixed(1)}x vs ${st.short ? `${st.months}-month` : "5-year"} median ${st.median.toFixed(1)}x, average ${st.average.toFixed(1)}x, ${st.months} months${st.short ? ", short history" : ""}${st.dropped ? `, ${st.dropped} left out` : ""}${st.high ? `, ${st.high} very high months in the median only` : ""})` };
}
