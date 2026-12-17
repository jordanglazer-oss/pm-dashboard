/* ─── Buy / Sell ticket rules (pure) ───
 *
 * One ticket on Positioning's Buy / Sell panel = any number of names sold and
 * at most one name bought with the proceeds ("sold GRNJ and GRNY, bought XLK";
 * "sold JBND, bought LDM201"), in the ticked models only.
 *
 * On Execute the ticket runs as one LEG per sold name through the same
 * executor as before. The first leg puts the bought name in the model in place
 * of the sold one; a later leg finds it already there and ADDS its weight
 * (moveWeightToBuy). Everything is checked here BEFORE anything is written.
 *
 * No React, no Redis, no network. Tested in tests/trade-ticket.test.ts. */

import type { EquityBucket, PimAssetClass, PimHolding, PimModelData } from "./pim-types";
import { sameSymbol, type BuyInfo, type SwitchKind } from "./rebalance-switch";

export type TicketSell = { symbol: string; price: string; percent: string };

export type TradeTicket = {
  id: string;
  sells: TicketSell[];
  /** Ticker bought with the proceeds; "" = a sale only. */
  buyTicker: string;
  buyPrice: string;
  /** Sleeve picked by hand for a buy with NO sale behind it; undefined = the
   *  automatic choice. With a sale, the sold name's sleeve is always used. */
  buyAssetClass?: PimAssetClass;
  /** Trading currency picked by hand; undefined = the one worked out. */
  buyCurrency?: "CAD" | "USD";
  /** Models picked by hand; undefined = the automatic choice. */
  excludedGroupIds?: string[];
};

const FUND_CODE = /^[A-Z]{2,4}\d{2,5}(-T)?$/i;
export const isFundCode = (s: string): boolean => FUND_CODE.test((s || "").trim());

const bare = (s: string) => (s || "").trim().toUpperCase().replace(/-T$/, "");
/** Same name, also matching a fund code with and without "-T". */
export const sameName = (a: string, b: string): boolean =>
  sameSymbol(a, b) || (isFundCode(a) && isFundCode(b) && bare(a) === bare(b));

/** Currency a symbol trades in. Listing suffixes decide; a mutual fund code has
 *  none, so the currency recorded on its model holding is used, else CAD. (A
 *  fund code used to fall through to USD, which priced it 1.4 times too high.) */
export function symbolCurrency(symbol: string, models?: Pick<PimModelData, "groups"> | null): "CAD" | "USD" {
  const t = (symbol || "").trim().toUpperCase();
  if (t.endsWith(".U")) return "USD";
  if (isFundCode(t)) {
    for (const g of models?.groups ?? []) {
      const h = g.holdings.find((x) => sameName(x.symbol, t));
      if (h) return h.currency === "USD" ? "USD" : "CAD";
    }
    return "CAD";
  }
  if (t.endsWith(".TO") || t.endsWith("-T") || t.endsWith(".NE")) return "CAD";
  return "USD";
}

/** Currency a bought name trades in when nobody has picked one. */
export function defaultBuyCurrency(
  ticker: string,
  models: Pick<PimModelData, "groups">,
  info?: { name?: string; currency?: "CAD" | "USD" },
): "CAD" | "USD" {
  // The fund price feed answers "CAD" for every fund, so for a fund code the
  // model holding, then the fund's name, decide instead.
  if (isFundCode(ticker)) {
    const held = models.groups.some((g) => g.holdings.some((h) => sameName(h.symbol, ticker)));
    if (held) return symbolCurrency(ticker, models);
    return /\bUSD\b|U\$|US\$/i.test(info?.name ?? "") ? "USD" : "CAD";
  }
  return info?.currency ?? symbolCurrency(ticker, models);
}

const num = (s: string): number => {
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};

export const filledSells = (t: TradeTicket): TicketSell[] => t.sells.filter((s) => !!s.symbol);
export const isBlankTicket = (t: TradeTicket): boolean => filledSells(t).length === 0 && !t.buyTicker.trim();
export const sellPct = (s: TicketSell): number => (s.percent.trim() === "" ? 100 : num(s.percent));

