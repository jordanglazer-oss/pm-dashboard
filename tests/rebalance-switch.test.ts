import { describe, it, expect } from "vitest";
import { checkSwitches, pricesAfterSwitches, sameSymbol, normalizeBuyTicker, switchReachesGroup, type SwitchDraft, type SwitchCheckContext, type BuyInfo, type SwitchKind } from "@/app/lib/rebalance-switch";

const BUYS: Record<string, BuyInfo> = {
  AAPL: { found: true, kind: "stock" }, "SHOP.TO": { found: true, kind: "stock" }, MSFT: { found: true, kind: "stock" },
  "CLS.TO": { found: true, kind: "stock" }, TSLA: { found: true, kind: "stock" },
  QQQM: { found: true, kind: "fund" }, "ZCN.TO": { found: true, kind: "fund" }, NOPE: { found: false },
};
const KINDS: Record<string, SwitchKind> = { NVDA: "stock", "CLS-T": "stock", "XIU-T": "fund", JBND: "fund", AAPL: "stock" };
const ctx: SwitchCheckContext = {
  sellable: ["NVDA", "CLS-T", "XIU-T", "JBND"],
  buyInfo: (t) => BUYS[t.toUpperCase()],
  sellKind: (s) => KINDS[s],
  groups: [
    { id: "pim", name: "PIM", symbols: ["NVDA", "CLS-T", "XIU-T", "JBND"] },
    { id: "no-us-situs", name: "No US Situs", symbols: ["CLS-T", "XIU-T"] },
    { id: "kpmg", name: "KPMG", symbols: ["NVDA", "MSFT"] },
  ],
};

const row = (patch: Partial<SwitchDraft>): SwitchDraft => ({
  id: patch.id ?? "a",
  sellSymbol: "NVDA", sellPrice: "100", buyTicker: "AAPL", buyPrice: "200", buyName: "Apple",
  excludedGroupIds: [],
  ...patch,
});

