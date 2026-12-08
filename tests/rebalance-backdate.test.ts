import { describe, it, expect } from "vitest";
import {
  allowedBackdates, backdateProblem, backdateIso, tradesAfter, seriesMissingDay, cutPerformance, reassertCut, prevWeekday,
} from "@/app/lib/rebalance-backdate";
import type { PimPerformanceData, PimPortfolioState } from "@/app/lib/pim-types";

const day = (date: string, value: number, anchored?: boolean) => ({ date, value, dailyReturn: 0.1, ...(anchored ? { anchored } : {}) });
const perf = (): PimPerformanceData => ({
  models: [
    { groupId: "pim", profile: "balanced", history: [day("2026-12-03", 100), day("2026-12-04", 101), day("2026-12-07", 102), day("2026-12-08", 103)], lastUpdated: "x" },
    { groupId: "pim", profile: "allEquity", history: [day("2026-12-04", 200), day("2026-12-07", 202, true), day("2026-12-08", 204)], lastUpdated: "x" },
    { groupId: "kpmg", profile: "balanced", history: [day("2026-12-04", 50), day("2026-12-07", 51), day("2026-12-08", 52)], lastUpdated: "x" },
  ],
  lastUpdated: "x",
  yesterdayFinalizedOn: "2026-12-08",
} as PimPerformanceData);

describe("dates", () => {
  it("offers the last five weekdays, newest first, skipping the weekend", () => {
    expect(allowedBackdates("2026-12-08")).toEqual(["2026-12-07", "2026-12-04", "2026-12-03", "2026-12-02", "2026-12-01"]);
    expect(prevWeekday("2026-12-07")).toBe("2026-12-04");
  });
  it("refuses today, a future day, a weekend, an older day and a malformed date", () => {
    expect(backdateProblem("2026-12-07", "2026-12-08")).toBeNull();
    expect(backdateProblem("2026-12-08", "2026-12-08")).toMatch(/last 5 trading days/);
    expect(backdateProblem("2026-12-09", "2026-12-08")).toMatch(/last 5/);
    expect(backdateProblem("2026-12-06", "2026-12-08")).toMatch(/last 5/);
    expect(backdateProblem("2026-11-30", "2026-12-08")).toMatch(/last 5/);
    expect(backdateProblem("12/07/2026", "2026-12-08")).toMatch(/Pick/);
    expect(backdateProblem(undefined, "2026-12-08")).toMatch(/Pick/);
  });
  it("stamps trades on that Eastern day", () => {
    expect(backdateIso("2026-12-07")).toBe("2026-12-07T20:00:00.000Z");
    expect(new Date(backdateIso("2026-07-07")).toLocaleDateString("en-CA", { timeZone: "America/New_York" })).toBe("2026-07-07");
    expect(new Date(backdateIso("2026-12-07")).toLocaleDateString("en-CA", { timeZone: "America/New_York" })).toBe("2026-12-07");
  });
});

describe("tradesAfter", () => {
  const state = {
    groupStates: [
      { groupId: "pim", lastRebalance: null, trackingStart: null, transactions: [
        { id: "1", date: "2026-12-07T15:00:00Z", symbol: "NVDA", direction: "buy", profile: "balanced" },
        { id: "2", date: "2026-12-08T15:00:00Z", symbol: "AAPL", direction: "sell" },
      ] },
      { groupId: "kpmg", lastRebalance: null, trackingStart: null, transactions: [{ id: "3", date: "2026-12-08T15:00:00Z", symbol: "RY", direction: "buy" }] },
    ],
    lastUpdated: "",
  } as unknown as PimPortfolioState;
  it("lists only this group's trades dated after the day", () => {
    expect(tradesAfter(state, "pim", "2026-12-07")).toEqual(["2026-12-08 sell AAPL"]);
    expect(tradesAfter(state, "pim", "2026-12-04")).toHaveLength(2);
    expect(tradesAfter(state, "pim", "2026-12-08")).toEqual([]);
    expect(tradesAfter(null, "pim", "2026-12-07")).toEqual([]);
  });
});

