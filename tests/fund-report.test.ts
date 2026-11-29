import { describe, expect, it } from "vitest";
import { FUND_REPORT_SOURCE, applyFundReport, assetBuckets, checkFundReport, keepReportData, type FundReport } from "@/app/lib/fund-report-shared";

// The figures printed on the team's sample (FID5982 — Morningstar page print, 2026-11-28).
const sample: FundReport = {
  fundName: "Fidelity Global Innovators Cl F",
  code: "FID5982",
  printedAt: "2026-11-28",
  category: "Canada Fund Global Equity",
  starRating: 5,
  medalist: "Gold",
  mer: 1.1,
  merAsOf: "2025-11-30",
  holdingsAsOf: "2026-09-30",
  sectorsAsOf: "2026-09-30",
  assetMix: [
    { label: "Canadian Equity", pct: 4.39 },
    { label: "U.S. Equity", pct: 76.74 },
    { label: "International Equity", pct: 12.02 },
    { label: "Fixed Income", pct: 0.01 },
    { label: "Other", pct: 5.93 },
    { label: "Cash", pct: 0.91 },
  ],
  sectors: [
    { sector: "Basic Materials", pct: 1.27 },
    { sector: "Consumer Cyclical", pct: 9.15 },
    { sector: "Financial Services", pct: 7.16 },
    { sector: "Real Estate", pct: 0.07 },
    { sector: "Communication Services", pct: 10.03 },
    { sector: "Energy", pct: 0.45 },
    { sector: "Industrials", pct: 0.94 },
    { sector: "Technology", pct: 50.33 },
    { sector: "Consumer Defensive", pct: 0.45 },
    { sector: "Healthcare", pct: 20.15 },
    { sector: "Utilities", pct: 0 },
  ],
  holdings: [
    { name: "Amazon.com Inc", weight: 10.19, ticker: "AMZN" },
    { name: "NVIDIA Corp", weight: 10.02, ticker: "NVDA" },
    { name: "Microsoft Corp", weight: 8.5, ticker: "MSFT" },
    { name: "Alphabet Inc Class C", weight: 4.89, ticker: "GOOG" },
    { name: "Alphabet Inc Class A", weight: 4.85, ticker: "GOOGL" },
    { name: "Taiwan Semiconductor Manufacturing Co Ltd ADR", weight: 3.23, ticker: "TSM" },
    { name: "Apple Inc", weight: 3.0, ticker: "AAPL" },
    { name: "Intel Corp", weight: 2.96, ticker: "INTC" },
    { name: "AppLovin Corp Ordinary Shares - Class A", weight: 2.54 },
    { name: "Roblox Corp Ordinary Shares - Class A", weight: 2.51 },
  ],
  risk: { period: "3-Yr", alpha: 2.75, beta: 2.01, rSquared: 80.79, sharpe: 1.66, stdDev: 23.25 },
  valuation: { priceEarnings: 21.66, priceBook: 5.31, priceSales: 5.05, priceCashFlow: 15.13 },
};

describe("Morningstar fund report — checks before filing", () => {
  it("the team's sample passes with nothing wrong", () => {
    expect(checkFundReport(sample, "FID5982").filter((i) => i.severity === "wrong")).toEqual([]);
    expect(checkFundReport(sample, "FID5982")).toEqual([]);
  });
  it("a report for another fund is refused", () => {
    expect(checkFundReport(sample, "DYN3361").some((i) => i.severity === "wrong" && /not DYN3361/.test(i.what))).toBe(true);
  });
  it("holdings over 100%, a bad star count or a bad fee are refused; a missing holdings date is only flagged", () => {
    const bad = { ...sample, holdings: [...sample.holdings, { name: "X", weight: 60 }], starRating: 7, mer: 110 };
    const wrong = checkFundReport(bad, "FID5982").filter((i) => i.severity === "wrong").map((i) => i.what).join(" | ");
    expect(wrong).toMatch(/Holdings add to/);
    expect(wrong).toMatch(/Star rating/);
    expect(wrong).toMatch(/Fee/);
    expect(checkFundReport({ ...sample, holdingsAsOf: undefined }, "FID5982")).toEqual([{ severity: "check", what: "The report gives no clear as-of date for its holdings." }]);
  });
  it("the asset mix rolls into stocks, bonds, cash and other", () => {
    expect(assetBuckets(sample.assetMix)).toEqual({ stock: 93.15, bond: 0.01, cash: 0.91, other: 5.93 });
  });
});

describe("Morningstar fund report — filing", () => {
  const existing = { performance: { ytd: 38 }, holdingsUrl: "https://example.com/x", fundFamily: "Fidelity", topHoldings: [{ symbol: "OLD", name: "Old", weight: 9 }], holdingsLastUpdated: "2026-04-16T00:00:00Z" };
  const filed = applyFundReport(existing, sample, "2026-11-29T12:00:00Z", (h) => h.ticker ?? null);

  it("replaces holdings, sectors, mix, fee and stars; keeps what the report does not cover", () => {
    expect(filed.topHoldings).toHaveLength(10);
    expect(filed.topHoldings?.[0]).toEqual({ symbol: "AMZN", name: "Amazon.com Inc", weight: 10.19 });
    expect(filed.holdingsSource).toBe(FUND_REPORT_SOURCE);
    expect(filed.holdingsAsOf).toBe("2026-09-30");
    expect(filed.expenseRatio).toBe(1.1);
    expect(filed.starRating).toBe(5);
    expect(filed.morningstar?.medalist).toBe("Gold");
    expect(filed.performance).toEqual({ ytd: 38 });
    expect(filed.holdingsUrl).toBe("https://example.com/x");
    expect(filed.fundFamily).toBe("Fidelity");
  });
  it("a holding with no known ticker keeps its name, so it is still listed", () => {
    expect(filed.topHoldings?.[8].symbol).toBe("AppLovin Corp Ordinary Shares - Class A");
  });
  it("a later automatic refresh does not overwrite the report, but still updates performance", () => {
    const refresh = { performance: { ytd: 41 }, topHoldings: [{ symbol: "YHOO", name: "Feed", weight: 5 }], sectorWeightings: [{ sector: "Financials", weight: 102 }], holdingsSource: "Yahoo Finance" };
    const kept = keepReportData(filed, refresh, "2026-12-15");
    expect(kept.topHoldings?.[0].symbol).toBe("AMZN");
    expect(kept.holdingsSource).toBe(FUND_REPORT_SOURCE);
    expect(kept.sectorWeightings?.find((s) => s.sector === "Technology")?.weight).toBe(50.33);
    expect(kept.performance).toEqual({ ytd: 41 });
  });
  it("once the report is old, the feeds take over again", () => {
    const refresh = { topHoldings: [{ symbol: "YHOO", name: "Feed", weight: 5 }], holdingsSource: "Yahoo Finance" };
    expect(keepReportData(filed, refresh, "2027-09-01").holdingsSource).toBe("Yahoo Finance");
  });
  it("a fund with no report on file is refreshed as before", () => {
    const refresh = { topHoldings: [{ symbol: "A", name: "A", weight: 5 }] };
    expect(keepReportData(existing, refresh, "2026-12-15")).toBe(refresh);
  });
});
