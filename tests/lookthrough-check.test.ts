import { describe, expect, it } from "vitest";
import { checkFund, summarizeChecks, type FundFacts } from "@/app/lib/lookthrough-check";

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
    expect(checkFund(fund({ bondsInside: 4 }), TODAY).flags).toContain("40% bonds inside, not in the asset mix");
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
