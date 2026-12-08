/* ─── Switches queued inside a rebalance (pure) ───
 *
 * Positioning's Rebalance panel can carry one or more switches (sell one
 * name in full, buy another). On Execute the switches run FIRST through the
 * same executor the Buy / Sell panel uses, then the rebalance sizes every
 * name, the new one included.
 *
 * The buy side can be ANY ticker (a Watchlist name, or an ETF / fund / stock
 * typed in), as long as it was found and is the same kind as the sold name.
 *
 * This file is the pre-flight: every rule is checked BEFORE anything is
 * written, so a switch that cannot run cleanly never starts. No React, no
 * Redis, no network. Tested in tests/rebalance-switch.test.ts. */

export type SwitchDraft = {
  id: string;
  sellSymbol: string;
  sellPrice: string;
  buyTicker: string;
  buyPrice: string;
  buyName: string;
  /** Model group ids the switch does NOT apply to (left completely untouched). */
  excludedGroupIds: string[];
};

/** A stock, or a fund / ETF. A switch stays inside one kind: replacing a
 *  stock with a fund (or the reverse) changes the size of the Core / Managed
 *  Alpha / Alpha buckets, which only Stage changes may do. */
export type SwitchKind = "stock" | "fund";

/** What is known about a ticker typed on the buy side. */
export type BuyInfo = { found: boolean; kind?: SwitchKind };

export type SwitchCheckContext = {
  /** Names that can be sold (model holdings and held positions). */
  sellable: string[];
  /** What is known about a buy ticker: any ticker may be bought, a Watchlist
   *  name or not, once it has been found. undefined = still being looked up. */
  buyInfo: (ticker: string) => BuyInfo | undefined;
  /** Stock or fund for a sold name; undefined = not known (no kind rule). */
  sellKind: (symbol: string) => SwitchKind | undefined;
  /** Every model group with the symbols it holds today. */
  groups: { id: string; name: string; symbols: string[] }[];
};

export type SwitchCheck = {
  /** Rows that are filled in and passed every rule, in order. */
  ready: SwitchDraft[];
  /** Row id → what is wrong with it. Empty when everything is fine. */
  errors: Record<string, string>;
  /** True when there is at least one filled row and no error. */
  ok: boolean;
};

/** -T / .TO tolerant, case-insensitive symbol comparison. */
export function sameSymbol(a: string, b: string): boolean {
  const n = (x: string) => (x || "").trim().toUpperCase().replace(/-T$/, ".TO");
  return n(a) !== "" && n(a) === n(b);
}

