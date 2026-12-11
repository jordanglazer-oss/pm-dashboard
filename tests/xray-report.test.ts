import { describe, expect, it } from "vitest";
import { checkXRay, holdingTicker, isXRayText, parseXRayText, portfolioFeePct, xrayClientSide } from "@/app/lib/xray-report";

// A made-up portfolio in the exact line layout of a Morningstar Portfolio
// X-Ray's text layer (no real client data is kept in the project).
const PAGE1 = `Portfolio X-Ray®: Sample: Prospect
Portfolio Value Avg. Fund MER (%) Avg. Fund FER (%) Est. Annual Fund Expense Portfolio Yield (%) Benchmark
$1,000,000.00 2.00 2.05 $12,000.00 1.10 Custom
Asset Allocation 11-30-2026
Asset Allocation Portfolio % Bmark (%)
Cash 2.00 0.00
Canadian Equity 50.00 60.00
US Equity 30.00 35.00
International Equity 8.00 4.00
Fixed Income 9.00 0.00
Other/Not Classified 1.00 1.00
Bond Analysis 11-30-2026
Fixed-Income Sectors Portfolio (%) Bmark (%) Portfolio Bmark
⁄ Government 39.44 0.00
fi Cash & Equivalents 47.47 -0.25
Stock Analysis 11-30-2026
Stock Sectors
Cyclical
Portfolio (%) Bmark (%)
h Cyclical 47.06 45.06
y Financial Svs 34.31 26.69
a Technology 22.79 17.56
Not Classified 0.00 0.00
World Regions
Americas Greater Europe Greater Asia
Portfolio (%) Bmark (%)
Greater Europe 1.83 2.58
Canada 61.83 60.83
United States 34.27 35.21
Not Classified 0.00 0.00
Investment Style 11-30-2026
Fixed-Income Style Portfolio Bmark
Effective Duration — —
Equity Style Portfolio Bmark
Average Market Cap ($mil) 238,081.75 149,301.93
Price/Earnings 20.74 19.44
Top 10 Net Underlying Holdings 11-30-2026
Name Type Sector Country Assets %
Maple Bank (CAD) ST Financial Services Canada 9.00
Orchard Inc Class A (USD) ST Communication Services United States 4.50
Top 10 Countries 11-30-2026
Country Portfolio %
Canada 60.36
Taiwan, Republic Of China 1.16
Release date 11-30-2026
©2026 Morningstar. All Rights Reserved.`;

const PAGE2 = `Portfolio X-Ray®: Sample: Prospect
Performance 11-30-2026
Trailing Returns* Portfolio % +/- Benchmark
3 Month -2.89 -0.37
1 Year 9.57 -3.36
YTD 9.50 -3.07
Trailing Returns* Best % Worst %
3 Month 15.11 ( Apr 2020-Jun 2020 ) -13.56 ( Apr 2022-Jun 2022 )
Risk and Return Statistics* 1 Yr 3 Yr 5 Yr 10 Yr
Standard Deviation 10.70 10.06 12.52 11.91
Sharpe Ratio 0.72 1.93 0.82 —
Beta 1.06 1.06 1.03 0.96
Release date 11-30-2026`;

const PAGE3 = `Portfolio X-Ray®: Sample: Prospect
Portfolio Holdings 11-30-2026
Total: 4 Holdings Type Fund Portfolio Date Assets % Market Value $
Northern Canadian Equity A(CAD,F000001ABC,MF) MF 10-31-2026 55.00 550,000
Maple Bank(CAD,MPL,ST) ST — 25.00 250,000
Orchard Inc Class A(USD,ORCH,ST) ST — 15.00 150,000
Harbour Dividend ETF(CAD,HDV,ETF) ETF 10-31-2026 5.00 50,000
Release date 11-30-2026`;

const pages = [PAGE1, PAGE2, PAGE3];

