/**
 * Export helpers for pushing the watchlist into external research tools.
 *
 *  - SIA (SIACharts): a plain comma-separated symbol list to paste. SIA writes
 *    every Canadian listing with a ".TO" suffix and every class designator with
 *    a DOT — "CCL.B.TO", not our stored "CCL-B.TO" — so the canonical ticker is
 *    translated rather than passed through (see siaSymbol).
 *  - MarketEdge (ChartScout): a newline-separated US symbol list. MarketEdge is
 *    US-only, so Canadian listings are excluded entirely.
 *
 * Everything is derived from the canonical stored ticker — the SAME identity the
 * scorer uses — so an exported name always maps back to the same stock (no
 * cross-source ticker drift). The exchange suffix is the source of truth for the
 * listing venue AND its trading currency: TSX/TSXV/CBOE (".TO"/".V"/".NE"/".CN",
 * or a legacy "-T" that canonicalTicker folds into ".TO") ⇒ Canada/CAD; bare ⇒
 * US/USD. No Yahoo/FactSet lookup needed — an individual equity's currency is
 * fixed by where it lists.
 */

import type { Stock } from "./types";
import { canonicalTicker } from "./ticker";

/**
 * A name to export. `ticker` is the identity; `currency` is an OPTIONAL hint
 * used only when the ticker carries no exchange suffix — a Canadian listing is
 * normally self-identifying, but a bare CAD-currency name would otherwise read
 * as a US listing.
 */
export type ExportName = Pick<Stock, "ticker"> & { currency?: string };

/** Canadian exchange suffixes we may see on a stored ticker. */
const CA_SUFFIX = /\.(TO|V|NE|CN)$/;

/** True when the ticker is a Canadian listing (by exchange suffix). */
export function isCanadianListing(ticker: string): boolean {
  return CA_SUFFIX.test(canonicalTicker(ticker));
}

/**
 * SIA (SIACharts) symbol.
 *
 * Two differences from our stored form, both confirmed against SIA's own CSV
 * exports (sia-samples): a Canadian listing ALWAYS carries ".TO", and a class
 * designator is a DOT, not a dash — SIA writes CCL.B.TO / TECK.B.TO / GIB.A.TO
 * where we store CCL-B.TO / TECK-B.TO / GIB-A.TO. Symbols that don't match
 * come back unmatched from SIA, so this is not cosmetic.
 *
 * `currency` is a fallback for a Canadian name stored WITHOUT an exchange
 * suffix (the suffix is the primary signal and wins when present). Non-TSX
 * Canadian venues (".V" / ".NE" / ".CN") are folded to ".TO" as well — SIA
 * quotes Canadian listings off the one suffix.
 */
export function siaSymbol(ticker: string, currency?: string): string {
  const c = canonicalTicker(ticker);
  if (!c) return "";
  const canadian = CA_SUFFIX.test(c) || currency?.toUpperCase() === "CAD";
  // Class designator: "-B" → ".B". US class shares follow the same convention
  // (BRK-B → BRK.B), and a symbol already written with dots is unchanged.
  const root = c.replace(CA_SUFFIX, "").replace(/-/g, ".");
  return canadian ? `${root}.TO` : root;
}

/**
 * MarketEdge (ChartScout) is US-only — Canadian listings have no MarketEdge
 * coverage, so they're excluded. Returns the US symbol for a US listing, or
 * null for any Canadian-suffixed ticker.
 */
export function marketEdgeSymbol(ticker: string, currency?: string): string | null {
  if (isCanadianListing(ticker) || currency?.toUpperCase() === "CAD") return null;
  return canonicalTicker(ticker);
}

/** Newline-separated US symbol list for MarketEdge (one per line), Canadian
 *  listings excluded, de-duplicated, order preserved. */
export function buildMarketEdgeList(stocks: ExportName[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of stocks) {
    const sym = marketEdgeSymbol(s.ticker, s.currency);
    if (sym && !seen.has(sym)) {
      seen.add(sym);
      out.push(sym);
    }
  }
  return out.join("\n");
}

/** Comma-separated SIA symbol list for copy-paste (de-duplicated, order kept). */
export function buildSiaSymbolList(stocks: ExportName[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of stocks) {
    const sym = siaSymbol(s.ticker, s.currency);
    if (sym && !seen.has(sym)) {
      seen.add(sym);
      out.push(sym);
    }
  }
  return out.join(", ");
}
