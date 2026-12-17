import { describe, expect, it } from "vitest";
import { confirmPrices, etDay, markBuy, navForTradeDay, stampBooks, typedBuys, waitingBuys, type ConfirmBook } from "@/app/lib/fund-price-confirm";
import type { PimPortfolioState, PimTransaction } from "@/app/lib/pim-types";

const AT = "2026-12-18T12:00:00.000Z";
const tx = (o: Partial<PimTransaction> = {}): PimTransaction => ({
  id: "b1", date: "2026-12-17T21:30:00.000Z", groupId: "pim", type: "switch", symbol: "LDM201", direction: "buy", price: 10, targetWeight: 0.5, pairedWith: "JBND", ...o,
});
const st = (transactions: PimTransaction[], price = 9): PimPortfolioState => ({
  groupStates: [{ groupId: "pim", lastRebalance: { date: "2026-10-22T00:00:00Z", prices: { LDM201: price } }, trackingStart: null, transactions }], lastUpdated: "",
});
const book = (profile: string, units: number, costBasis = 10): ConfirmBook => ({ groupId: "pim", profile, positions: [{ symbol: "LDM201", units, costBasis }, { symbol: "XSB.TO", units: 7, costBasis: 3 }], cashBalance: 5 });
const navs = (nav: number, date = "2026-12-17") => new Map([["LDM201", [{ date: "2026-12-16", nav: 10 }, { date, nav }]]]);
const est = (books?: { profile: string; units: number; unitsAfter: number }[]) => ({ price: 10, day: "2026-12-17", ...(books ? { books } : {}) });

describe("navForTradeDay", () => {
  it("uses the trade day, else the next published one, never an earlier one", () => {
    const p = [{ date: "2026-12-16", nav: 1 }, { date: "2026-12-18", nav: 3 }];
    expect(navForTradeDay(p, "2026-12-16")?.nav).toBe(1);
    expect(navForTradeDay(p, "2026-12-17")?.nav).toBe(3);
    expect(navForTradeDay(p, "2026-12-19")).toBeNull();
    expect(navForTradeDay([{ date: "2027-01-20", nav: 2 }], "2026-12-17")).toBeNull();
  });
  it("the trade day is the Eastern day", () => expect(etDay("2026-12-18T02:00:00Z")).toBe("2026-12-17"));
});

describe("confirmPrices", () => {
  it("keeps the money spent, corrects units, cost, log and last-rebalance price, touches nothing else", () => {
    const r = confirmPrices({ state: st([tx({ provisional: est([{ profile: "balanced", units: 100, unitsAfter: 100 }]) })]), books: [book("balanced", 100)], navs: navs(10.5), at: AT });
    const p = r.books[0].positions[0];
    expect(p.units).toBeCloseTo(95.2381, 4);
    expect(p.units * p.costBasis).toBeCloseTo(1000, 1);
    expect(p.costBasis).toBeCloseTo(10.5, 4);
    expect(r.books[0].positions[1]).toEqual({ symbol: "XSB.TO", units: 7, costBasis: 3 });
    expect(r.books[0].cashBalance).toBe(5);
    const g = r.state.groupStates[0];
    expect(g.transactions[0]).toMatchObject({ price: 10.5, priceConfirmed: { estimate: 10, navDate: "2026-12-17", source: "feed" } });
    expect(g.transactions[0].provisional).toBeUndefined();
    expect(g.lastRebalance!.prices.LDM201).toBeCloseTo(9.45);
    expect(r.waiting).toEqual([]);
  });
  it("tops up an existing position: only the units this trade bought move", () => {
    const r = confirmPrices({ state: st([tx({ provisional: est([{ profile: "balanced", units: 100, unitsAfter: 300 }]) })]), books: [book("balanced", 300, 8)], navs: navs(9.6), at: AT });
    expect(r.books[0].positions[0].units).toBeCloseTo(200 + 1000 / 9.6, 3);
    expect(r.books[0].positions[0].units * r.books[0].positions[0].costBasis).toBeCloseTo(2400, 0);
  });
  it("waits when only the previous day's price is out", () => {
    const r = confirmPrices({ state: st([tx({ provisional: est() })]), books: [book("balanced", 100)], navs: new Map([["LDM201", [{ date: "2026-12-16", nav: 10 }]]]), at: AT });
    expect(r.changed).toBe(false);
    expect(r.waiting).toHaveLength(1);
  });
  it("leaves a book that changed since the trade, says so, and still corrects the others", () => {
    const books = [{ profile: "balanced", units: 100, unitsAfter: 100 }, { profile: "growth", units: 50, unitsAfter: 50 }];
    const r = confirmPrices({ state: st([tx({ provisional: est(books) })]), books: [book("balanced", 70), book("growth", 50)], navs: navs(10.5), at: AT });
    expect(r.books[0].positions[0].units).toBe(70);
    expect(r.confirmed[0]).toMatchObject({ booksCorrected: 1, booksLeft: ["pim/balanced"] });
  });
  it("running again on units already corrected changes no units (a stale tab put the old log back)", () => {
    const state = st([tx({ provisional: est([{ profile: "balanced", units: 100, unitsAfter: 100 }]) })]);
    const one = confirmPrices({ state, books: [book("balanced", 100)], navs: navs(10.5), at: AT });
    const two = confirmPrices({ state, books: one.books, navs: navs(10.5), at: AT });
    expect(two.books[0].positions[0].units).toBe(one.books[0].positions[0].units);
    expect(two.confirmed[0].booksLeft).toEqual([]);
  });
  it("holds a price more than 10% away until one is typed", () => {
    const state = st([tx({ provisional: est([{ profile: "balanced", units: 100, unitsAfter: 100 }]) })]);
    const r = confirmPrices({ state, books: [book("balanced", 100)], navs: navs(8), at: AT });
    expect(r.confirmed).toEqual([]);
    expect(r.waiting[0].problem).toMatch(/more than 10%/);
    expect(r.books[0].positions[0].units).toBe(100);
    const h = confirmPrices({ state: r.state, books: r.books, navs: navs(8), at: AT, byHand: { symbol: "LDM201", day: "2026-12-17", nav: 8 } });
    expect(h.books[0].positions[0].units).toBeCloseTo(125);
    expect(h.state.groupStates[0].transactions[0].priceConfirmed?.source).toBe("hand");
  });
});

