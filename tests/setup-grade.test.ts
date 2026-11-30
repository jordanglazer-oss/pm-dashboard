import { describe, expect, it } from "vitest";
import { SETUP_BASE_MAX, SETUP_FULL_MAX, computeSetup } from "@/app/lib/setup-grade";
import { ALL_GROUPS, SETUP_GROUP, VISIBLE_GROUPS, ZERO_SCORES, type Stock } from "@/app/lib/types";
import { SCORING_PROMPT } from "@/app/lib/scoring-prompt";

const NOW = Date.parse("2026-11-29T12:00:00Z");

/** A US stock with an SIA read and a MarketEdge read; everything else as given. */
function stock(over: Omit<Partial<Stock>, "scores"> & { scores?: Partial<Stock["scores"]> } = {}): Stock {
  const { scores, ...rest } = over;
  return {
    ticker: "TEST",
    name: "Test Co",
    bucket: "Portfolio",
    sector: "Technology",
    sia: 8,
    marketEdge: { powerRating: 40, opinion: "long" },
    ...rest,
    scores: { ...ZERO_SCORES, relativeStrength: 2, marketEdge: 1, ...scores },
  } as unknown as Stock;
}

describe("Setup grade without Boosted.ai (removed 2026-11-29)", () => {
  it("the base is the two feeds: out of 4, or 7 once charting is scored", () => {
    expect(SETUP_BASE_MAX).toBe(4);
    expect(SETUP_FULL_MAX).toBe(7);
  });

  it("is read on SIA + MarketEdge and still lands on the 0 to 10 scale", () => {
    const r = computeSetup(stock(), { nowMs: NOW });
    expect(r.inputs.map((i) => i.key)).toEqual(["sia", "marketEdge", "charting"]);
    expect(r.rawPoints).toBe(3);
    expect(r.availableMax).toBe(4);
    expect(r.score).toBe(7.5); // 3 of 4
    expect(r.grade).toBe("Constructive");
  });

  it("a stored Boosted rating changes nothing: with one or without one the grade is identical", () => {
    const without = computeSetup(stock(), { nowMs: NOW });
    const bullish = computeSetup(stock({ boostedAi: 4.8, boostedAiConsensus: "strong-buy", scores: { aiRating: 2 } }), { nowMs: NOW });
    const bearish = computeSetup(stock({ boostedAi: 0.5, boostedAiConsensus: "strong-sell", scores: { aiRating: 0 } }), { nowMs: NOW });
    for (const r of [bullish, bearish]) {
      expect(r.score).toBe(without.score);
      expect(r.grade).toBe(without.grade);
      expect(r.availableMax).toBe(without.availableMax);
    }
  });

  it("a fresh charting read makes it out of 7", () => {
    const r = computeSetup(stock({ scores: { charting: 3 }, manualScoredAt: { charting: "2026-11-20" } }), { nowMs: NOW });
    expect(r.chartingScored).toBe(true);
    expect(r.availableMax).toBe(7);
    expect(r.rawPoints).toBe(6);
    expect(r.score).toBe(8.6); // 6 of 7
    expect(r.grade).toBe("Strong");
  });

  it("one feed alone is not enough for a grade; one feed plus a charting read is", () => {
    const siaOnly = computeSetup(stock({ marketEdge: undefined, scores: { marketEdge: 0 } }), { nowMs: NOW });
    expect(siaOnly.grade).toBeNull();
    expect(siaOnly.score).toBeNull();
    const withChart = computeSetup(stock({ marketEdge: undefined, scores: { marketEdge: 0, charting: 2 }, manualScoredAt: { charting: "2026-11-20" } }), { nowMs: NOW });
    expect(withChart.availableMax).toBe(5);
    expect(withChart.score).toBe(8); // 4 of 5
  });
});

describe("Boosted.ai is hidden, but the scoring prompt (and so the rubric hash) is unchanged", () => {
  const keys = (groups: typeof ALL_GROUPS) => groups.flatMap((g) => g.categories.map((c) => c.key));
  it("the category is not shown anywhere a group is listed", () => {
    expect(SETUP_GROUP.categories.map((c) => c.key)).toEqual(["charting", "relativeStrength", "marketEdge"]);
    expect(keys(VISIBLE_GROUPS)).not.toContain("aiRating");
  });
  it("the stored list still carries it, in its old place and with its old label, so the prompt text is byte-identical", () => {
    const setup = ALL_GROUPS[ALL_GROUPS.length - 1].categories.map((c) => `${c.key} (${c.label})`);
    expect(setup).toEqual(["charting (Charting)", "relativeStrength (SIA (relative strength))", "aiRating (BoostedAI (AI rating))", "marketEdge (MarketEdge (Power Rating))"]);
    expect(SCORING_PROMPT).toContain("relativeStrength (SIA (relative strength)), aiRating (BoostedAI (AI rating)), marketEdge (MarketEdge (Power Rating))");
  });
});
