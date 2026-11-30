/**
 * Plan for storing every Canadian ticker as ".TO" instead of the legacy "-T"
 * (Nov 30 2026). Pure: no I/O. Used by the READ-ONLY audit
 * GET /api/admin/ticker-suffix-audit; nothing here renames anything.
 *
 * The FactSet link does not depend on the suffix: `resolveFactsetId` turns
 * both "CNR-T" and "CNR.TO" into "CNR-CA". `planRename` proves that per
 * ticker and HOLDS (leaves as stored) any ticker where the identifier would
 * change, plus the ones whose "-T" is not a Toronto listing at all.
 */

import { canonicalTicker } from "./ticker";
import { FACTSET_OVERRIDES, isFundservCode, resolveFactsetId } from "./factset-symbols";

/** A whole string that is a legacy "-T" ticker: CNR-T, BBD.B-T, QQC.F-T, FID5982-T. */
export const LEGACY_T_RE = /^[A-Z][A-Z0-9]{0,7}(?:\.[A-Z]{1,2})?-T$/;
/** A whole string that is already a ".TO" ticker. */
export const DOT_TO_RE = /^[A-Z][A-Z0-9]{0,7}(?:[-.][A-Z]{1,2})?\.TO$/;

/** "-T" symbols that are not Toronto listings: FINN trades on the NEO exchange (FINN.NE). */
const NOT_TORONTO: Record<string, string> = { "FINN-T": "trades on the NEO exchange (FINN.NE), not Toronto" };

const idOf = (t: string) => {
  const r = resolveFactsetId(t);
  return r.source === "factset" ? r.id : `existing source (${r.reason})`;
};

export type RenamePlan = { from: string; to: string; factsetBefore: string; factsetAfter: string; factsetSame: boolean; hold?: string };

export function planRename(ticker: string): RenamePlan {
  const from = ticker.trim().toUpperCase();
  const to = canonicalTicker(from);
  const factsetBefore = idOf(from);
  const factsetAfter = idOf(to);
  const factsetSame = factsetBefore === factsetAfter;
  const base = from.replace(/-T$/, "");
  const hold = NOT_TORONTO[from]
    ? NOT_TORONTO[from]
    : isFundservCode(base)
      ? "a mutual fund code, not a Toronto listing"
      : FACTSET_OVERRIDES[from]
        ? "listed by its stored form in the FactSet exceptions"
        : !factsetSame
          ? "its FactSet identifier would change"
          : undefined;
  return { from, to, factsetBefore, factsetAfter, factsetSame, ...(hold ? { hold } : {}) };
}

export type SuffixHits = { asKey: Record<string, number>; asValue: Record<string, number>; dotTo: number };

/** Walk a parsed JSON value and count legacy "-T" tickers used as object keys and as whole string values. */
export function findLegacyTickers(value: unknown, hits: SuffixHits = { asKey: {}, asValue: {}, dotTo: 0 }): SuffixHits {
  if (typeof value === "string") {
    if (LEGACY_T_RE.test(value)) hits.asValue[value] = (hits.asValue[value] ?? 0) + 1;
    else if (DOT_TO_RE.test(value)) hits.dotTo++;
  } else if (Array.isArray(value)) {
    for (const v of value) findLegacyTickers(v, hits);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (LEGACY_T_RE.test(k)) hits.asKey[k] = (hits.asKey[k] ?? 0) + 1;
      else if (DOT_TO_RE.test(k)) hits.dotTo++;
      findLegacyTickers(v, hits);
    }
  }
  return hits;
}
