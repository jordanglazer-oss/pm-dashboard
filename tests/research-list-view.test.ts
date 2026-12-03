import { describe, expect, it } from "vitest";
import { LIST_SOURCE, formatCell, listColumns, listEntries, listUpdatedOn, newestAdded } from "@/app/lib/research-list-view";

describe("research list view", () => {
  const upticks = [
    { ticker: "ANET", name: "Arista", sector: "Technology", price: 100, support: "92", resistance: "118", dateAdded: "2026-11-20", priceWhenAdded: 95 },
    { ticker: "PWR", name: "Quanta", sector: "Industrials", price: 300, support: "", resistance: "", dateAdded: "2026-11-28", priceWhenAdded: 0 },
  ];

  it("shows only the columns the list has data for", () => {
    expect(listColumns(upticks).map((c) => c.key)).toEqual(["sector", "dateAdded", "priceWhenAdded", "support", "resistance"]);
    expect(listColumns([{ ticker: "AAA", priceWhenAdded: 0 }])).toEqual([]);
  });

  it("leaves a cell empty when the entry does not carry it", () => {
    const pwa = listColumns(upticks).find((c) => c.key === "priceWhenAdded")!;
    expect(formatCell(upticks[0], pwa)).toBe("95.00");
    expect(formatCell(upticks[1], pwa)).toBe("");
  });

  it("formats each kind", () => {
    const e = { ticker: "X", perfYTD: -3.24, currentYield: 2.5, equateRank: 4, mktCap: 12500, trendAligned: false, qualityRating: 4.5 };
    const by = Object.fromEntries(listColumns([e]).map((c) => [c.key, formatCell(e, c)]));
    expect(by).toEqual({ perfYTD: "-3.2%", currentYield: "2.5%", equateRank: "#4", mktCap: "$12.5B", trendAligned: "No", qualityRating: "4.5 / 5" });
  });

  it("orders a ranked list by its rank and drops blank tickers", () => {
    const research = { equateCad: [{ ticker: "B.TO", equateRank: 2 }, { ticker: "" }, { ticker: "A.TO", equateRank: 1 }], other: "x" };
    expect(listEntries(research, "equateCad").map((e) => e.ticker)).toEqual(["A.TO", "B.TO"]);
    expect(listEntries(research, "other")).toEqual([]);
    expect(listEntries(null, "equateCad")).toEqual([]);
  });

  it("finds the newest date added", () => {
    expect(newestAdded(upticks)).toBe("2026-11-28");
    expect(newestAdded([{ ticker: "X", dateAdded: "11/3/2026" }])).toBeNull();
  });

  it("reads a list's last-updated day from the intake's scan dates, and never guesses one", () => {
    const research = { scanDates: { "rbc-us-focus": "2026-12-01", "veritas-vlist": "not a date" }, rbcUsFocus: [{ ticker: "AAA", dateAdded: "2026-10-01" }] };
    expect(listUpdatedOn(research, "rbcUsFocus")).toBe("2026-12-01");
    expect(listUpdatedOn(research, "veritasVList")).toBeNull();
    expect(listUpdatedOn(research, "fundstratTop")).toBeNull(); // no date on file
    expect(listUpdatedOn(research, "newtonUpticks")).toBeNull(); // not read in through the intake
    expect(listUpdatedOn(null, "rbcUsFocus")).toBeNull();
  });

  it("names an intake source only for lists the ranked table knows", async () => {
    const { RANKED_LISTS } = await import("@/app/lib/research-ranked");
    const keys = RANKED_LISTS.map((l) => l.key as string);
    for (const k of Object.keys(LIST_SOURCE)) expect(keys).toContain(k);
  });
});
