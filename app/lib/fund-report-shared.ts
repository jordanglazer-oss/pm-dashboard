/**
 * Morningstar fund report → the fund's data on file (Nov 2026). Pure — no I/O.
 *
 * Why: the automatic holdings feeds were seven months stale for most funds
 * and carry no as-of date. The team uploads the Morningstar page for a fund
 * (a PDF print); the report states its own dates, the star and medalist
 * ratings, the fee, the asset mix, sectors and top holdings.
 *
 * What is extracted is THE REPORT'S content, checked here before it is
 * filed: a breakdown that does not add up is reported, not silently stored.
 */

import type { FundData, FundHolding } from "./types";

export const FUND_REPORT_SOURCE = "Morningstar report";

export type FundReportHolding = { name: string; weight: number; sector?: string; ticker?: string };
export type FundReport = {
  fundName: string;
  /** Fund code as printed (FUNDSERV code or ticker). */
  code: string;
  /** When the page was printed / the report produced (YYYY-MM-DD). */
  printedAt?: string;
  category?: string;
  /** 1–5 stars as printed; absent when not visible. */
  starRating?: number;
  /** Gold / Silver / Bronze / Neutral / Negative. */
  medalist?: string;
  mer?: number;
  merAsOf?: string;
  nav?: number;
  /** Net assets of this series, in dollars. */
  netAssets?: number;
  turnover?: number;
  inceptionDate?: string;
  riskLevel?: string;
  manager?: string;
  managerSince?: string;
  analyst?: string;
  /** Morningstar's own one-paragraph summary, as printed (their view, not ours). */
  summary?: string;
  holdingsAsOf?: string;
  sectorsAsOf?: string;
  /** Every other "as of" the report prints, by what it applies to. */
  otherDates?: { what: string; date: string }[];
  /** Asset mix as printed (label → net %). */
  assetMix: { label: string; pct: number }[];
  sectors: { sector: string; pct: number; indexPct?: number }[];
  holdings: FundReportHolding[];
  holdingCount?: number;
  /** Calendar-year returns as printed. */
  annualReturns?: { year: string; fund?: number; category?: number; index?: number }[];
  /** Risk statistics and the period they cover ("3-Yr"). */
  risk?: { period?: string; alpha?: number; beta?: number; rSquared?: number; sharpe?: number; stdDev?: number; maxDrawdown?: number };
  valuation?: { priceEarnings?: number; priceBook?: number; priceSales?: number; priceCashFlow?: number };
};

export type FundReportIssue = { severity: "wrong" | "check"; what: string };

const sum = (xs: number[]) => xs.reduce((a, v) => a + (Number.isFinite(v) ? v : 0), 0);
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Does the extraction hang together? "wrong" blocks filing; "check" is shown and filed. */
export function checkFundReport(r: FundReport, expectedCode: string): FundReportIssue[] {
  const out: FundReportIssue[] = [];
  const norm = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/(TO|T)$/, "");
  if (!r.code) out.push({ severity: "check", what: "The report's fund code could not be read." });
  else if (norm(r.code) !== norm(expectedCode)) out.push({ severity: "wrong", what: `The report is for ${r.code} (${r.fundName || "unnamed"}), not ${expectedCode}.` });
  if (!r.holdings.length) out.push({ severity: "wrong", what: "No holdings were read from the report." });
  const hTotal = sum(r.holdings.map((h) => h.weight));
  if (hTotal > 101) out.push({ severity: "wrong", what: `Holdings add to ${hTotal.toFixed(1)}%.` });
  if (r.holdings.some((h) => !(h.weight > 0) || h.weight > 100)) out.push({ severity: "wrong", what: "A holding has an impossible weight." });
  if (r.sectors.length) {
    const sTotal = sum(r.sectors.map((s) => s.pct));
    if (sTotal > 102 || sTotal < 95) out.push({ severity: sTotal > 110 || sTotal < 60 ? "wrong" : "check", what: `Sectors add to ${sTotal.toFixed(1)}%.` });
  } else out.push({ severity: "check", what: "No sector breakdown in the report." });
  if (r.assetMix.length) {
    const aTotal = sum(r.assetMix.map((a) => a.pct));
    if (Math.abs(aTotal - 100) > 3) out.push({ severity: Math.abs(aTotal - 100) > 15 ? "wrong" : "check", what: `Asset mix adds to ${aTotal.toFixed(1)}%.` });
  } else out.push({ severity: "check", what: "No asset mix in the report." });
  if (r.starRating != null && !(r.starRating >= 1 && r.starRating <= 5)) out.push({ severity: "wrong", what: `Star rating reads ${r.starRating}.` });
  if (r.mer != null && !(r.mer > 0 && r.mer < 5)) out.push({ severity: "wrong", what: `Fee (MER) reads ${r.mer}%.` });
  if (!isDate(r.holdingsAsOf)) out.push({ severity: "check", what: "The report gives no clear as-of date for its holdings." });
  return out;
}

/** The report's asset mix in the four buckets the dashboard uses. */
export function assetBuckets(mix: FundReport["assetMix"]): NonNullable<FundData["assetAllocation"]> {
  const b = { stock: 0, bond: 0, cash: 0, other: 0 };
  for (const a of mix) {
    const l = a.label.toLowerCase();
    if (/equit|stock/.test(l)) b.stock += a.pct;
    else if (/fixed|bond/.test(l)) b.bond += a.pct;
    else if (/cash/.test(l)) b.cash += a.pct;
    else b.other += a.pct;
  }
  const r = (v: number) => parseFloat(v.toFixed(2));
  return { stock: r(b.stock), bond: r(b.bond), cash: r(b.cash), other: r(b.other) };
}

