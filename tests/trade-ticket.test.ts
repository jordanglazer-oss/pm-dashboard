import { describe, it, expect } from "vitest";
import {
  carriedRebalancePrice, checkQueue, checkTicket, coreBookIntake, shiftTargetsToCore, spreadProceeds, defaultBuyCurrency, isFundCode, moveWeightToBuy, sameName, symbolCurrency, verifySaved,
  type TicketContext, type TradeTicket,
} from "@/app/lib/trade-ticket";
import { planTrade } from "@/app/lib/trade-plan";
import type { PimHolding, PimModelData, PimPortfolioPositions } from "@/app/lib/pim-types";
import { equitySum, group, h, weightOf } from "./helpers";

const USD = { currency: "USD" as const };
const FI = { assetClass: "fixedIncome" as const };
const pim = group("pim", [
  h("XUS.U", 0.5, { ...USD, bucket: "core" }), h("GRNJ", 0.08, { ...USD, bucket: "thematic" }), h("GRNY", 0.06, { ...USD, bucket: "thematic" }),
  h("NVDA", 0.36, { ...USD, bucket: "alpha" }), h("JBND", 0.5, { ...USD, ...FI }), h("XSB.TO", 0.5, FI),
]);
const kpmg = group("kpmg", [
  h("XUS.U", 0.94, { ...USD, bucket: "core" }), h("GRNY", 0.06, { ...USD, bucket: "thematic" }), h("JBND", 1, { ...USD, ...FI }),
]);
const situs = group("no-us-situs", [h("FID5982", 1, { bucket: "thematic" })]);
const groups = [pim, kpmg, situs];

const FOUND: Record<string, { found: boolean; kind?: "stock" | "fund"; name?: string }> = {
  XLK: { found: true, kind: "fund", name: "Technology Select Sector SPDR" }, AAPL: { found: true, kind: "stock" },
  LDM201: { found: false }, NOPE: { found: false }, "XUS.U": { found: true, kind: "fund" },
};
const ctx = (excludedGroupIds: string[] = []): TicketContext => ({
  groups: groups.map((g) => ({ id: g.id, name: g.name, holdings: g.holdings, held: g.id === "pim" ? g.holdings.map((x) => x.symbol) : [] })),
  bucketOf: (x: PimHolding) => x.bucket ?? "alpha",
  buyInfo: (t) => FOUND[t],
  sellKind: (s) => (s === "NVDA" ? "stock" : "fund"),
  excludedGroupIds,
});
const ticket = (sells: string[], buyTicker: string, p: Partial<TradeTicket> = {}): TradeTicket => ({
  id: "a", sells: sells.map((symbol) => ({ symbol, price: "10", percent: "100" })), buyTicker, buyPrice: buyTicker ? "20" : "", ...p,
});

describe("two sales funding one buy (GRNJ + GRNY into XLK)", () => {
  it("passes and gives XLK the combined weight, model by model", () => {
    const r = checkTicket(ticket(["GRNJ", "GRNY"], "XLK"), ctx());
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.effects.find((e) => e.groupId === "pim")!.buyAfter).toBeCloseTo(0.14);
    expect(r.effects.find((e) => e.groupId === "kpmg")!.buyAfter).toBeCloseTo(0.06);
    expect(r.effects.find((e) => e.groupId === "no-us-situs")!.applies).toBe(false);
  });

  it("running the two legs gives the same weight and the sleeve still adds up", () => {
    const buy = { symbol: "XLK", name: "XLK", currency: "USD" as const, assetClass: "equity" as const, bucket: "thematic" as const };
    const one = moveWeightToBuy(pim.holdings, pim.holdings.find((x) => x.symbol === "GRNJ")!, buy);
    const two = moveWeightToBuy(one, one.find((x) => x.symbol === "GRNY")!, buy);
    expect(weightOf(two, "XLK")).toBeCloseTo(0.14);
    expect(two.filter((x) => x.symbol === "XLK")).toHaveLength(1);
    expect(two.some((x) => x.symbol === "GRNJ" || x.symbol === "GRNY")).toBe(false);
    expect(equitySum(two)).toBeCloseTo(equitySum(pim.holdings));
    expect(weightOf(two, "NVDA")).toBe(0.36);
  });
});

