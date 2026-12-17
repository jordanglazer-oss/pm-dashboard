import { describe, expect, it } from "vitest";
import { layersFacts, managerName } from "@/app/lib/portfolio-layers";
import type { PimModelGroup } from "@/app/lib/pim-types";

const group: PimModelGroup = {
  id: "pim",
  name: "PIM",
  cadSplit: 0.5,
  usdSplit: 0.5,
  profiles: {
    balanced: { cash: 0, fixedIncome: 0.28, equity: 0.66, alternatives: 0.06 },
    growth: { cash: 0, fixedIncome: 0.12, equity: 0.83, alternatives: 0.05 },
    allEquity: { cash: 0, fixedIncome: 0, equity: 1, alternatives: 0 },
  },
  holdings: [
    { name: "Index ETF A", symbol: "AAA", currency: "CAD", assetClass: "equity", weightInClass: 0.4, bucket: "core" },
    { name: "Index ETF B", symbol: "BBB", currency: "USD", assetClass: "equity", weightInClass: 0.2, bucket: "core" },
    { name: "Manager Fund", symbol: "MMM", currency: "CAD", assetClass: "equity", weightInClass: 0.15, bucket: "thematic" },
    { name: "Stock One", symbol: "S1", currency: "USD", assetClass: "equity", weightInClass: 0.125, bucket: "alpha" },
    { name: "Stock Two", symbol: "S2", currency: "USD", assetClass: "equity", weightInClass: 0.125, bucket: "alpha" },
    { name: "Dropped", symbol: "S3", currency: "USD", assetClass: "equity", weightInClass: 0, bucket: "alpha" },
    { name: "Bond Fund Series F", symbol: "BF1", currency: "CAD", assetClass: "fixedIncome", weightInClass: 0.75 },
    { name: "Short Bond Fund", symbol: "BF2", currency: "CAD", assetClass: "fixedIncome", weightInClass: 0.25 },
    { name: "Alt Fund", symbol: "ALT", currency: "CAD", assetClass: "alternative", weightInClass: 1 },
  ],
};

describe("layersFacts", () => {
  const f = layersFacts(group, "balanced", []);

  it("marks the selected mandate among the ones the group offers", () => {
    expect(f.mandates.map((m) => [m.label, m.selected])).toEqual([["Balanced", true], ["Growth", false], ["All-Equity", false]]);
  });

  it("splits the equity portion into Core and Explore from model weights", () => {
    expect(f.equity).toEqual({ core: 60, managedAlpha: 15, stocks: 25, explore: 40 });
    expect(f.counts).toEqual({ core: 2, managedAlpha: 1, stocks: 2 });
  });

  it("is the same split whatever the mandate", () => {
    expect(layersFacts(group, "allEquity", []).equity).toEqual(f.equity);
  });

  it("gives the asset mix and each manager's share of the portfolio", () => {
    expect(f.mix).toEqual({ equity: 66, fixedIncome: 28, alternatives: 6, cash: 0 });
    expect(f.fixedIncome).toEqual([
      { symbol: "BF1", name: "Bond Fund Series F", pct: 21 },
      { symbol: "BF2", name: "Short Bond Fund", pct: 7 },
    ]);
    expect(f.alternatives).toEqual([{ symbol: "ALT", name: "Alt Fund", pct: 6 }]);
    expect(layersFacts(group, "allEquity", []).fixedIncome.every((x) => x.pct === 0)).toBe(true);
  });

  it("lists a fund held in two share classes once, at the combined weight", () => {
    const holdings = [
      { ...group.holdings[8], name: "ALT YIELD PLUS", symbol: "A1", weightInClass: 0.5 },
      { ...group.holdings[8], name: "ALT YIELD PLUS USD", symbol: "A2", weightInClass: 0.5 },
    ];
    expect(layersFacts({ ...group, holdings }, "balanced", []).alternatives).toEqual([{ symbol: "A1", name: "ALT YIELD PLUS", pct: 6 }]);
  });

  it("always adds to 100 after rounding", () => {
    const thirds = { ...group, holdings: group.holdings.filter((h) => h.assetClass === "equity").slice(0, 3).map((h, i) => ({ ...h, weightInClass: 1 / 3, bucket: (["core", "thematic", "alpha"] as const)[i] })) };
    const e = layersFacts(thirds, "balanced", []).equity!;
    expect(e.core + e.managedAlpha + e.stocks).toBeCloseTo(100);
    expect(e.core + e.explore).toBeCloseTo(100);
  });

  it("has no equity split with no equity holdings", () => {
    expect(layersFacts({ ...group, holdings: [] }, "balanced", []).equity).toBeNull();
  });
});

describe("managerName", () => {
  it("drops the share class", () => {
    expect(managerName("PIMCO Monthly Income Fund Series F")).toBe("PIMCO Monthly Income Fund");
    expect(managerName("Dynamic Credit Absolute Return Class F (CAD)")).toBe("Dynamic Credit Absolute Return");
    expect(managerName("Fidelity Global Innovators")).toBe("Fidelity Global Innovators");
  });
});
