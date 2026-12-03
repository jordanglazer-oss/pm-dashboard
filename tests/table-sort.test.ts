import { describe, expect, it } from "vitest";
import { cellValue, compareCells } from "@/app/lib/table-sort";

const order = (cells: string[], dir: "asc" | "desc") => {
  const vals = cells.map(cellValue);
  const filled = vals.filter((v) => !v.empty);
  const numeric = filled.filter((v) => v.num != null).length / Math.max(1, filled.length) >= 0.6;
  return [...vals].sort((a, b) => compareCells(a, b, dir, numeric)).map((v) => v.text);
};

describe("click-a-heading table sorter: reading a cell", () => {
  it("reads dressed-up figures as numbers", () => {
    expect(cellValue("+12.34%").num).toBe(12.34);
    expect(cellValue("−4.50").num).toBe(-4.5);
    expect(cellValue("-4.50 pts").num).toBe(-4.5);
    expect(cellValue("(1,234)").num).toBe(-1234);
    expect(cellValue("C$188.44").num).toBe(188.44);
    expect(cellValue("27.8x").num).toBe(27.8);
    expect(cellValue("1.2M").num).toBe(1_200_000);
    expect(cellValue("3 of 4").num).toBe(3);
    expect(cellValue("2.4/33").num).toBe(2.4);
  });
  it("reads dates as dates, and names as text", () => {
    expect(cellValue("2026-12-03").num).toBe(Date.UTC(2026, 11, 3));
    expect(cellValue("Dec 3, 2026").num).toBe(Date.UTC(2026, 11, 3));
    expect(cellValue("3M Company").num).toBeNull();
    expect(cellValue("AVGO").num).toBeNull();
    expect(cellValue("—").empty).toBe(true);
  });
  it("sorts numbers by size, text A to Z, and keeps empty cells last either way", () => {
    expect(order(["+2.10%", "—", "−10.00%", "+15.00%"], "desc")).toEqual(["+15.00%", "+2.10%", "−10.00%", "—"]);
    expect(order(["+2.10%", "—", "−10.00%", "+15.00%"], "asc")).toEqual(["−10.00%", "+2.10%", "+15.00%", "—"]);
    expect(order(["nvda", "AVGO", "", "Celestica"], "asc")).toEqual(["AVGO", "Celestica", "nvda", ""]);
    expect(order(["Dec 3, 2026", "Nov 28, 2026", "2026-12-01"], "desc")).toEqual(["Dec 3, 2026", "2026-12-01", "Nov 28, 2026"]);
  });
});