describe("a fund code (JBND into LDM201)", () => {
  it("can be recorded with no price feed, with a warning", () => {
    const r = checkTicket(ticket(["JBND"], "LDM201"), ctx());
    expect(r.ok).toBe(true);
    expect(r.warnings.join()).toMatch(/No price feed/);
    expect(r.effects.find((e) => e.groupId === "kpmg")!.buyAfter).toBeCloseTo(1);
  });

  it("is Canadian dollars unless the model holding or its name says otherwise", () => {
    expect(isFundCode("LDM201")).toBe(true);
    expect(isFundCode("XLK")).toBe(false);
    expect(symbolCurrency("FID5982-T", { groups })).toBe("CAD");
    expect(symbolCurrency("LDM201", { groups: [group("x", [h("LDM201", 1, USD)])] })).toBe("USD");
    expect(defaultBuyCurrency("LDM201", { groups }, { currency: "CAD", name: "Some Fund Series F USD" })).toBe("USD");
    expect(defaultBuyCurrency("XLK", { groups }, { currency: "USD" })).toBe("USD");
    expect(symbolCurrency("XUS.U")).toBe("USD");
    expect(symbolCurrency("XSB.TO")).toBe("CAD");
    expect(sameName("FID5982", "FID5982-T")).toBe(true);
  });

  it("sizes units in the fund's own currency, not the sold name's", () => {
    const positions = [{ groupId: "pim", profile: "balanced", cashBalance: 0, positions: [{ symbol: "JBND", units: 100, costBasis: 60 }] }] as unknown as PimPortfolioPositions[];
    const args = { sellSymbol: "JBND", buySymbol: "LDM201", sellPrice: 50, buyPrice: 10, sellPercent: 100, usdCadRate: 1.4, positions, models: { groups } as unknown as PimModelData };
    expect(planTrade(args).totalUnitsToBuy).toBeCloseTo(700);
    expect(planTrade({ ...args, buyCurrency: "USD" }).totalUnitsToBuy).toBeCloseTo(500);
  });
});

describe("model selection", () => {
  it("leaves an unticked model out and refuses when no ticked model holds the name", () => {
    const r = checkTicket(ticket(["GRNJ"], "XLK"), ctx(["pim"]));
    expect(r.effects.find((e) => e.groupId === "pim")!.included).toBe(false);
    expect(r.errors.join()).toMatch(/None of the ticked models holds GRNJ/);
  });
  it("needs at least one model", () => {
    expect(checkTicket(ticket(["GRNJ"], "XLK"), ctx(groups.map((g) => g.id))).errors.join()).toMatch(/at least one model/);
  });
});

describe("refusals", () => {
  const err = (t: TradeTicket, ex: string[] = []) => checkTicket(t, ctx(ex)).errors.join(" | ");
  it("prices, percentages, duplicates, same name twice", () => {
    expect(err({ ...ticket(["GRNJ"], "XLK"), buyPrice: "" })).toMatch(/buy price/);
    expect(err({ ...ticket([], "XLK"), sells: [{ symbol: "GRNJ", price: "", percent: "100" }] })).toMatch(/sell price/);
    expect(err({ ...ticket([], "XLK"), sells: [{ symbol: "GRNJ", price: "1", percent: "140" }] })).toMatch(/between 1 and 100/);
    expect(err(ticket(["GRNJ", "GRNJ"], "XLK"))).toMatch(/listed twice/);
    expect(err(ticket(["XUS.U"], "XUS.U"))).toMatch(/both sides/);
  });
  it("an unknown ticker, and one still being looked up", () => {
    expect(err(ticket(["GRNJ"], "NOPE"))).toMatch(/not found/);
    expect(err(ticket(["GRNJ"], "ZZZ"))).toMatch(/Checking/);
  });
  it("names from different sleeves or buckets", () => {
    expect(err(ticket(["GRNJ", "JBND"], "XLK"))).toMatch(/different sleeves/);
    expect(err(ticket(["GRNJ", "XUS.U"], "XLK"))).toMatch(/different buckets/);
  });
  it("selling a sleeve's only holding with nothing bought, unless that model is unticked", () => {
    expect(err(ticket(["JBND"], ""))).toMatch(/Nothing else in that sleeve .*KPMG/);
    expect(err(ticket(["JBND"], ""), ["kpmg"])).toBe("");
  });
});

