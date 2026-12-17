/* ─── Fund prices to confirm (pure) ───
 *
 * A mutual fund's price for a day is published that evening or the next
 * morning, so a switch into a fund is recorded at the LATEST price and its buy
 * carries `provisional`. Once the fund's price for the trade day is on the
 * feed, the buy is corrected: the proceeds were fixed by the sale, so the money
 * spent stays the same and only the units, the average cost and the price on
 * the trade log move.
 *
 * A book is corrected ONLY when it still holds exactly what the trade left
 * there. One that was traded, rebalanced or edited since keeps its units; the
 * logged price is corrected and the book is named.
 *
 * Model weights are never touched. No Redis, no network, no React.
 * Server half: fund-price-confirm-run.ts. Tested in tests/fund-price-confirm.test.ts. */

import type { PimPortfolioState, PimTransaction } from "./pim-types";
import { bareFundCode, isFundCode, type NavPoint } from "./fund-nav";

export type ConfirmBook = { groupId: string; profile: string; positions: { symbol: string; units: number; costBasis: number }[]; cashBalance?: number; lastUpdated?: string };

/** A published price further than this from the estimate is shown, not applied. */
export const MAX_GAP = 0.1;
/** Days after the trade day in which the next published price still counts as its price (holidays). */
const MAX_WAIT_DAYS = 6;
const DAY_MS = 86_400_000;

