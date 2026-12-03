import { describe, expect, it } from "vitest";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";
import { ageDays, analystsSignal, computeSignals, fundamentalsSignal, isStale, metricRead, qualitySignal, relStrengthSignal, signalColumns, technicalsSignal, valuationSignal } from "@/app/lib/signals";
import { deriveFundamentals, easternDay, forwardPeOf, listingOf, needsDailyRefresh } from "@/app/lib/signal-fundamentals-shared";

describe("Signal grid (Nov 27) — one FactSet build a day", () => {
  it("the saved figures are due only when they were not built on today's Eastern day", () => {
    // 9:30 pm Eastern on Nov 29 is already Nov 30 in UTC: still the same Eastern day as an 8 am Eastern build.
    const builtMorning = "2026-11-29T13:00:00Z";
    expect(needsDailyRefresh(builtMorning, new Date("2026-11-30T02:30:00Z"))).toBe(false);
    // First open the next Eastern morning: due.
    expect(needsDailyRefresh(builtMorning, new Date("2026-11-30T13:05:00Z"))).toBe(true);
    // Later the same day, after that rebuild: not due again, however many times the page opens.
    expect(needsDailyRefresh("2026-11-30T13:06:00Z", new Date("2026-11-30T21:00:00Z"))).toBe(false);
    expect(needsDailyRefresh(null, new Date("2026-11-30T13:05:00Z"))).toBe(true);
    expect(needsDailyRefresh("not a date", new Date("2026-11-30T13:05:00Z"))).toBe(true);
    expect(easternDay("2026-11-30T02:30:00Z")).toBe("2026-11-29");
  });
});

describe("Signal grid (Nov 27) — freshness", () => {
  it("an input past the limit is stale; a missing date is never called stale", () => {
    expect(ageDays("2026-11-20", "2026-11-30")).toBe(10);
    expect(isStale("2026-11-20", "2026-11-30", SIGNAL_CONFIG.staleAfterDays)).toBe(true);
    expect(isStale("2026-11-25", "2026-11-30", SIGNAL_CONFIG.staleAfterDays)).toBe(false);
    expect(isStale(null, "2026-11-30", 7)).toBe(false);
    expect(isStale("2026-11-20T15:00:00Z", "2026-11-30", 7)).toBe(true);
  });
  it("a stale SIA reading is marked with its date and still counts", () => {
    const s = relStrengthSignal({ sia: 8, siaAsOf: "2026-11-10T14:00:00Z", today: "2026-11-30" });
    expect(s.state).toBe("positive");
    expect(s.stale).toBe(true);
    expect(s.sources).toEqual([{ label: "SIA upload", asOf: "2026-11-10", stale: true }]);
    expect(relStrengthSignal({ sia: 8, siaAsOf: "2026-11-27", today: "2026-11-30" }).stale).toBe(false);
  });
  it("an analyst report uses the longer limit; FactSet street figures the short one", () => {
    const s = analystsSignal({ today: "2026-11-30", price: 100, avgTarget: 120, streetAsOf: "2026-11-29", revUp: 8, revDown: 1, analystCount: 30, rbc: { rating: "outperform", asOf: "2026-10-15" }, jpm: { rating: "outperform", asOf: "2026-05-01" } });
    expect(s.rows.find((r) => r.label === "RBC")?.stale).toBeUndefined();
    expect(s.rows.find((r) => r.label === "J.P. Morgan")?.stale).toBe(true);
    expect(s.rows.find((r) => r.label === "Street target vs price")?.asOf).toBe("2026-11-29");
    expect(s.stale).toBe(true);
  });
  it("fundamentals carry the FactSet build date; yesterday's copy is in date, a ten-day-old one is not", () => {
    const base = { peg: 1, roic: 20, fcfMargin: 15, netDebtEbitda: 0.5, today: "2026-11-30" };
    expect(fundamentalsSignal({ ...base, fundamentalsAsOf: "2026-11-29T13:00:00Z" }).stale).toBe(false);
    const old = fundamentalsSignal({ ...base, fundamentalsAsOf: "2026-11-20T13:00:00Z" });
    expect(old.stale).toBe(true);
    expect(old.state).toBe("positive");
    expect(old.rows.find((r) => r.label === "PEG ratio")?.stale).toBe(true);
  });
});