describe("cutPerformance", () => {
  it("drops later days, pins the day, leaves other groups and earlier days alone", () => {
    const before = perf();
    const { perf: after, anchored, dropped, series } = cutPerformance(before, "2026-12-07", { groupId: "pim" });
    expect(series).toBe(2);
    expect(dropped).toBe(2);
    expect(anchored).toBe(1); // allEquity's was already pinned
    const bal = after.models[0].history;
    expect(bal.map((h) => h.date)).toEqual(["2026-12-03", "2026-12-04", "2026-12-07"]);
    expect(bal[2].anchored).toBe(true);
    expect(bal[2].value).toBe(102);
    expect(bal[0].anchored).toBeUndefined();
    expect(after.models[2]).toBe(before.models[2]); // kpmg untouched
    expect(after.yesterdayFinalizedOn).toBeUndefined();
    // The input is not mutated.
    expect(before.models[0].history).toHaveLength(4);
    expect(before.models[0].history[2].anchored).toBeUndefined();
    expect(before.yesterdayFinalizedOn).toBe("2026-12-08");
  });
  it("cuts every group when asked", () => {
    const { perf: after, series, dropped } = cutPerformance(perf(), "2026-12-07", { groupId: "pim", allGroups: true });
    expect(series).toBe(3);
    expect(dropped).toBe(3);
    expect(after.models[2].history.map((h) => h.date)).toEqual(["2026-12-04", "2026-12-07"]);
  });
  it("cuts further back", () => {
    const { perf: after } = cutPerformance(perf(), "2026-12-04", { groupId: "pim" });
    expect(after.models[0].history.map((h) => h.date)).toEqual(["2026-12-03", "2026-12-04"]);
    expect(after.models[0].history[1].anchored).toBe(true);
  });
});

describe("an old series that stopped before the day", () => {
  const withOld = () => {
    const p = perf();
    p.models.push({ groupId: "pim", profile: "stocks", history: [day("2026-10-01", 90), day("2026-10-02", 91)], lastUpdated: "x" } as PimPerformanceData["models"][number]);
    return p;
  };
  it("does not block the date and is left untouched by the cut", () => {
    expect(seriesMissingDay(withOld(), "pim", "2026-12-07")).toEqual([]);
    const before = withOld();
    const { perf: after, anchored } = cutPerformance(before, "2026-12-07", { groupId: "pim" });
    expect(after.models[3]).toBe(before.models[3]);
    expect(anchored).toBe(1);
  });
  it("still flags a series that is current but has not recorded the day yet", () => {
    const p = perf();
    p.models[0].history = p.models[0].history.filter((h) => h.date <= "2026-12-04");
    expect(seriesMissingDay(p, "pim", "2026-12-07")).toEqual(["pim balanced"]);
  });
});

describe("seriesMissingDay", () => {
  it("names the series with no entry for the day", () => {
    expect(seriesMissingDay(perf(), "pim", "2026-12-07")).toEqual([]);
    expect(seriesMissingDay(perf(), "pim", "2026-12-03")).toEqual(["pim allEquity"]);
    expect(seriesMissingDay(perf(), "pim", "2026-12-03", true)).toEqual(["pim allEquity", "kpmg balanced"]);
  });
});

describe("reassertCut", () => {
  it("restores the cut-over after a refresh rewrote the day or added later days", () => {
    const pre = perf();
    // A refresh ran in between: it rewrote Dec 7 and re-added Dec 8 on the series in scope.
    const fresh = perf();
    fresh.models[0].history[2] = day("2026-12-07", 999);
    fresh.models[2].history.push(day("2026-12-09", 53));
    const out = reassertCut(fresh, pre, "2026-12-07", { groupId: "pim" });
    expect(out.models[0].history.map((h) => [h.date, h.value])).toEqual([["2026-12-03", 100], ["2026-12-04", 101], ["2026-12-07", 102]]);
    expect(out.models[0].history[2].anchored).toBe(true);
    expect(out.models[2].history).toHaveLength(4); // other group untouched
  });
});