export const etDay = (iso: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

export const sameFund = (a: string, b: string) => isFundCode(a) && isFundCode(b) && bareFundCode(a) === bareFundCode(b);

/** The fund's price for a trade on `day`: the first one dated that day or, when
 *  the fund was not priced that day, the next. Never an earlier one. */
export function navForTradeDay(points: NavPoint[], day: string): NavPoint | null {
  const hit = points.filter((p) => p.date >= day).sort((a, b) => a.date.localeCompare(b.date))[0];
  return hit && Date.parse(hit.date) - Date.parse(day) <= MAX_WAIT_DAYS * DAY_MS ? hit : null;
}

export type FundBuy = { symbol: string; day: string; estimate: number; groupIds: string[]; problem?: string };

const collect = (state: PimPortfolioState, keep: (t: PimTransaction) => { day: string; price: number; problem?: string } | null): FundBuy[] => {
  const out = new Map<string, FundBuy>();
  for (const gs of state.groupStates) for (const t of gs.transactions) {
    const k = t.direction === "buy" && isFundCode(t.symbol) ? keep(t) : null;
    if (!k) continue;
    const id = `${bareFundCode(t.symbol)}|${k.day}`;
    const cur = out.get(id) ?? { symbol: t.symbol, day: k.day, estimate: k.price, groupIds: [] };
    if (!cur.groupIds.includes(gs.groupId)) cur.groupIds.push(gs.groupId);
    if (k.problem) cur.problem = k.problem;
    out.set(id, cur);
  }
  return [...out.values()].sort((a, b) => b.day.localeCompare(a.day));
};

/** Fund buys still waiting for their price. */
export const waitingBuys = (state: PimPortfolioState): FundBuy[] =>
  collect(state, (t) => (t.provisional ? { day: t.provisional.day, price: t.provisional.price, problem: t.provisional.problem } : null));

/** Recent Buy / Sell fund buys recorded at a typed price, which can be put on the waiting list by hand. */
export const typedBuys = (state: PimPortfolioState, now: Date): FundBuy[] =>
  collect(state, (t) =>
    !t.provisional && !t.priceConfirmed && (t.type === "switch" || t.type === "buy") && t.status !== "pending" && t.price > 0
      && now.getTime() - Date.parse(t.date) < 7 * DAY_MS
      ? { day: etDay(t.date), price: t.price } : null);

/** Put a typed-price buy on the waiting list. */
export function markBuy(state: PimPortfolioState, symbol: string, day: string, now: Date): { state: PimPortfolioState; marked: number } {
  let marked = 0;
  const ok = typedBuys(state, now).some((b) => sameFund(b.symbol, symbol) && b.day === day);
  if (!ok) return { state, marked };
  const groupStates = state.groupStates.map((gs) => ({
    ...gs,
    transactions: gs.transactions.map((t) => {
      if (t.direction !== "buy" || !sameFund(t.symbol, symbol) || etDay(t.date) !== day || t.provisional || t.priceConfirmed
        || (t.type !== "switch" && t.type !== "buy") || t.status === "pending" || !(t.price > 0)) return t;
      marked++;
      return { ...t, provisional: { price: t.price, day } };
    }),
  }));
  return { state: { ...state, groupStates }, marked };
}

/**
 * Stamp what a run bought in each book on the LAST buy of that fund per model:
 * the units that arrived and the units the book was left with.
 */
export function stampBooks(state: PimPortfolioState, newIds: Set<string>, before: ConfirmBook[], after: ConfirmBook[]): PimPortfolioState {
  const unitsOf = (books: ConfirmBook[], g: string, p: string, s: string) =>
    books.find((b) => b.groupId === g && b.profile === p)?.positions.find((x) => sameFund(x.symbol, s))?.units ?? 0;
  let changed = false;
  const groupStates = state.groupStates.map((gs) => {
    const last = new Map<string, string>();
    for (const t of gs.transactions) if (newIds.has(t.id) && t.provisional) last.set(bareFundCode(t.symbol), t.id);
    if (last.size === 0) return gs;
    changed = true;
    return {
      ...gs,
      transactions: gs.transactions.map((t) => {
        if (!t.provisional || last.get(bareFundCode(t.symbol)) !== t.id) return t;
        const books = after.filter((b) => b.groupId === gs.groupId)
          .map((b) => ({ profile: b.profile, units: unitsOf(after, b.groupId, b.profile, t.symbol) - unitsOf(before, b.groupId, b.profile, t.symbol), unitsAfter: unitsOf(after, b.groupId, b.profile, t.symbol) }))
          .filter((b) => b.units > 0);
        return { ...t, provisional: { ...t.provisional, books } };
      }),
    };
  });
  return changed ? { ...state, groupStates } : state;
}

export type Confirmed = { symbol: string; day: string; estimate: number; nav: number; navDate: string; booksCorrected: number; booksLeft: string[] };
export type ConfirmResult = { state: PimPortfolioState; books: ConfirmBook[]; confirmed: Confirmed[]; waiting: FundBuy[]; changed: boolean };

const near = (a: number, b: number, rel: number) => Math.abs(a - b) <= Math.max(Math.abs(b) * rel, 0.001);

/**
 * @param navs  published prices by bare fund code
 * @param byHand  a price typed by the PM for one waiting buy; applied whatever the gap
 */
export function confirmPrices(args: {
  state: PimPortfolioState; books: ConfirmBook[]; navs: Map<string, NavPoint[]>; at: string;
  byHand?: { symbol: string; day: string; nav: number };
}): ConfirmResult {
  const { navs, at, byHand } = args;
  let { state, books } = args;
  const confirmed: Confirmed[] = [];
  let changed = false;

  for (const buy of waitingBuys(state)) {
    const hand = byHand && sameFund(byHand.symbol, buy.symbol) && byHand.day === buy.day && byHand.nav > 0 ? byHand.nav : 0;
    const found = hand ? { date: buy.day, nav: hand } : navForTradeDay(navs.get(bareFundCode(buy.symbol)) ?? [], buy.day);
    if (!found) continue;
    const { nav } = found;
    const mine = (t: PimTransaction) => !!t.provisional && t.direction === "buy" && sameFund(t.symbol, buy.symbol) && t.provisional.day === buy.day;

    if (!hand && Math.abs(nav / buy.estimate - 1) > MAX_GAP) {
      const problem = `The published price for ${found.date} is ${nav}, more than ${MAX_GAP * 100}% away from ${buy.estimate}. Check it and enter the right price.`;
      if (buy.problem !== problem) {
        changed = true;
        state = { ...state, groupStates: state.groupStates.map((gs) => ({ ...gs, transactions: gs.transactions.map((t) => (mine(t) ? { ...t, provisional: { ...t.provisional!, problem } } : t)) })) };
      }
      continue;
    }

    let booksCorrected = 0;
    const booksLeft: string[] = [];
    const groupStates = state.groupStates.map((gs) => {
      const buys = gs.transactions.filter(mine);
      if (buys.length === 0) return gs;
      const last = buys[buys.length - 1];
      const est = last.provisional!.price;
      const tracked = [...buys].reverse().find((t) => t.provisional!.books)?.provisional!.books;
      const lastAt = Math.max(...buys.map((t) => Date.parse(t.date)));
      const tradedSince = gs.transactions.some((t) => !mine(t) && sameFund(t.symbol, last.symbol) && Date.parse(t.date) > lastAt)
        || (!!gs.lastRebalance?.date && Date.parse(gs.lastRebalance.date) > lastAt);

      books = books.map((b) => {
        if (b.groupId !== gs.groupId) return b;
        const pos = b.positions.find((x) => sameFund(x.symbol, last.symbol) && x.units > 0);
        const t = tracked?.find((x) => x.profile === b.profile);
        if (tracked && !t) return b;
        if (!pos) { if (t) booksLeft.push(`${gs.groupId}/${b.profile}`); return b; }
        // Units bought here. Not tracked (a typed price put on the list later):
        // the average cost equal to the trade price shows that the whole
        // position came from this trade.
        let bought = 0;
        if (t) {
          if (near(pos.units, t.unitsAfter, 1e-6)) bought = t.units;
          else if (near(pos.units, t.unitsAfter + t.units * (est / nav - 1), 1e-6)) { booksCorrected++; return b; }
        } else if (!tradedSince && Math.abs(pos.costBasis / est - 1) < 1e-4) bought = pos.units;
        if (!(bought > 0)) { booksLeft.push(`${gs.groupId}/${b.profile}`); return b; }
        const units = pos.units + bought * (est / nav - 1);
        booksCorrected++;
        return {
          ...b, lastUpdated: at,
          positions: b.positions.map((x) => (x === pos ? { ...x, units: parseFloat(units.toFixed(4)), costBasis: parseFloat(((pos.units * pos.costBasis) / units).toFixed(4)) } : x)),
        };
      });

      // The last-rebalance price moves in step, so the drift it carries is unchanged.
      const prices = gs.lastRebalance?.prices;
      const key = prices && Object.keys(prices).find((k) => sameFund(k, last.symbol));
      const lastRebalance = gs.lastRebalance && prices && key && !tradedSince
        ? { ...gs.lastRebalance, prices: { ...prices, [key]: prices[key] * (nav / est) } } : gs.lastRebalance;

      return {
        ...gs, lastRebalance,
        transactions: gs.transactions.map((t) => {
          if (!mine(t)) return t;
          const { provisional, ...rest } = t;
          return { ...rest, price: nav, priceConfirmed: { estimate: provisional!.price, navDate: found.date, at, source: hand ? "hand" as const : "feed" as const } };
        }),
      };
    });
    state = { ...state, groupStates };
    changed = true;
    confirmed.push({ symbol: buy.symbol, day: buy.day, estimate: buy.estimate, nav, navDate: found.date, booksCorrected, booksLeft });
  }
  return { state: changed ? { ...state, lastUpdated: at } : state, books, confirmed, waiting: waitingBuys(state), changed };
}