it("a name sold in full cannot be sold again by a later trade in the same model", () => {
  const ids = groups.map((g) => g.id);
  const a = { ticket: ticket(["GRNJ"], "XLK"), excludedGroupIds: [] };
  const b = { ticket: { ...ticket(["GRNJ"], "AAPL"), id: "b" }, excludedGroupIds: [] };
  expect(checkQueue([a, b], ids).b).toMatch(/already sold/);
  expect(checkQueue([{ ...a, excludedGroupIds: ["pim"] }, { ...b, excludedGroupIds: ["kpmg", "no-us-situs"] }], ids)).toEqual({});
});

it("carries the drift of what was replaced, weighted when already held", () => {
  expect(carriedRebalancePrice({ buyPrice: 200, sellPrice: 11, soldRebalancePrice: 10, soldWeight: 0.1, buyWeight: 0 })).toBeCloseTo(200 / 1.1);
  expect(carriedRebalancePrice({ buyPrice: 200, sellPrice: 10, soldRebalancePrice: 10, soldWeight: 0.1, buyRebalancePrice: 100, buyWeight: 0.1 })).toBeCloseTo(200 / 1.5);
});

it("verifySaved names the model that did not take the change", () => {
  const want = { groups: [group("pim", [h("XLK", 1)])] };
  expect(verifySaved(want, want, ["XLK", "GRNJ"])).toEqual([]);
  expect(verifySaved({ groups: [group("pim", [h("GRNJ", 1)])] }, want, ["XLK", "GRNJ"])).toEqual(["PIM: XLK is missing", "PIM: GRNJ is still there"]);
});

describe("Managed Alpha sold into a fund the models already hold as Core", () => {
  it("is allowed, says so, and adds the weight to the Core holding", () => {
    const r = checkTicket(ticket(["GRNJ", "GRNY"], "XUS.U"), ctx());
    expect(r.ok).toBe(true);
    expect(r.intoCore).toBe(true);
    expect(r.warnings.join()).toMatch(/14\.00% of equity from Managed Alpha to Core in PIM/);
    expect(r.effects.find((e) => e.groupId === "pim")!.buyAfter).toBeCloseTo(0.64);
  });
  it("stays refused when models disagree on the bought name's bucket, and the flag stays off otherwise", () => {
    const c = ctx();
    const mixed = { ...c, groups: c.groups.map((g) => (g.id === "kpmg" ? { ...g, holdings: g.holdings.map((x) => (x.symbol === "XUS.U" ? { ...x, bucket: "thematic" as const } : x)) } : g)) };
    expect(checkTicket(ticket(["GRNJ"], "XUS.U"), mixed).errors.join()).toMatch(/already held as Core/);
    expect(checkTicket(ticket(["GRNJ"], "XLK"), c).intoCore).toBe(false);
  });
  it("moves the targets, never below zero", () => {
    expect(shiftTargetsToCore({ core: 0.6, thematic: 0.2, alpha: 0.2 }, 0.14)).toEqual({ core: 0.74, thematic: 0.06, alpha: 0.2 });
    expect(shiftTargetsToCore({ core: 0.6, thematic: 0.1 }, 0.14)).toEqual({ core: 0.7, thematic: 0 });
  });
  it("sleeve books keep their value and the drift between the other names", () => {
    const px = () => 10;
    const val = (ps: { units: number }[]) => ps.reduce((a, p) => a + p.units * 10, 0);
    const spread = spreadProceeds([{ symbol: "A", units: 30, costBasis: 8 }, { symbol: "B", units: 10, costBasis: 8 }], 100, px);
    expect(val(spread)).toBeCloseTo(500);
    expect(spread[0].units / spread[1].units).toBeCloseTo(3);
    const core = coreBookIntake([{ symbol: "XLK", units: 20, costBasis: 8 }, { symbol: "B", units: 60, costBasis: 8 }, { symbol: "C", units: 20, costBasis: 8 }], "XLK", 0.25, px);
    expect(val(core)).toBeCloseTo(1000);
    expect(core[0].units).toBeCloseTo(36);
    expect(core[0].costBasis).toBeCloseTo((20 * 8 + 16 * 10) / 36, 3);
    expect(core[1]).toMatchObject({ units: 48, costBasis: 8 });
  });
});
