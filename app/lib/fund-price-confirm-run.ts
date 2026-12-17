import { getRedis } from "./redis";
import { createLogger } from "./logger";
import { bareFundCode, fetchFundNav, type NavPoint } from "./fund-nav";
import { confirmPrices, markBuy, waitingBuys, type Confirmed, type ConfirmBook, type FundBuy } from "./fund-price-confirm";
import type { PimPortfolioState } from "./pim-types";

/**
 * Correct fund buys recorded at an estimated price (see fund-price-confirm.ts).
 * Run by /api/cron/fund-price and when Positioning opens with a buy waiting.
 *
 * Redis: pm:pim-positions (units + average cost of the bought fund only) and
 * pm:pim-portfolio-state (that buy's price and its last-rebalance price). Both
 * are saved first at `<key>.pre-fund-price-<ISO>`, re-read right before the
 * write, and left alone if anything else wrote them meanwhile. Positions are
 * written first: if the second write fails, the next run sees the units are
 * already right and only finishes the log.
 */
const log = createLogger("Fund-price");
const POSITIONS = "pm:pim-positions";
const STATE = "pm:pim-portfolio-state";
const LOCK = "pm:fund-price-confirm:lock";

export type FundPriceRun = { ok: boolean; confirmed: Confirmed[]; waiting: FundBuy[]; marked?: number; error?: string };

export async function confirmFundPrices(opts: { mark?: { symbol: string; day: string }; byHand?: { symbol: string; day: string; nav: number } } = {}): Promise<FundPriceRun> {
  const fail = (error: string): FundPriceRun => ({ ok: false, confirmed: [], waiting: [], error });
  const redis = await getRedis();
  const first = await redis.get(STATE);
  if (!first) return { ok: true, confirmed: [], waiting: [] };
  if (!opts.mark && waitingBuys(JSON.parse(first) as PimPortfolioState).length === 0) return { ok: true, confirmed: [], waiting: [] };

  if (!(await redis.set(LOCK, "1", { NX: true, EX: 60 }))) return fail("A price check is already running. Try again in a minute.");
  try {
    const stateRaw = await redis.get(STATE);
    const booksRaw = await redis.get(POSITIONS);
    if (!stateRaw || !booksRaw) return fail("The saved positions could not be read.");
    const now = new Date();
    let state = JSON.parse(stateRaw) as PimPortfolioState;
    const positions = JSON.parse(booksRaw) as { portfolios: ConfirmBook[] };
    if (!Array.isArray(state.groupStates) || !Array.isArray(positions.portfolios)) return fail("The saved positions could not be read.");
    let marked = 0;
    if (opts.mark) {
      ({ state, marked } = markBuy(state, opts.mark.symbol, opts.mark.day, now));
      if (marked === 0) return fail("That trade was not found, or is already being checked.");
    }
    const navs = new Map<string, NavPoint[]>();
    for (const code of new Set(waitingBuys(state).map((b) => bareFundCode(b.symbol)))) {
      navs.set(code, await fetchFundNav(code, { records: 30, adjusted: false }));
    }
    const out = confirmPrices({ state, books: positions.portfolios, navs, at: now.toISOString(), byHand: opts.byHand });
    if (opts.byHand && out.confirmed.length === 0) return fail("That trade is no longer waiting for a price.");
    if (!out.changed && marked === 0) return { ok: true, confirmed: [], waiting: out.waiting };

    if ((await redis.get(STATE)) !== stateRaw || (await redis.get(POSITIONS)) !== booksRaw) return fail("The positions changed during the check. Nothing was changed; it will run again.");
    const stamp = now.toISOString();
    if (out.confirmed.length > 0) {
      await redis.set(`${POSITIONS}.pre-fund-price-${stamp}`, booksRaw);
      await redis.set(`${STATE}.pre-fund-price-${stamp}`, stateRaw);
      await redis.set(POSITIONS, JSON.stringify({ ...positions, portfolios: out.books }));
    }
    await redis.set(STATE, JSON.stringify(out.state));
    for (const c of out.confirmed) log.info(`${c.symbol} ${c.day}: ${c.estimate} -> ${c.nav} (${c.navDate}), ${c.booksCorrected} book(s) corrected, left: ${c.booksLeft.join(", ") || "none"}`);
    return { ok: true, confirmed: out.confirmed, waiting: out.waiting, ...(marked ? { marked } : {}) };
  } catch (e) {
    log.error("failed:", e);
    return fail(e instanceof Error ? e.message : String(e));
  } finally {
    await redis.expire(LOCK, 1).catch(() => {});
  }
}