describe("Signal grid (Nov 27) — the figure behind each cell and the neutral band", () => {
  it("a comparison reads neutral inside the band, positive when cheaper, negative when dearer", () => {
    const m = { better: "lower", band: true, positive: 0, negative: 0 };
    expect(SIGNAL_CONFIG.neutralBandPct).toBe(10);
    expect(metricRead(6.3, m)).toBe("neutral");
    expect(metricRead(-9.9, m)).toBe("neutral");
    expect(metricRead(-12, m)).toBe("positive");
    expect(metricRead(10, m)).toBe("negative");
    expect(metricRead(-12, m, 15)).toBe("neutral");
  });
  it("the cell figure quotes the comparison, e.g. P/E +6% vs market; −12% vs sector", () => {
    const s = fundamentalsSignal({ trailingPE: 27.2, peVsMarketPct: 6.3, marketLabel: "S&P 500", peVsSectorPct: -12, sector: "Industrials", sectorNames: 78, roic: 20, fcfMargin: 15 });
    expect(s.figure).toBe("P/E +6% vs market; −12% vs sector");
    expect(s.rows.find((r) => r.label === "Trailing P/E vs the market")?.value).toBe("+6.3% vs S&P 500 median (P/E 27.2x)");
    expect(s.rows.find((r) => r.label === "Trailing P/E vs the market")?.read).toBe("neutral");
    expect(s.rows.find((r) => r.label === "Trailing P/E vs its sector median")?.read).toBe("positive");
  });
  it("a sector median built from many companies is called a broad comparison", () => {
    const broad = fundamentalsSignal({ peVsSectorPct: -12, sector: "Industrials", sectorNames: 78 });
    expect(broad.rows.find((r) => r.label.includes("sector"))?.note).toMatch(/Broad comparison: all 78 Industrials companies/);
    expect(fundamentalsSignal({ peVsSectorPct: -12, sector: "Utilities", sectorNames: 31 }).rows.find((r) => r.label.includes("sector"))?.note).toBeUndefined();
  });
  it("Analysts: the street target is carried for the cell, with the upside as its figure", () => {
    const s = analystsSignal({ price: 100, avgTarget: 114.5, rbc: { rating: "outperform", target: 120 }, jpm: { rating: "neutral", target: 105 } });
    expect(s.target).toBe("114.50");
    expect(s.figure).toBe("+14.5%");
    expect(s.rows.map((r) => r.label)).toEqual(["Street target vs price", "Estimate revisions, 30 days", "RBC", "J.P. Morgan"]);
    expect(s.rows.find((r) => r.label === "RBC")?.value).toContain("target 120.00");
    expect(analystsSignal({ price: 100 }).target).toBeUndefined();
  });
});

describe("Signal grid — each multiple against its own 5-year history (computed by the dashboard)", () => {
  const stat = (median: number, average: number, months = 58, dropped = 2) => ({ stat: { median, average, months, dropped, first: "2021-12", last: "2026-11" }, source: "FG_PE" });
  it("trailing and forward P/E read against the median of their own monthly history, with the average beside it", () => {
    const s = valuationSignal({ today: "2026-11-30", trailingPE: 30, forwardPE: 22, history: { trailingPe: stat(24, 26.3), forwardPe: stat(26, 25.1, 60, 0) }, historyAsOf: "2026-11-28" });
    const trailing = s.rows.find((r) => r.label.startsWith("Trailing P/E vs its own"))!;
    const forward = s.rows.find((r) => r.label.startsWith("Forward P/E vs its own"))!;
    expect(trailing.value).toBe("+25.0% (30.0x vs 5-year median 24.0x, average 26.3x, 58 months, 2 left out)");
    expect(trailing.read).toBe("negative");
    expect(forward.value).toBe("−15.4% (22.0x vs 5-year median 26.0x, average 25.1x, 60 months)");
    expect(forward.read).toBe("positive");
    expect(trailing.asOf).toBe("2026-11-28");
    expect(trailing.source).toBe("FactSet, 5-year monthly history");
  });
  it("a history built from SEC filings: trailing P/E takes FactSet's figure as today, the others stay on the filings basis", () => {
    const st = { median: 51, average: 55.9, months: 55, dropped: 5, first: "2021-12", last: "2026-12" };
    const s = valuationSignal({ today: "2026-12-02", trailingPE: 16.9, evEbitda: 99, history: {
      trailingPe: { stat: st, basis: "filings", current: 20, currentQuarter: "2026-07-26" },
      evEbitda: { stat: { ...st, median: 43.5 }, basis: "filings", current: 19.1, currentQuarter: "2026-07-26" },
    }, historyAsOf: "2026-12-01" });
    const pe = s.rows.find((r) => r.label.startsWith("Trailing P/E vs its own"))!;
    expect(pe.value).toContain("16.9x vs 5-year median 51.0x");
    expect(pe.value).toContain("today from FactSet");
    expect(pe.source).toMatch(/SEC filings/);
    const ev = s.rows.find((r) => r.label.startsWith("EV/EBITDA vs its own"))!;
    expect(ev.value).toContain("19.1x vs 5-year median 43.5x"); // not FactSet's 99
    expect(ev.value).toContain("today on the quarter ending 2026-07-26");
    // No FactSet P/E today: the filings-based figure stands.
    const s2 = valuationSignal({ today: "2026-12-02", history: { trailingPe: { stat: st, basis: "filings", current: 20, currentQuarter: "2026-07-26" } }, historyAsOf: "2026-12-01" });
    expect(s2.rows.find((r) => r.label.startsWith("Trailing P/E vs its own"))!.value).toContain("20.0x vs 5-year median");
  });
  it("with no history on file the comparison is source pending, never filled in", () => {
    const s = valuationSignal({ trailingPE: 30, forwardPE: 22 });
    expect(s.rows.find((r) => r.label.startsWith("Trailing P/E vs its own"))).toMatchObject({ read: "pending" });
    expect(s.rows.find((r) => r.label.startsWith("Trailing P/E vs its own"))?.value).toMatch(/^source pending/);
    expect(s.rows.find((r) => r.label.startsWith("Price to free cash flow"))?.value).toMatch(/^source pending/);
    expect(s.state).toBe("pending");
  });
  it("a short history says how many months it has", () => {
    const s = valuationSignal({ trailingPE: 30, history: { trailingPe: { pending: "source pending: only 11 usable months of history (24 needed)" } } });
    expect(s.rows.find((r) => r.label.startsWith("Trailing P/E vs its own"))?.value).toBe("source pending: only 11 usable months of history (24 needed)");
  });
  it("forward P/E is price over next-12-month EPS; unchecked currencies and a far-off result leave it out and say so", () => {
    expect(forwardPeOf(200, 10, 25)).toEqual({ value: 20, note: null });
    expect(forwardPeOf(200, 10, null)).toEqual({ value: 20, note: null });
    const off = forwardPeOf(200, 2, 25);
    expect(off.value).toBeNull();
    expect(off.note).toMatch(/did not report the currencies/);
    expect(forwardPeOf(200, -3, 25).value).toBeNull();
    expect(forwardPeOf(null, 10, 25).value).toBeNull();
    const d = deriveFundamentals({ pe: 25, price: 200, epsNtm: 10, epsLtmA: 8, operIncLtm: 80, salesLtm: 400, sector: "Technology" }, 20, 25);
    expect(d.forwardPe).toBe(20);
    expect(d.epsGrowth).toBe(25);
    expect(d.operMargin).toBe(20);
  });
});