describe("a typed price put on the list later", () => {
  const now = new Date(AT);
  it("is offered, marked, and corrected when the whole position came from the trade", () => {
    const s = st([tx({ id: "s1", symbol: "JBND", direction: "sell" }), tx(), tx({ id: "b2" })]);
    expect(typedBuys(s, now)).toMatchObject([{ symbol: "LDM201", day: "2026-12-17" }]);
    const m = markBuy(s, "LDM201", "2026-12-17", now);
    expect(m.marked).toBe(2);
    expect(typedBuys(m.state, now)).toEqual([]);
    expect(waitingBuys(m.state)).toHaveLength(1);
    const r = confirmPrices({ state: m.state, books: [book("balanced", 100), book("growth", 60, 9)], navs: navs(10.5), at: AT });
    expect(r.books[0].positions[0].units).toBeCloseTo(95.2381, 4);
    expect(r.books[1].positions[0].units).toBe(60);
    expect(r.confirmed[0].booksLeft).toEqual(["pim/growth"]);
  });
  it("leaves units alone once the group was rebalanced after the trade", () => {
    const m = markBuy(st([tx()]), "LDM201", "2026-12-17", now).state;
    m.groupStates[0].lastRebalance!.date = "2026-12-18T01:00:00Z";
    const r = confirmPrices({ state: m, books: [book("balanced", 100)], navs: navs(10.5), at: AT });
    expect(r.books[0].positions[0].units).toBe(100);
    expect(r.state.groupStates[0].lastRebalance!.prices.LDM201).toBe(9);
  });
});

describe("stampBooks", () => {
  it("puts the units bought per book on the last buy of the run only", () => {
    const s = st([tx({ provisional: est() }), tx({ id: "b2", provisional: est() })]);
    const out = stampBooks(s, new Set(["b1", "b2"]), [book("balanced", 10), { groupId: "pim", profile: "core", positions: [] }], [book("balanced", 110), { groupId: "pim", profile: "core", positions: [] }]);
    const [a, b] = out.groupStates[0].transactions;
    expect(a.provisional!.books).toBeUndefined();
    expect(b.provisional!.books).toEqual([{ profile: "balanced", units: 100, unitsAfter: 110 }]);
    expect(stampBooks(st([tx()]), new Set(["b1"]), [], [])).toEqual(st([tx()]));
  });
});