/**
 * Move `fraction` of a sold holding's weight to the bought name, inside one
 * model. Nothing else in the model changes and no weight is created or lost.
 *  - bought name not held: a full sale replaces the holding in place; a
 *    partial sale trims it and adds the bought name.
 *  - bought name held already: the weight is added to it.
 */
export function moveWeightToBuy(
  holdings: PimHolding[],
  sold: PimHolding,
  buy: Omit<PimHolding, "weightInClass">,
  fraction = 1,
): PimHolding[] {
  const full = fraction >= 1;
  const freed = full ? sold.weightInClass : sold.weightInClass * fraction;
  const existing = holdings.find((h) => h !== sold && sameName(h.symbol, buy.symbol));
  const out: PimHolding[] = [];
  for (const h of holdings) {
    if (h === sold) {
      if (!full) out.push({ ...h, weightInClass: h.weightInClass - freed });
      if (!existing) out.push({ ...buy, weightInClass: freed });
    } else if (h === existing) {
      out.push({ ...h, weightInClass: h.weightInClass + freed });
    } else {
      out.push(h);
    }
  }
  return out;
}

/** Last-rebalance price for a bought name, so the drift carried by what it
 *  replaced is carried on. With weight already in the bought name the two
 *  drifts are weighted together. */
export function carriedRebalancePrice(args: {
  buyPrice: number;
  sellPrice: number;
  soldRebalancePrice?: number;
  soldWeight: number;
  buyRebalancePrice?: number;
  buyWeight: number;
}): number {
  const { buyPrice, sellPrice, soldRebalancePrice, soldWeight, buyRebalancePrice, buyWeight } = args;
  const soldDrift = soldRebalancePrice && soldRebalancePrice > 0 && sellPrice > 0 ? sellPrice / soldRebalancePrice : 1;
  const heldDrift = buyRebalancePrice && buyRebalancePrice > 0 ? buyPrice / buyRebalancePrice : 1;
  const w = soldWeight + buyWeight;
  const drift = buyWeight > 0 && w > 0 ? (soldWeight * soldDrift + buyWeight * heldDrift) / w : soldDrift;
  return drift > 0 ? buyPrice / drift : buyPrice;
}

export type TicketContext = {
  groups: { id: string; name: string; holdings: PimHolding[]; /** Symbols with units in this model's books. */ held: string[] }[];
  bucketOf: (h: PimHolding) => EquityBucket;
  buyInfo: (ticker: string) => (BuyInfo & { name?: string }) | undefined;
  sellKind: (symbol: string) => SwitchKind | undefined;
  /** Models this ticket does not apply to (the effective choice). */
  excludedGroupIds: string[];
};

/** What the ticket does to one model. Weights are shares of the asset class. */
export type ModelEffect = {
  groupId: string;
  name: string;
  included: boolean;
  /** False when nothing on the ticket reaches this model. */
  applies: boolean;
  sells: { symbol: string; before: number; after: number }[];
  buyBefore: number;
  /** null = set by the equal-weight rule (a stock), or a buy with no sale. */
  buyAfter: number | null;
};

export type TicketCheck = {
  errors: string[]; warnings: string[]; effects: ModelEffect[]; ok: boolean;
  /** Managed Alpha sold into a fund the models already hold as Core: the weight
   *  moves to Core, and the bucket targets move with it. */
  intoCore: boolean;
};

const CLASS_LABEL: Record<PimAssetClass, string> = { equity: "equity", fixedIncome: "fixed income", alternative: "alternatives" };
const BUCKET_LABEL: Record<EquityBucket, string> = { core: "Core", thematic: "Managed Alpha", alpha: "individual stocks" };