describe("Signal grid (Nov 27) — market benchmark by listing", () => {
  it("a Canadian listing is read against the TSX 60, everything else against the S&P 500", () => {
    expect(listingOf("SHOP-T")).toBe("canada");
    expect(listingOf("ry.to")).toBe("canada");
    expect(listingOf("FINN.NE")).toBe("canada");
    expect(listingOf("AAPL")).toBe("us");
    expect(listingOf("BRK.B")).toBe("us");
  });
});

describe("Signal grid (Nov 27) — Fundamentals as one signal, or Valuation and Quality & Growth", () => {
  const input = { peVsMarketPct: -20, peVsSectorPct: -15, peg: 1.2, revenueGrowth: 1, epsGrowth: -5, operMargin: 4, roic: 5, sia: 8 };
  it("the switch changes the columns and the count, never the underlying reads", () => {
    expect(signalColumns(false).map((c) => c.key)).toEqual(["fundamentals", "analysts", "technicals"]);
    expect(signalColumns(true).map((c) => c.key)).toEqual(["valuation", "quality", "analysts", "technicals"]);
    const one = computeSignals(input);
    const two = computeSignals(input, SIGNAL_CONFIG, { split: true });
    expect(one.split).toBe(false);
    expect(two.split).toBe(true);
    expect(two.valuation.state).toBe("positive");
    expect(two.quality.state).toBe("negative");
    // Cheap but weak: together they net out; apart, each says its own thing.
    expect(one.fundamentals.state).toBe("neutral");
    expect(one.positives).toBe(1); // technicals, on the SIA reading alone
    expect(two.positives).toBe(2); // valuation + technicals (SIA reading alone)
    expect(two.withData).toBe(3);
    expect(one.valuation).toEqual(two.valuation);
  });
  it("valuation and quality each need enough of their own checks", () => {
    expect(valuationSignal({ peg: 1 }).state).toBe("pending");
    expect(qualitySignal({ roic: 20, fcfMargin: 15 }).state).toBe("pending");
    expect(qualitySignal({ roic: 20, fcfMargin: 15, revenueGrowth: 12 }).state).toBe("positive");
    expect(qualitySignal({ roic: 20, fcfMargin: 15, revenueGrowth: 12 }).figure).toBe("Rev +12%; ROIC 20%");
  });
});

describe("Signal grid (Nov 27) — 52-week high in bands", () => {
  const read = (price: number) => technicalsSignal({ price, week52High: 100 }).rows.find((r) => r.label === "Below 52-week high")?.read;
  it("within 10% positive, 10 to 30% below neutral, more than 30% below negative", () => {
    expect(SIGNAL_CONFIG.technicals.high52).toEqual({ positiveWithinPct: 10, negativeBeyondPct: 30 });
    expect(read(95)).toBe("positive");
    expect(read(90)).toBe("positive");
    expect(read(85)).toBe("neutral");
    expect(read(70)).toBe("neutral");
    expect(read(69)).toBe("negative");
    expect(technicalsSignal({ price: 95, week52High: 100 }).figure).toBe("5% below high");
  });
});