const price = (s: string): number => {
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** A row the user has not started filling in. Ignored, never an error. */
export function isBlankSwitch(d: SwitchDraft): boolean {
  return !d.sellSymbol && !d.buyTicker;
}

export function checkSwitches(drafts: SwitchDraft[], ctx: SwitchCheckContext): SwitchCheck {
  const errors: Record<string, string> = {};
  const filled = drafts.filter((d) => !isBlankSwitch(d));

  for (const d of filled) {
    const fail = (msg: string) => { if (!errors[d.id]) errors[d.id] = msg; };

    if (!d.sellSymbol) { fail("Pick the name to sell."); continue; }
    if (!d.buyTicker) { fail("Pick the name to buy."); continue; }
    if (sameSymbol(d.sellSymbol, d.buyTicker)) { fail("Sell and buy are the same name."); continue; }
    if (!ctx.sellable.some((s) => sameSymbol(s, d.sellSymbol))) { fail(`${d.sellSymbol} is not held, so it cannot be sold.`); continue; }
    const info = ctx.buyInfo(d.buyTicker);
    if (!info) { fail(`Checking ${d.buyTicker}…`); continue; }
    if (!info.found) { fail(`${d.buyTicker} was not found. Check the ticker (Toronto listings end in .TO).`); continue; }
    const sellKind = ctx.sellKind(d.sellSymbol);
    if (sellKind && info.kind && sellKind !== info.kind) {
      fail(
        sellKind === "stock"
          ? `${d.buyTicker} is a fund or ETF and ${d.sellSymbol} is a stock. Swapping one for the other changes the bucket sizes: use Stage changes on Models.`
          : `${d.buyTicker} is a stock and ${d.sellSymbol} is a fund or ETF. Swapping one for the other changes the bucket sizes: use Stage changes on Models.`,
      );
      continue;
    }
    if (!price(d.sellPrice)) { fail("Enter the sell price."); continue; }
    if (!price(d.buyPrice)) { fail("Enter the buy price."); continue; }

    const excluded = new Set(d.excludedGroupIds);
    const included = ctx.groups.filter((g) => !excluded.has(g.id));
    if (included.length === 0) { fail("Tick at least one model."); continue; }

    // The sold name must be in at least one ticked model, or the switch has
    // nothing to replace and no position to fund the buy.
    const holders = included.filter((g) => g.symbols.some((s) => sameSymbol(s, d.sellSymbol)));
    if (holders.length === 0) { fail(`None of the ticked models holds ${d.sellSymbol}.`); continue; }

    // A model that already holds the bought name would be skipped by the
    // executor, leaving the sold name in place there. Refuse up front. A fund
    // only REPLACES the sold name (it is never added to a model that did not
    // hold it), so for a fund only the models holding the sold name matter.
    const touched = info.kind === "fund" ? holders : included;
    const already = touched.filter((g) => g.symbols.some((s) => sameSymbol(s, d.buyTicker)));
    if (already.length > 0) {
      fail(`${d.buyTicker} is already held in ${already.map((g) => g.name).join(", ")}. Untick ${already.length === 1 ? "that model" : "those models"} or pick another name.`);
      continue;
    }

    // Each name may appear in only one switch, on either side.
    for (const other of filled) {
      if (other === d) continue;
      if (sameSymbol(other.sellSymbol, d.sellSymbol)) { fail(`${d.sellSymbol} is sold in more than one switch.`); break; }
      if (sameSymbol(other.buyTicker, d.buyTicker)) { fail(`${d.buyTicker} is bought in more than one switch.`); break; }
      if (sameSymbol(other.buyTicker, d.sellSymbol) || sameSymbol(other.sellSymbol, d.buyTicker)) {
        fail("A name cannot be bought in one switch and sold in another.");
        break;
      }
    }
  }

  const ready = filled.filter((d) => !errors[d.id]);
  return { ready, errors, ok: filled.length > 0 && Object.keys(errors).length === 0 };
}

/** The execution prices the rebalance uses once the switches have run: the
 *  sold names are gone (no price needed) and each bought name is trued up to
 *  its target at the switch's own buy price. */
export function pricesAfterSwitches(
  entered: Record<string, string>,
  switches: SwitchDraft[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [sym, v] of Object.entries(entered)) {
    if (switches.some((s) => sameSymbol(s.sellSymbol, sym))) continue;
    out[sym] = v;
  }
  for (const s of switches) out[s.buyTicker.trim().toUpperCase()] = s.buyPrice;
  return out;
}

/** The ticker as it will be stored for a name typed on the buy side: upper
 *  case, and a Toronto listing typed "XIU-T" saved as "XIU.TO" (fund codes
 *  such as FID5982 are left alone). */
export function normalizeBuyTicker(raw: string): string {
  const t = (raw || "").trim().toUpperCase();
  if (/^[A-Z]{2,4}\d{2,5}(-T)?$/.test(t)) return t.replace(/-T$/, "");
  return t.replace(/-T$/, ".TO");
}

/** Models a switch can touch. A stock is also ADDED to ticked models that do
 *  not hold the sold name; a fund or ETF only replaces the sold name where it
 *  is held. */
export function switchReachesGroup(kind: SwitchKind | undefined, groupSymbols: string[], sellSymbol: string): boolean {
  if (kind !== "fund") return true;
  return groupSymbols.some((s) => sameSymbol(s, sellSymbol));
}