/** True when `buy` is in the models and every model that holds it has it as Core. */
function isCoreEverywhere(groups: TicketContext["groups"], buy: string, bucketOf: TicketContext["bucketOf"]): boolean {
  const held = groups.flatMap((g) => g.holdings.filter((h) => h.assetClass === "equity" && sameName(h.symbol, buy)));
  return held.length > 0 && held.every((h) => bucketOf(h) === "core");
}

/** Bucket targets after `moved` (a share of equity) went from Managed Alpha to Core. */
export function shiftTargetsToCore<T extends { core: number; thematic: number }>(t: T, moved: number): T {
  const m = Math.min(Math.max(moved, 0), t.thematic);
  const r6 = (n: number) => parseFloat(n.toFixed(6));
  return { ...t, core: r6(t.core + m), thematic: r6(t.thematic - m) };
}

type Pos = { symbol: string; units: number; costBasis: number };
const scaleUnits = (p: Pos, k: number, priceCad: number): Pos => {
  const units = p.units * k;
  return {
    ...p, units: parseFloat(units.toFixed(4)),
    // Units added are bought at today's price; units removed leave the average cost alone.
    costBasis: units > p.units && units > 0 ? parseFloat(((p.units * p.costBasis + (units - p.units) * priceCad) / units).toFixed(4)) : p.costBasis,
  };
};

/** A book that holds no Core names (Alpha, Managed Alpha) after such a sale:
 *  the proceeds are spread over what it still holds, so its drift is kept. */
export function spreadProceeds<P extends Pos>(rest: P[], proceedsCad: number, priceCad: (s: string) => number): P[] {
  const value = rest.reduce((a, p) => a + p.units * priceCad(p.symbol), 0);
  if (!(value > 0)) return rest;
  return rest.map((p) => ({ ...p, ...scaleUnits(p, 1 + proceedsCad / value, priceCad(p.symbol)) }));
}

/** The Core book after such a sale: the bought name takes in `intake` (the
 *  weight that arrived ÷ the Core weight before) and the whole book is scaled
 *  back to the same value, so the other names keep their drift. */
export function coreBookIntake<P extends Pos>(positions: P[], buy: string, intake: number, priceCad: (s: string) => number): P[] {
  const total = positions.reduce((a, p) => a + p.units * priceCad(p.symbol), 0);
  const px = priceCad(buy);
  if (!(total > 0) || !(px > 0) || !(intake > 0) || !positions.some((p) => sameName(p.symbol, buy) && p.units > 0)) return positions;
  return positions.map((p) => {
    const value = p.units * priceCad(p.symbol);
    if (!(value > 0)) return p;
    const next = (value + (sameName(p.symbol, buy) ? total * intake : 0)) / (1 + intake);
    return { ...p, ...scaleUnits(p, next / value, priceCad(p.symbol)) };
  });
}

