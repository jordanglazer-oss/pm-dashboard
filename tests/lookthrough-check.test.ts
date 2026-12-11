import { describe, expect, it } from "vitest";
import { checkFund, nestedBondFund, nonEquityLeaf, shareClassSaysFund, summarizeChecks, type FundFacts } from "@/app/lib/lookthrough-check";

const TODAY = "2026-12-11";
const fund = (over: Partial<FundFacts>): FundFacts => ({
  symbol: "XYZ",
  name: "XYZ Fund",
  weight: 10,
  resolved: 10,
  topWeight: 10,
  topResolved: 10,
  kind: "fund",
  holdings: 50,
  holdingsSum: 100,
  origin: "saved",
  source: "Morningstar",
  asOf: "2026-12-01",
  bondsInside: 0,
  ...over,
});

describe("checkFund", () => {
  it("reads good when most of the fund is broken down", () => {
    const r = checkFund(fund({}), TODAY);
    expect(r.status).toBe("good");
    expect(r.coveredPct).toBe(100);
    expect(r.flags).toEqual([]);
  });

  it("flags a top-ten-only look-through as partial", () => {
    const r = checkFund(fund({ resolved: 4.5, topResolved: 4.5, holdings: 10, holdingsSum: 45 }), TODAY);
    expect(r.status).toBe("partial");
    expect(r.coveredPct).toBeCloseTo(45);
    expect(r.flags).toContain("55% left at fund level");
  });

  it("says when nothing was found, and when the split was guessed", () => {
    const none = checkFund(fund({ resolved: 0, topResolved: 0, holdings: 0, holdingsSum: 0, origin: "none", asOf: undefined }), TODAY);
    expect(none.status).toBe("none");
    expect(none.treatedAs).toBe("Equity fund, counted whole");
    const guessed = checkFund(fund({ resolved: 0, holdings: 0, origin: "none", guessedSplit: true }), TODAY);
    expect(guessed.treatedAs).toMatch(/guessed/);
  });

  it("calls out old or undated holdings, a wrapper, over-100% holdings and bonds inside", () => {
    expect(checkFund(fund({ asOf: "2026-06-01" }), TODAY).flags.some((f) => /days old/.test(f))).toBe(true);
    expect(checkFund(fund({ asOf: undefined }), TODAY).flags).toContain("No date on the holdings");
    expect(checkFund(fund({ wrapperOf: "IVV" }), TODAY).flags).toContain("Holds one fund: IVV");
    expect(checkFund(fund({ holdingsSum: 131 }), TODAY).flags).toContain("Holdings add to 131%");
    expect(checkFund(fund({ bondsInside: 4 }), TODAY).flags).toContain("40% bonds inside, counted as fixed income");
  });

  it("does not offer a link for a fund held in the book, or grade a bond fund", () => {
    expect(checkFund(fund({ origin: "book" }), TODAY).canSaveLink).toBe(false);
    const bond = checkFund(fund({ kind: "bond", resolved: 0 }), TODAY);
    expect(bond.status).toBe("na");
    expect(bond.coveredPct).toBeNull();
  });
});

describe("summarizeChecks", () => {
  it("totals only what the client holds directly, worst rows first", () => {
    const s = summarizeChecks(
      [
        fund({ symbol: "GOOD", weight: 20, resolved: 20, topWeight: 20, topResolved: 20 }),
        fund({ symbol: "PART", weight: 10, resolved: 4, topWeight: 10, topResolved: 4, holdings: 10, holdingsSum: 40 }),
        // Held only inside another fund: must not be counted twice.
        fund({ symbol: "INNER", weight: 5, resolved: 5, topWeight: 0, topResolved: 0 }),
        fund({ symbol: "BOND", kind: "bond", weight: 15, resolved: 0, topWeight: 15, topResolved: 0 }),
      ],
      TODAY,
    );
    expect(s.inFunds).toBe(30);
    expect(s.lookedThrough).toBe(24);
    expect(s.leftAtFundLevel).toBe(6);
    expect(s.rows[0].symbol).toBe("PART");
    expect(s.rows[s.rows.length - 1].symbol).toBe("BOND");
    expect(s.needAttention).toBe(1);
  });
});

describe("look-through naming rules", () => {
  it("does not read a company's Class A shares as a fund", () => {
    for (const n of ["Alphabet Inc Class A", "Meta Platforms Inc Class A", "Shopify Subordinate Voting Class A", "Brookfield Class A"]) {
      expect(shareClassSaysFund(n)).toBe(false);
    }
  });
  it("still reads fund series as funds", () => {
    for (const n of ["Fidelity Global Innovators Class F", "CI Select Canadian Equity Fund Class A", "Dynamic Power Global Growth Series A", "RBC Select Balanced Portfolio Series F"]) {
      expect(shareClassSaysFund(n)).toBe(true);
    }
    expect(shareClassSaysFund("Apple Inc")).toBe(false);
  });
  it("recognises a bond fund held inside another fund", () => {
    for (const n of ["Vanguard Canadian Aggregate Bond ETF", "Vanguard Total Bond Market ETF", "Vanguard Global ex-US Aggt Bd ETF CAD-H", "iShares Core Canadian Universe Bond Index ETF"]) {
      expect(nestedBondFund(n)).toBe(true);
    }
    expect(nestedBondFund("Vanguard FTSE Canada All Cap ETF")).toBe(false);
  });
  it("sorts single non-equity lines inside a fund", () => {
    expect(nonEquityLeaf("Canada Government 2.5% 2032")).toBe("fixedIncome");
    expect(nonEquityLeaf("United States Treasury Notes")).toBe("fixedIncome");
    expect(nonEquityLeaf("Cash and equivalents")).toBe("cash");
    expect(nonEquityLeaf("Royal Bank of Canada")).toBeNull();
  });
  it("says when a lookup did not finish rather than 'no holdings'", () => {
    const r = checkFund({ symbol: "X", name: "X", weight: 5, resolved: 0, topWeight: 5, topResolved: 0, kind: "fund", holdings: 0, holdingsSum: 0, origin: "none", bondsInside: 0, lookupFailed: true }, "2026-12-11");
    expect(r.flags[0]).toMatch(/did not finish/);
  });
});