describe("checkSwitches", () => {
  it("passes a complete switch", () => {
    const r = checkSwitches([row({})], ctx);
    expect(r.ok).toBe(true);
    expect(r.ready).toHaveLength(1);
    expect(r.errors).toEqual({});
  });

  it("ignores blank rows and is not ok with nothing filled", () => {
    const r = checkSwitches([row({ sellSymbol: "", buyTicker: "" })], ctx);
    expect(r.ok).toBe(false);
    expect(r.ready).toHaveLength(0);
    expect(r.errors).toEqual({});
  });

  it("needs both sides and both prices", () => {
    expect(checkSwitches([row({ buyTicker: "" })], ctx).errors.a).toMatch(/buy/);
    expect(checkSwitches([row({ sellSymbol: "" })], ctx).errors.a).toMatch(/sell/);
    expect(checkSwitches([row({ sellPrice: "" })], ctx).errors.a).toMatch(/sell price/);
    expect(checkSwitches([row({ buyPrice: "0" })], ctx).errors.a).toMatch(/buy price/);
    expect(checkSwitches([row({ buyPrice: "abc" })], ctx).errors.a).toMatch(/buy price/);
  });

  it("refuses the same name on both sides, across -T / .TO spellings", () => {
    const r = checkSwitches([row({ sellSymbol: "CLS-T", buyTicker: "CLS.TO" })], ctx);
    expect(r.errors.a).toMatch(/same name/);
  });

  it("refuses a sell that is not held", () => {
    expect(checkSwitches([row({ sellSymbol: "TSLA" })], ctx).errors.a).toMatch(/not held/);
  });

  it("takes any ticker that was found, on the Watchlist or not", () => {
    expect(checkSwitches([row({ buyTicker: "TSLA" })], ctx).ok).toBe(true);
    expect(checkSwitches([row({ sellSymbol: "XIU-T", buyTicker: "ZCN.TO" })], ctx).ok).toBe(true);
  });

  it("waits for a ticker still being looked up and refuses one that was not found", () => {
    const waiting = checkSwitches([row({ buyTicker: "ZZZZ" })], ctx);
    expect(waiting.ok).toBe(false);
    expect(waiting.errors.a).toMatch(/Checking ZZZZ/);
    expect(checkSwitches([row({ buyTicker: "NOPE" })], ctx).errors.a).toMatch(/not found/);
  });

  it("refuses a fund for a stock and a stock for a fund", () => {
    expect(checkSwitches([row({ buyTicker: "QQQM" })], ctx).errors.a).toMatch(/is a fund or ETF and NVDA is a stock/);
    expect(checkSwitches([row({ sellSymbol: "XIU-T", buyTicker: "AAPL" })], ctx).errors.a).toMatch(/is a stock and XIU-T is a fund/);
  });

  it("for a fund, only the models holding the sold name count as already holding the buy", () => {
    // KPMG holds QQQM but not XIU-T: a fund switch never touches KPMG.
    const c: SwitchCheckContext = { ...ctx, groups: [...ctx.groups.slice(0, 2), { id: "kpmg", name: "KPMG", symbols: ["NVDA", "QQQM"] }] };
    expect(checkSwitches([row({ sellSymbol: "XIU-T", buyTicker: "QQQM" })], c).ok).toBe(true);
    const held: SwitchCheckContext = { ...ctx, groups: [{ id: "pim", name: "PIM", symbols: ["XIU-T", "QQQM"] }] };
    expect(checkSwitches([row({ sellSymbol: "XIU-T", buyTicker: "QQQM" })], held).errors.a).toMatch(/already held in PIM/);
  });

  it("refuses a buy already held in a ticked model, and allows it once unticked", () => {
    const bad = checkSwitches([row({ buyTicker: "MSFT" })], ctx);
    expect(bad.errors.a).toMatch(/already held in KPMG/);
    const good = checkSwitches([row({ buyTicker: "MSFT", excludedGroupIds: ["kpmg"] })], ctx);
    expect(good.ok).toBe(true);
  });

  it("refuses when no ticked model holds the sold name, or every model is unticked", () => {
    expect(checkSwitches([row({ excludedGroupIds: ["pim", "kpmg"] })], ctx).errors.a).toMatch(/holds NVDA/);
    expect(checkSwitches([row({ excludedGroupIds: ["pim", "kpmg", "no-us-situs"] })], ctx).errors.a).toMatch(/at least one model/);
  });

  it("refuses a name used in two switches", () => {
    const twoSells = checkSwitches([row({ id: "a" }), row({ id: "b", buyTicker: "SHOP.TO" })], ctx);
    expect(twoSells.ok).toBe(false);
    expect(twoSells.errors.a).toMatch(/more than one/);
    const twoBuys = checkSwitches([row({ id: "a" }), row({ id: "b", sellSymbol: "CLS-T" })], ctx);
    expect(twoBuys.errors.b).toMatch(/more than one/);
    const chain = checkSwitches(
      [row({ id: "a", sellSymbol: "NVDA", buyTicker: "AAPL" }), row({ id: "b", sellSymbol: "AAPL", buyTicker: "SHOP.TO" })],
      { ...ctx, sellable: [...ctx.sellable, "AAPL"] },
    );
    expect(chain.ok).toBe(false);
  });

  it("passes two independent switches", () => {
    const r = checkSwitches([row({ id: "a" }), row({ id: "b", sellSymbol: "CLS-T", buyTicker: "SHOP.TO" })], ctx);
    expect(r.ok).toBe(true);
    expect(r.ready.map((d) => d.id)).toEqual(["a", "b"]);
  });
});

describe("pricesAfterSwitches", () => {
  it("drops the sold name's price and adds the bought name at its buy price", () => {
    const out = pricesAfterSwitches({ NVDA: "101", "XIU-T": "35.5" }, [row({ buyTicker: "aapl" })]);
    expect(out).toEqual({ "XIU-T": "35.5", AAPL: "200" });
  });
  it("is the entered prices unchanged with no switch", () => {
    expect(pricesAfterSwitches({ NVDA: "101" }, [])).toEqual({ NVDA: "101" });
  });
});

describe("sameSymbol", () => {
  it("treats -T and .TO as one and never matches blanks", () => {
    expect(sameSymbol("CLS-T", "cls.to")).toBe(true);
    expect(sameSymbol("", "")).toBe(false);
    expect(sameSymbol("NVDA", "AAPL")).toBe(false);
  });
});

describe("normalizeBuyTicker", () => {
  it("upper-cases, saves a Toronto -T as .TO and leaves fund codes alone", () => {
    expect(normalizeBuyTicker(" xiu-t ")).toBe("XIU.TO");
    expect(normalizeBuyTicker("qqqm")).toBe("QQQM");
    expect(normalizeBuyTicker("zcn.to")).toBe("ZCN.TO");
    expect(normalizeBuyTicker("fid5982-t")).toBe("FID5982");
    expect(normalizeBuyTicker("xus.u")).toBe("XUS.U");
  });
});

describe("switchReachesGroup", () => {
  it("a stock reaches every ticked model, a fund only the models holding the sold name", () => {
    expect(switchReachesGroup("stock", ["NVDA"], "CLS-T")).toBe(true);
    expect(switchReachesGroup("fund", ["NVDA"], "XIU-T")).toBe(false);
    expect(switchReachesGroup("fund", ["XIU.TO"], "XIU-T")).toBe(true);
  });
});