export function checkTicket(t: TradeTicket, ctx: TicketContext): TicketCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  let intoCore = false;
  const sells = filledSells(t);
  const buy = t.buyTicker.trim().toUpperCase();
  const excluded = new Set(ctx.excludedGroupIds);
  const info = buy ? ctx.buyInfo(buy) : undefined;
  // A fund code the feeds do not know is still a fund.
  const buyIsFund = !!buy && (info?.found ? info.kind === "fund" : isFundCode(buy));
  const find = (g: TicketContext["groups"][number], s: string) => g.holdings.find((h) => sameName(h.symbol, s));

  const effects: ModelEffect[] = ctx.groups.map((g) => {
    const included = !excluded.has(g.id);
    const hit = sells
      .map((s) => ({ s, h: find(g, s.symbol) }))
      .filter((x): x is { s: TicketSell; h: PimHolding } => !!x.h);
    const inBook = sells.some((s) => g.held.some((x) => sameName(x, s.symbol)));
    const applies = sells.length === 0 ? !!buy : hit.length > 0 || inBook || (!!buy && !buyIsFund);
    const share = (s: TicketSell) => Math.min(100, Math.max(0, sellPct(s))) / 100;
    const buyBefore = buy ? (find(g, buy)?.weightInClass ?? 0) : 0;
    const freed = hit.reduce((a, x) => a + x.h.weightInClass * share(x.s), 0);
    return {
      groupId: g.id, name: g.name, included, applies,
      sells: hit.map((x) => ({ symbol: x.h.symbol, before: x.h.weightInClass, after: x.h.weightInClass * (1 - share(x.s)) })),
      buyBefore,
      buyAfter: buyIsFund && sells.length > 0 ? buyBefore + freed : null,
    };
  });
  const done = (): TicketCheck => ({ errors, warnings, effects, intoCore, ok: errors.length === 0 && !isBlankTicket(t) });
  if (isBlankTicket(t)) return done();

  // ── the sold names
  sells.forEach((s, i) => {
    if (!(num(s.price) > 0)) errors.push(`Enter the sell price for ${s.symbol}.`);
    const p = sellPct(s);
    if (!(p > 0 && p <= 100)) errors.push(`The % of ${s.symbol} sold must be between 1 and 100.`);
    if (sells.some((o, j) => j < i && sameName(o.symbol, s.symbol))) errors.push(`${s.symbol} is listed twice.`);
    if (buy && sameName(s.symbol, buy)) errors.push(`${s.symbol} is on both sides.`);
  });

  // ── the bought name
  if (buy) {
    if (!info) errors.push(`Checking ${buy}…`);
    else if (!info.found) {
      if (isFundCode(buy)) warnings.push(`No price feed was found for ${buy}. The trade can be recorded, but performance cannot update for it until a price is available. Check the code.`);
      else errors.push(`${buy} was not found. Check the ticker (Toronto listings end in .TO).`);
    }
    if (!(num(t.buyPrice) > 0)) errors.push(`Enter the buy price for ${buy}.`);
  }

  const included = ctx.groups.filter((g) => !excluded.has(g.id));
  if (included.length === 0) { errors.push("Tick at least one model."); return done(); }
  if (sells.length === 0) {
    if (buyIsFund && info && !included.some((g) => (find(g, buy)?.weightInClass ?? 0) > 0)) {
      warnings.push(`With no name sold, ${buy} has no model weight to size it from, so no position will be recorded. Add what it was bought with, or use Stage changes on Models.`);
    }
    return done();
  }

  // ── the models
  const reached = effects.filter((e) => e.included);
  for (const s of sells) {
    const inModel = included.some((g) => find(g, s.symbol));
    const inBook = included.some((g) => g.held.some((x) => sameName(x, s.symbol)));
    if (!inModel && !inBook) errors.push(`None of the ticked models holds ${s.symbol}.`);
    else if (!inModel && buyIsFund) errors.push(`${s.symbol} is in the book but not in any ticked model, so it has no weight to pass to ${buy}. Sell it on its own, then rebalance.`);
  }

  const soldHoldings = included.flatMap((g) => sells.map((s) => find(g, s.symbol)).filter((h): h is PimHolding => !!h));
  const classes = [...new Set(soldHoldings.map((h) => h.assetClass))];

  if (!buy) {
    // A full sale of a sleeve's only fixed income / alternative names leaves
    // the weight nowhere to go.
    const stuck = reached.filter((e) => {
      const g = included.find((x) => x.id === e.groupId)!;
      return classes.some((c) => c !== "equity"
        && g.holdings.some((h) => h.assetClass === c && sells.some((s) => sameName(s.symbol, h.symbol) && sellPct(s) >= 100))
        && !g.holdings.some((h) => h.assetClass === c && h.weightInClass > 0 && !sells.some((s) => sameName(s.symbol, h.symbol))));
    });
    if (stuck.length) errors.push(`Nothing else in that sleeve can take the weight in ${stuck.map((e) => e.name).join(", ")}. Add the name bought with the proceeds.`);
    return done();
  }

  if (classes.length > 1) {
    errors.push(`The names sold sit in different sleeves (${classes.map((c) => CLASS_LABEL[c]).join(" and ")}). Use a separate trade for each.`);
    return done();
  }

  const clash = included.filter((g) => {
    const b = find(g, buy);
    return b && classes[0] && b.assetClass !== classes[0] && sells.some((s) => find(g, s.symbol));
  });
  if (clash.length) errors.push(`${buy} is already in ${clash.map((g) => g.name).join(", ")} in another sleeve.`);

  if (classes[0] === "equity") {
    const kinds = new Set(sells.map((s) => ctx.sellKind(s.symbol)).filter(Boolean));
    if (buyIsFund) {
      const buckets = [...new Set(soldHoldings.map((h) => ctx.bucketOf(h)))];
      if (buckets.length > 1) {
        errors.push(`The names sold sit in different buckets (${buckets.map((b) => BUCKET_LABEL[b]).join(" and ")}), and ${buy} can only be in one. Use Stage changes on Models.`);
      } else if (buckets[0] === "thematic" && isCoreEverywhere(ctx.groups, buy, ctx.bucketOf)) {
        intoCore = true;
        const ref = effects.find((e) => e.groupId === "pim" && e.included && e.sells.length) ?? effects.find((e) => e.included && e.sells.length);
        const moved = ref ? (ref.buyAfter ?? 0) - ref.buyBefore : 0;
        warnings.push(`${buy} is a Core holding, so this moves ${(moved * 100).toFixed(2)}% of equity from Managed Alpha to Core${ref ? ` in ${ref.name}` : ""}. The bucket targets move with it.`);
      } else {
        const other = included.filter((g) => {
          const b = find(g, buy);
          return b && sells.some((s) => find(g, s.symbol)) && buckets[0] && buckets[0] !== "alpha" && ctx.bucketOf(b) !== buckets[0];
        });
        if (other.length) errors.push(`${buy} is already held as ${BUCKET_LABEL[ctx.bucketOf(find(other[0], buy)!)]} in ${other.map((g) => g.name).join(", ")}, but the names sold are ${BUCKET_LABEL[buckets[0]]}. Use Stage changes on Models.`);
      }
      if (kinds.has("stock")) warnings.push(`This replaces an individual stock with a fund, which changes the size of the Core, Managed Alpha and stock buckets.`);
    } else if (kinds.has("fund")) {
      warnings.push(`This replaces a fund with an individual stock, which changes the size of the Core, Managed Alpha and stock buckets.`);
    }
  }
  return done();
}

