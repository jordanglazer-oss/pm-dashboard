/**
 * Hedge checks, the rules (Dec 2 2026). Pure: no Redis, no fetch. These
 * replace the two hedge readings the retired stance watch took from the AI
 * brief; they read only the hedge log and the saved option prices.
 *
 *   1. A hedge on the books that expires within EXPIRY_DAYS.
 *   2. Hedging unusually cheap: 3-month implied volatility (VIX3M) at or
 *      below the CHEAP_PERCENTILE of its FULL history (about 16+ years), not
 *      of the few months of option prices we have saved ourselves.
 *
 * Both thresholds are starting values for the team to confirm.
 */

import { hedgeHeadline } from "@/app/lib/hedging-headline";

export const EXPIRY_DAYS = 21;
/** At or below this percentile of VIX3M's full history counts as unusually cheap. */
export const CHEAP_PERCENTILE = 20;
/** The history must cover at least this many years to be used. */
export const MIN_YEARS = 10;

export type HedgeLike = { id: string; status: "active" | "closed"; implementedAt: string; expiry?: string; tenorLabel?: string; strikePrice?: number };

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Active hedges with a readable expiry from today to EXPIRY_DAYS out, soonest first. */
export function expiringHedges<T extends HedgeLike>(hedges: T[], today: string): (T & { daysLeft: number })[] {
  return hedges
    .filter((h) => h.status === "active" && typeof h.expiry === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h.expiry))
    .map((h) => ({ ...h, daysLeft: dayDiff(today, h.expiry as string) }))
    .filter((h) => h.daysLeft >= 0 && h.daysLeft <= EXPIRY_DAYS)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

type Snap = Parameters<typeof hedgeHeadline>[0];

/** A level ranked against its full history (pm:vol-anchor: ^VIX3M, about 16+ years of daily closes). */
export type LongHistory = { level: number; percentile: number; years: number } | null | undefined;

export type CheapHedging = {
  /** 3-month implied volatility (VIX3M) and where it sits in its full history. */
  level: number;
  percentile: number;
  years: number;
  /** Our own newest saved cost of the standard hedge, as context only (never the test). */
  ourCost: { pct: number; asOf: string } | null;
};

/**
 * Hedging is "unusually cheap" when 3-month implied volatility (VIX3M, which
 * is what prices a 3-month put) sits at or below the CHEAP_PERCENTILE of its
 * FULL history. Our own saved option prices only go back a few months, so
 * they are never the yardstick (the PM's point, Dec 2 2026): they are shown
 * beside the finding as today's actual cost. No long history → no finding;
 * fewer than MIN_YEARS of history is not a long history.
 */
export function cheapHedging(vix3m: LongHistory, snapshots: Snap[]): CheapHedging | null {
  if (!vix3m || !Number.isFinite(vix3m.percentile) || !Number.isFinite(vix3m.level) || !(vix3m.years >= MIN_YEARS)) return null;
  if (vix3m.percentile > CHEAP_PERCENTILE) return null;
  const snaps = [...snapshots].filter((s) => s && typeof s.date === "string").sort((a, b) => a.date.localeCompare(b.date));
  const now = snaps[snaps.length - 1];
  const h = now ? hedgeHeadline(now, snaps.slice(0, -1)) : null;
  return { level: vix3m.level, percentile: vix3m.percentile, years: vix3m.years, ourCost: h && h.pct != null ? { pct: h.pct, asOf: h.asOf } : null };
}
