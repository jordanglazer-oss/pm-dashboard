/* ─── A rebalance recorded as of an earlier day (pure) ───
 *
 * The desk trades on one day and the PM enters it on the next. Positioning's
 * Rebalance can therefore be dated on one of the last few trading days. The
 * rules mirror the back-dated STAGED rebalance (api/model-staging/rebalance):
 *
 *   - units are sized on the close BEFORE the chosen day (what the desk used);
 *   - trades, the last-rebalance stamp and the sales record are dated that day;
 *   - recorded performance is CUT OVER at that day's close: the day itself
 *     stays as recorded on the old holdings and is pinned, every later day is
 *     dropped and recomputed by the daily job on the new holdings.
 *
 * No React, no Redis, no network. Tested in tests/rebalance-backdate.test.ts. */

import type { PimPerformanceData, PimPortfolioState } from "./pim-types";

/** How far back a rebalance may be recorded (trading days). Same limit as the
 *  staged rebalance: the daily job's price history covers it comfortably. */
export const MAX_BACKDATE_SESSIONS = 5;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function prevWeekday(date: string): string {
  const x = new Date(`${date}T12:00:00Z`);
  do x.setUTCDate(x.getUTCDate() - 1); while (x.getUTCDay() === 0 || x.getUTCDay() === 6);
  return x.toISOString().slice(0, 10);
}

/** The earlier days a rebalance can be recorded on, newest first. Weekdays
 *  only; a market holiday is refused later because no performance was
 *  recorded for it. */
export function allowedBackdates(today: string): string[] {
  const out: string[] = [];
  let d = today;
  for (let i = 0; i < MAX_BACKDATE_SESSIONS; i++) { d = prevWeekday(d); out.push(d); }
  return out;
}

/** Null when `asOf` can be used today, else the reason. */
export function backdateProblem(asOf: string | undefined, today: string): string | null {
  if (!asOf || !DATE_RE.test(asOf)) return "Pick a rebalance date.";
  const ok = allowedBackdates(today);
  if (!ok.includes(asOf)) return `The rebalance date must be one of the last ${MAX_BACKDATE_SESSIONS} trading days (${ok[ok.length - 1]} to ${ok[0]}).`;
  return null;
}

/** The timestamp back-dated trades carry: that day's 4 pm Eastern close
 *  (20:00 UTC is 3 pm or 4 pm Eastern, always the same Eastern day). */
export function backdateIso(asOf: string): string {
  return `${asOf}T20:00:00.000Z`;
}

/** Trades already on file AFTER `asOf` in this group. A back-dated rebalance
 *  would re-base them, so any is a refusal. */
export function tradesAfter(state: PimPortfolioState | null | undefined, groupId: string, asOf: string): string[] {
  const txns = state?.groupStates?.find((g) => g.groupId === groupId)?.transactions ?? [];
  return txns
    .filter((t) => (t.date || "").slice(0, 10) > asOf)
    .map((t) => `${(t.date || "").slice(0, 10)} ${t.direction} ${t.symbol}${t.profile ? ` (${t.profile})` : ""}`);
}

/** Series of `groupId` (every series when `allGroups`) with no entry on `asOf`. */
export function seriesMissingDay(perf: PimPerformanceData | null | undefined, groupId: string, asOf: string, allGroups = false): string[] {
  return (perf?.models ?? [])
    .filter((m) => allGroups || m.groupId === groupId)
    .filter((m) => m.history.length >= 2)
    // A series that stopped being updated before the day (an old record) is
    // not waiting for it: it has nothing to cut and must not block the date.
    .filter((m) => m.history[m.history.length - 1].date >= prevWeekday(asOf))
    .filter((m) => !m.history.some((h) => h.date === asOf))
    .map((m) => `${m.groupId} ${m.profile}`);
}

/**
 * Cut recorded performance over at `asOf`'s close. For each series in scope:
 * entries after `asOf` are dropped and the `asOf` entry is pinned
 * (`anchored`) so the daily job never recomputes it on the new holdings. A
 * series that ended before `asOf` (an old record) is left untouched.
 * Series outside the scope, and every other field, are returned untouched.
 * Also clears `yesterdayFinalizedOn` so the next daily run uses its full
 * price window rather than the short same-session one.
 */
export function cutPerformance(
  perf: PimPerformanceData,
  asOf: string,
  scope: { groupId: string; allGroups?: boolean },
): { perf: PimPerformanceData; anchored: number; dropped: number; series: number } {
  let anchored = 0;
  let dropped = 0;
  let series = 0;
  const models = perf.models.map((m) => {
    if (!scope.allGroups && m.groupId !== scope.groupId) return m;
    series++;
    const history = m.history.filter((h) => h.date <= asOf).map((h) => ({ ...h }));
    dropped += m.history.length - history.length;
    const last = history[history.length - 1];
    // Nothing after the day and no entry on it: an old record, left exactly as it is.
    if (history.length === m.history.length && last?.date !== asOf) return m;
    if (last && last.date === asOf && !last.anchored) { last.anchored = true; anchored++; }
    return { ...m, history };
  });
  const next: PimPerformanceData = { ...perf, models };
  delete next.yesterdayFinalizedOn;
  return { perf: next, anchored, dropped, series };
}

/**
 * Put the cut-over back exactly as it was made (from the pre-image saved at
 * the start), whatever a refresh that ran in between did to the series in
 * scope. Series the pre-image does not know are cut at `asOf` in place.
 */
export function reassertCut(
  fresh: PimPerformanceData,
  preImage: PimPerformanceData,
  asOf: string,
  scope: { groupId: string; allGroups?: boolean },
): PimPerformanceData {
  const cut = cutPerformance(preImage, asOf, scope).perf;
  const byKey = new Map(cut.models.map((m) => [`${m.groupId}|${m.profile}`, m]));
  const models = fresh.models.map((m) => {
    if (!scope.allGroups && m.groupId !== scope.groupId) return m;
    const c = byKey.get(`${m.groupId}|${m.profile}`);
    if (c) return { ...m, history: c.history.map((h) => ({ ...h })) };
    return { ...m, history: m.history.filter((h) => h.date <= asOf) };
  });
  const next: PimPerformanceData = { ...fresh, models };
  delete next.yesterdayFinalizedOn;
  return next;
}

/** "Mon, Dec 7" for the date picker. */
export function backdateLabel(asOf: string): string {
  const d = new Date(`${asOf}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