/** Fields kept on the fund's record that FundData did not have before the report intake. */
export type ReportExtras = {
  holdingsAsOf?: string;
  morningstar?: {
    reportDate?: string;
    filedAt: string;
    medalist?: string;
    analyst?: string;
    summary?: string;
    manager?: string;
    managerSince?: string;
    riskLevel?: string;
    merAsOf?: string;
    sectorsAsOf?: string;
    holdingCount?: number;
    riskPeriod?: string;
  };
};
export type FundDataWithReport = FundData & ReportExtras;

/**
 * The fund's data after a report is filed. The report's figures replace the
 * matching fields; everything else on file (the price feed's performance, the
 * holdings URL, the resolved tickers) is kept. `symbolFor` resolves a holding's
 * name to a ticker we already know; an unresolved holding keeps its name as
 * its symbol so the look-through still lists it.
 */
export function applyFundReport(existing: FundData | undefined, r: FundReport, filedAt: string, symbolFor: (h: FundReportHolding) => string | null): FundDataWithReport {
  const topHoldings: FundHolding[] = r.holdings.map((h) => ({ symbol: symbolFor(h) ?? h.name, name: h.name, weight: h.weight }));
  const next: FundDataWithReport = {
    ...(existing ?? {}),
    topHoldings,
    holdingsSource: FUND_REPORT_SOURCE,
    holdingsLastUpdated: filedAt,
    ...(isDate(r.holdingsAsOf) ? { holdingsAsOf: r.holdingsAsOf } : {}),
    ...(r.sectors.length ? { sectorWeightings: r.sectors.map((s) => ({ sector: s.sector, weight: s.pct })) } : {}),
    ...(r.assetMix.length ? { assetAllocation: assetBuckets(r.assetMix) } : {}),
    ...(r.mer != null ? { expenseRatio: r.mer } : {}),
    ...(r.category ? { category: r.category } : {}),
    ...(r.starRating != null ? { starRating: r.starRating } : {}),
    ...(r.netAssets != null ? { totalAssets: r.netAssets } : {}),
    ...(r.turnover != null ? { turnover: r.turnover } : {}),
    ...(r.inceptionDate ? { inceptionDate: r.inceptionDate } : {}),
    ...(r.risk ? { riskStats: { ...(existing?.riskStats ?? {}), ...(r.risk.alpha != null ? { alpha: r.risk.alpha } : {}), ...(r.risk.beta != null ? { beta: r.risk.beta } : {}), ...(r.risk.sharpe != null ? { sharpeRatio: r.risk.sharpe } : {}), ...(r.risk.rSquared != null ? { rSquared: r.risk.rSquared } : {}), ...(r.risk.stdDev != null ? { stdDev: r.risk.stdDev } : {}) } } : {}),
    ...(r.valuation ? { equityMetrics: { ...(existing?.equityMetrics ?? {}), ...(r.valuation.priceEarnings != null ? { priceToEarnings: r.valuation.priceEarnings } : {}), ...(r.valuation.priceBook != null ? { priceToBook: r.valuation.priceBook } : {}), ...(r.valuation.priceSales != null ? { priceToSales: r.valuation.priceSales } : {}), ...(r.valuation.priceCashFlow != null ? { priceToCashflow: r.valuation.priceCashFlow } : {}) } } : {}),
    morningstar: {
      ...(r.printedAt ? { reportDate: r.printedAt } : {}),
      filedAt,
      ...(r.medalist ? { medalist: r.medalist } : {}),
      ...(r.analyst ? { analyst: r.analyst } : {}),
      ...(r.summary ? { summary: r.summary } : {}),
      ...(r.manager ? { manager: r.manager } : {}),
      ...(r.managerSince ? { managerSince: r.managerSince } : {}),
      ...(r.riskLevel ? { riskLevel: r.riskLevel } : {}),
      ...(r.merAsOf ? { merAsOf: r.merAsOf } : {}),
      ...(r.sectorsAsOf ? { sectorsAsOf: r.sectorsAsOf } : {}),
      ...(r.holdingCount != null ? { holdingCount: r.holdingCount } : {}),
      ...(r.risk?.period ? { riskPeriod: r.risk.period } : {}),
    },
  };
  return next;
}

/** How long a filed report's holdings outrank the automatic feeds. */
export const REPORT_KEEP_DAYS = 240;

/**
 * A refresh from the automatic feeds must not overwrite what a Morningstar
 * report filed: the report is dated and checked, the feeds are neither. While
 * the report is under REPORT_KEEP_DAYS old, its holdings, sectors, asset mix,
 * fee, star rating and report block are kept; everything else in the refresh
 * (performance, yield, family) still updates.
 */
export function keepReportData(existing: FundData | undefined, incoming: FundData, today: string): FundData {
  const e = existing as FundDataWithReport | undefined;
  if (!e || e.holdingsSource !== FUND_REPORT_SOURCE || !e.morningstar?.filedAt) return incoming;
  const age = (Date.parse(today) - Date.parse(e.morningstar.filedAt.slice(0, 10))) / 86_400_000;
  if (!(age <= REPORT_KEEP_DAYS)) return incoming;
  const kept: FundDataWithReport = {
    ...incoming,
    topHoldings: e.topHoldings,
    sectorWeightings: e.sectorWeightings,
    assetAllocation: e.assetAllocation ?? incoming.assetAllocation,
    holdingsSource: e.holdingsSource,
    holdingsLastUpdated: e.holdingsLastUpdated,
    holdingsAsOf: e.holdingsAsOf,
    expenseRatio: e.expenseRatio ?? incoming.expenseRatio,
    starRating: e.starRating ?? incoming.starRating,
    category: e.category ?? incoming.category,
    morningstar: e.morningstar,
  };
  return kept;
}
