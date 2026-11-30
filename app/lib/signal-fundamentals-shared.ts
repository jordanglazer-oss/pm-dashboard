/**
 * Fundamentals behind the signal grid — pure types and maths (no I/O).
 * The loader is signal-fundamentals.ts. Every figure is from FactSet; a figure
 * that cannot be formed is null and reads "no data", never a guess.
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
};

export type Listing = "us" | "canada";

export type NameFundamentals = {
  sector: string | null;
  /** Trailing 12-month P/E (FactSet FG_PE). */
  pe: number | null;
  /** % above (+) or below (−) the median P/E of ITS OWN market: the TSX 60 for a Canadian listing, the S&P 500 otherwise. */
  peVsMarketPct: number | null;
  /** Which market that was, and how many companies formed its median. */
  marketLabel?: string | null;
  marketNames?: number | null;
  /** % above or below the median P/E of its GICS sector (S&P 500 + TSX 60 together). */
  peVsSectorPct: number | null;
  /** How many companies formed the sector median (a large number = a broad comparison). */
  sectorNames?: number | null;
  evEbitda: number | null;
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
  /** Price ÷ consensus EPS for the next 12 months. Null when it cannot be formed or fails the currency check (`forwardPeNote` says why). */
  forwardPe?: number | null;
  forwardPeNote?: string | null;
  /** The company's own 5-year median trailing P/E (monthly FG_PE history), with the day it was pulled and how many months it covers. */
  trailingPe5yMedian?: number | null;
  trailingPe5yAsOf?: string | null;
  trailingPe5yMonths?: number | null;
  /** From the latest FactSet analyst round-up email on file: FactSet's own forward multiple and its 5-year average. */
  forwardPE5yAvg?: number | null;
  ntmPe?: number | null;
  evEbitda5yAvg?: number | null;
  evEbitdaForHistory?: number | null;
  valuationAsOf?: string | null;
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

/**
 * Forward P/E from price and next-12-month consensus EPS. Left out (with the
 * reason) when it cannot be formed, or when it sits outside the configured
 * range of the trailing P/E — a price in one currency over estimates in
 * another gives exactly that.
 */
export function forwardPeOf(price: number | null | undefined, epsNtm: number | null | undefined, trailingPe: number | null, sanity: { minOfTrailing: number; maxOfTrailing: number } = SIGNAL_CONFIG.forwardPeSanity): { value: number | null; note: string | null } {
  if (!pos(price) || !pos(epsNtm)) return { value: null, note: null };
  const f = price / epsNtm;
  if (!usablePe(f)) return { value: null, note: "Forward P/E left out: not a usable multiple." };
  if (trailingPe != null && (f < trailingPe * sanity.minOfTrailing || f > trailingPe * sanity.maxOfTrailing)) {
    return { value: null, note: `Forward P/E left out: ${round(f, 1)}x against a trailing ${round(trailingPe, 1)}x, which usually means the price and the estimates are in different currencies.` };
  }
  return { value: round(f, 1), note: null };
}

export function deriveFundamentals(raw: RawFundamentals, marketPe: number | null, sectorPe: number | null): NameFundamentals {
  const fincl = isFinancial(raw.sector);
  const ebitda = pos(raw.ebitdaLtm) ? raw.ebitdaLtm : pos(raw.ebitdaAnn) ? raw.ebitdaAnn : null;
  const pe = usablePe(raw.pe) ? raw.pe : null;
  const netDebt = fin(raw.debt) && fin(raw.cash) ? raw.debt - raw.cash : null;
  const ev = pos(raw.mktVal) && netDebt != null ? raw.mktVal + netDebt : null;
  const noDebt = fin(raw.debt) && raw.debt <= 0;
  const fwd = forwardPeOf(raw.price, raw.epsNtm, pe);
  return {
    sector: raw.sector ?? null,
    pe: pe != null ? round(pe, 1) : null,
    peVsMarketPct: pe != null && pos(marketPe) ? round((pe / marketPe - 1) * 100, 1) : null,
    peVsSectorPct: pe != null && pos(sectorPe) ? round((pe / sectorPe - 1) * 100, 1) : null,
    evEbitda: !fincl && ev != null && ebitda != null && ev > 0 ? round(ev / ebitda, 1) : null,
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
    forwardPeNote: fwd.note,
  };
}
