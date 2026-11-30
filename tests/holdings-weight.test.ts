import { describe, expect, it } from "vitest";
import { holdingWeight } from "@/app/lib/holdings-weight";

describe("Holdings weight: live in the All-Equity book, model as a marked fallback", () => {
  it("shows the live weight and keeps the model weight beside it", () => {
    expect(holdingWeight(1.71, 1.82)).toEqual({ pct: 1.71, live: true, modelPct: 1.82 });
  });
  it("falls back to the model weight, marked not live, when there is no live weight", () => {
    expect(holdingWeight(undefined, 1.82)).toEqual({ pct: 1.82, live: false, modelPct: 1.82 });
    expect(holdingWeight(null, 1.82).live).toBe(false);
    expect(holdingWeight(0, 1.82).live).toBe(false);
    expect(holdingWeight(Number.NaN, 1.82)).toEqual({ pct: 1.82, live: false, modelPct: 1.82 });
  });
});
