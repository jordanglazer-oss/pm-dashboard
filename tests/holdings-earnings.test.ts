import { describe, expect, it } from "vitest";
import { holdingsEarnings, isDirectStock, withinWindow } from "@/app/lib/holdings-earnings";

const match = (a: string, b: string) => a.replace(/(\.TO|-T)$/i, "").toUpperCase() === b.replace(/(\.TO|-T)$/i, "").toUpperCase();
const today = "2026-11-30";

const stocks = [
  { ticker: "GOOGL", name: "Alphabet", instrumentType: "stock", healthData: { earningsDate: "2027-01-28T21:00:00Z" } },
  { ticker: "PWR", name: "Quanta", instrumentType: "stock", healthData: { earningsDate: "2026-12-04" } },
  { ticker: "CLS.TO", name: "Celestica", healthData: { earningsDate: "2026-10-27" } },
  { ticker: "TPL", name: "Texas Pacific Land", instrumentType: "stock" },
  { ticker: "XUS.U", name: "iShares S&P 500", instrumentType: "etf", healthData: { earningsDate: "2026-12-10" } },
  { ticker: "FID5982", name: "Fidelity Global Innovators", instrumentType: "mutual-fund" },
  { ticker: "OLDFUND", name: "Unmarked fund", fundData: { expenseRatio: 1 } },
];
const held = [{ symbol: "XUS.U" }, { symbol: "GOOGL", name: "Alphabet Inc" }, { symbol: "CLS-T" }, { symbol: "PWR" }, { symbol: "TPL" }, { symbol: "FID5982" }, { symbol: "OLDFUND" }, { symbol: "NOTONFILE" }];

describe("Holdings earnings calendar", () => {
  const rows = holdingsEarnings(held, stocks, today, match);
  it("lists only directly held individual stocks", () => {
    expect(rows.map((r) => r.symbol).sort()).toEqual(["CLS-T", "GOOGL", "PWR", "TPL"]);
    expect(isDirectStock(undefined)).toBe(false);
    expect(isDirectStock({ ticker: "X" })).toBe(true);
  });
  it("sorts dated rows soonest first and counts the days away", () => {
    expect(rows.slice(0, 2).map((r) => [r.symbol, r.date, r.daysAway])).toEqual([["PWR", "2026-12-04", 4], ["GOOGL", "2027-01-28", 59]]);
  });
  it("a date already passed is not an upcoming date; it is kept as the last one on file", () => {
    const cls = rows.find((r) => r.symbol === "CLS-T")!;
    expect(cls.date).toBeNull();
    expect(cls.lastOnFile).toBe("2026-10-27");
    expect(rows.find((r) => r.symbol === "TPL")).toMatchObject({ date: null, daysAway: null });
    expect(rows.slice(2).map((r) => r.symbol)).toEqual(["CLS-T", "TPL"]);
  });
  it("the default view is the next six weeks; today counts", () => {
    expect(withinWindow(rows).map((r) => r.symbol)).toEqual(["PWR"]);
    expect(holdingsEarnings([{ symbol: "PWR" }], [{ ticker: "PWR", instrumentType: "stock", healthData: { earningsDate: today } }], today, match)[0].daysAway).toBe(0);
  });
  it("a holding listed twice appears once", () => {
    expect(holdingsEarnings([{ symbol: "PWR" }, { symbol: "PWR" }], stocks, today, match)).toHaveLength(1);
  });
});