/** Problems between tickets in one queue: a name already sold in full by an
 *  earlier ticket in the same model cannot be sold again. Ticket id → text. */
export function checkQueue(tickets: { ticket: TradeTicket; excludedGroupIds: string[] }[], groupIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  tickets.forEach((b, j) => {
    for (const a of tickets.slice(0, j)) {
      const shared = groupIds.some((g) => !a.excludedGroupIds.includes(g) && !b.excludedGroupIds.includes(g));
      if (!shared) continue;
      const twice = filledSells(b.ticket).find((s) => filledSells(a.ticket).some((x) => sameName(x.symbol, s.symbol) && sellPct(x) >= 100));
      if (twice) out[b.ticket.id] = `${twice.symbol} is already sold in full by an earlier trade in this list.`;
    }
  });
  return out;
}

/** After a run: does the saved copy match what the trade was meant to do?
 *  Returns one line per model that does not. */
export function verifySaved(
  saved: Pick<PimModelData, "groups"> | null | undefined,
  expected: Pick<PimModelData, "groups">,
  symbols: string[],
): string[] {
  const problems: string[] = [];
  for (const g of expected.groups) {
    const s = saved?.groups?.find((x) => x.id === g.id);
    if (!s) { problems.push(`${g.name}: not in the saved models`); continue; }
    for (const sym of symbols) {
      const want = g.holdings.some((h) => sameName(h.symbol, sym));
      const have = s.holdings.some((h) => sameName(h.symbol, sym));
      if (want !== have) problems.push(`${g.name}: ${sym} ${want ? "is missing" : "is still there"}`);
    }
  }
  return problems;
}