describe("parseXRayText", () => {
  const r = parseXRayText(pages);

  it("recognises the report and reads the header", () => {
    expect(isXRayText(pages)).toBe(true);
    expect(isXRayText(["Some other report"])).toBe(false);
    expect(r.title).toBe("Sample: Prospect");
    expect(r.asOf).toBe("2026-11-30");
    expect(r.portfolioValue).toBe(1_000_000);
    expect(r.avgFundMer).toBe(2);
    expect(r.estAnnualFundExpense).toBe(12_000);
    expect(r.benchmark).toBe("Custom");
  });

  it("reads the asset allocation and never the bond table's cash line", () => {
    expect(r.assetAllocation.map((a) => [a.label, a.portfolio])).toEqual([
      ["Cash", 2], ["Canadian Equity", 50], ["US Equity", 30], ["International Equity", 8], ["Fixed Income", 9], ["Other/Not Classified", 1],
    ]);
  });

  it("keeps sectors and regions apart", () => {
    expect(r.sectors.find((s) => s.label === "Financial Svs")).toEqual({ label: "Financial Svs", portfolio: 34.31, benchmark: 26.69 });
    expect(r.sectors.some((s) => s.label === "Canada")).toBe(false);
    expect(r.regions.find((s) => s.label === "Canada")?.portfolio).toBe(61.83);
  });

  it("reads holdings, underlying holdings, returns and risk", () => {
    expect(r.holdings).toHaveLength(4);
    expect(r.holdings[0]).toEqual({ name: "Northern Canadian Equity A", currency: "CAD", code: "F000001ABC", type: "MF", fundDate: "2026-10-31", pct: 55, value: 550_000 });
    expect(r.topUnderlying[1]).toEqual({ name: "Orchard Inc Class A", currency: "USD", type: "ST", sector: "Communication Services", country: "United States", pct: 4.5 });
    expect(r.countries[1]).toEqual({ country: "Taiwan, Republic Of China", pct: 1.16 });
    expect(r.trailingReturns).toEqual([
      { period: "3 Month", portfolio: -2.89, vsBenchmark: -0.37 },
      { period: "1 Year", portfolio: 9.57, vsBenchmark: -3.36 },
      { period: "YTD", portfolio: 9.5, vsBenchmark: -3.07 },
    ]);
    expect(r.risk.find((x) => x.label === "Sharpe Ratio")?.values).toEqual([0.72, 1.93, 0.82, null]);
    expect(checkXRay(r)).toEqual([]);
  });
});

describe("checkXRay", () => {
  it("refuses a report with no holdings page or a miscounted one", () => {
    expect(checkXRay(parseXRayText([PAGE1, PAGE2])).some((p) => p.severity === "refuse" && /Holdings page/.test(p.what))).toBe(true);
    const short = PAGE3.replace("Total: 4 Holdings", "Total: 5 Holdings");
    expect(checkXRay(parseXRayText([PAGE1, PAGE2, short])).some((p) => p.severity === "refuse" && /5 holdings but 4/.test(p.what))).toBe(true);
  });
  it("refuses something that is not an X-Ray", () => {
    expect(checkXRay(parseXRayText(["Quarterly letter\nNothing to see"])).some((p) => p.severity === "refuse")).toBe(true);
  });
});

describe("what the report shows", () => {
  const r = parseXRayText(pages);
  const c = xrayClientSide(r);

  it("gives Toronto tickers to CAD stocks and ETFs only", () => {
    expect(holdingTicker({ code: "MPL", currency: "CAD", type: "ST" })).toBe("MPL.TO");
    expect(holdingTicker({ code: "ORCH", currency: "USD", type: "ST" })).toBe("ORCH");
    expect(holdingTicker({ code: "F000001ABC", currency: "CAD", type: "MF" })).toBe("F000001ABC");
  });

  it("maps the asset mix to the report's slices, largest first", () => {
    expect(c.allocation.map((a) => [a.key, a.label, a.weight])).toEqual([
      ["canadianEquity", "Canadian Equity", 50], ["usEquity", "US Equity", 30], ["fixedIncome", "Fixed Income", 9],
      ["globalEquity", "Global Equity", 8], ["cash", "Cash", 2], ["alternatives", "Other", 1],
    ]);
    expect(c.cashWeight).toBe(2);
    expect(c.totalValue).toBe(1_000_000);
  });

  it("splits a top underlying holding into held directly and inside funds", () => {
    expect(c.xray[0]).toEqual({ symbol: "MPL.TO", name: "Maple Bank", weight: 9, direct: 9, lookThrough: 0 });
    expect(parseXRayText([PAGE1.replace("Canada 9.00", "Canada 31.00"), PAGE2, PAGE3]).topUnderlying[0].pct).toBe(31);
    const more = xrayClientSide(parseXRayText([PAGE1.replace("Canada 9.00", "Canada 31.00"), PAGE2, PAGE3]));
    expect(more.xray[0].direct).toBe(25);
    expect(more.xray[0].lookThrough).toBe(6);
  });

  it("states fund fees as a share of the whole portfolio", () => {
    // $12,000 on $1,000,000 = 1.20%, not the 2.00% average over the funds alone.
    expect(portfolioFeePct(r)).toEqual({ pct: 1.2, basis: "expense", fundWeight: 60 });
    expect(c.perFundFeePct).toBeCloseTo(2.0);
    const noDollars = { ...r, estAnnualFundExpense: null };
    expect(portfolioFeePct(noDollars).basis).toBe("average");
    expect(portfolioFeePct(noDollars).pct).toBeCloseTo(1.2);
  });
});
