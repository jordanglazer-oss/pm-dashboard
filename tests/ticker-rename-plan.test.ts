import { describe, expect, it } from "vitest";
import { findLegacyTickers, planRename } from "@/app/lib/ticker-rename-plan";
import { resolveFactsetId } from "@/app/lib/factset-symbols";

describe("storing Canadian tickers as .TO keeps the FactSet link", () => {
  it("gives the same FactSet identifier for -T and .TO", () => {
    for (const [a, b] of [["CNR-T", "CNR.TO"], ["CLS-T", "CLS.TO"], ["SHOP-T", "SHOP.TO"], ["BBD.B-T", "BBD-B.TO"], ["QQC.F-T", "QQC-F.TO"], ["TECK.B-T", "TECK-B.TO"]]) {
      expect(resolveFactsetId(a)).toEqual(resolveFactsetId(b));
    }
    expect(resolveFactsetId("CNR.TO")).toEqual({ source: "factset", id: "CNR-CA" });
  });
  it("plans the rename and reports the identifier before and after", () => {
    expect(planRename("cnr-t")).toEqual({ from: "CNR-T", to: "CNR.TO", factsetBefore: "CNR-CA", factsetAfter: "CNR-CA", factsetSame: true });
    expect(planRename("BBD.B-T").to).toBe("BBD-B.TO");
    expect(planRename("BBD.B-T").factsetSame).toBe(true);
  });
  it("leaves fund codes and non-Toronto listings as stored", () => {
    expect(planRename("FID5982-T").hold).toMatch(/mutual fund code/);
    expect(planRename("FINN-T").hold).toMatch(/NEO/);
    expect(planRename("CNR-T").hold).toBeUndefined();
  });
  it("finds -T tickers used as record keys and as values, and ignores other text", () => {
    const hits = findLegacyTickers({ "CNR-T": [{ date: "2026-11-30" }], list: [{ ticker: "SHOP-T", note: "bought SHOP-T today" }, { symbol: "RY.TO" }, { symbol: "AAPL" }] });
    expect(hits.asKey).toEqual({ "CNR-T": 1 });
    expect(hits.asValue).toEqual({ "SHOP-T": 1 });
    expect(hits.dotTo).toBe(1);
  });
});
