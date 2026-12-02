/**
 * Hedge checks, the rules (Dec 2 2026). Pure: no Redis, no fetch. These
 * replace the two hedge readings the retired stance watch took from the AI
 * brief; they read only the hedge log and the saved option prices.
 *
 *   1. A hedge on the books that expires within EXPIRY_DAYS.
 *   2. The cost of the standard hedge (3-month SPY put, 5% out of the money,
 *      as % of exposure: the Hedging page's own headline figure) at least
 *      CHEAP_BELOW_PCT below its average over the last ~3 months of saved
 *      days. No average (fewer than 5 saved days) is never a finding.
 *
 * Both thresholds are starting values for the team to confirm.
 */

import { hedgeHeadline } from "@/app/lib/hedging-headline";

export const EXPIRY_DAYS = 21;
export const CHEAP_BELOW_PCT = 20;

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

export type CheapHedging = { asOf: string; pct: number; avgPct: number; avgDays: number; belowPct: number; expiry: string | null };

/** The newest saved day's cost against its ~3-month average; null unless it is CHEAP_BELOW_PCT or more below. */
export function cheapHedging(snapshots: Snap[]): CheapHedging | null {
  const snaps = [...snapshots].filter((s) => s && typeof s.date === "string").sort((a, b) => a.date.localeCompare(b.date));
  const now = snaps[snaps.length - 1];
  if (!now) return null;
  const h = hedgeHeadline(now, snaps.slice(0, -1));
  if (h.pct == null || !h.avg3m || !(h.avg3m.pct > 0)) return null;
  const belowPct = (1 - h.pct / h.avg3m.pct) * 100;
  if (belowPct < CHEAP_BELOW_PCT) return null;
  return { asOf: h.asOf, pct: h.pct, avgPct: h.avg3m.pct, avgDays: h.avg3m.days, belowPct, expiry: h.expiry };
}
