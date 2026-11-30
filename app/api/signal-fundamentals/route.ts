import { NextRequest, NextResponse, after } from "next/server";
import { fillAndRecord, namesToFill, readSignalFundamentals, rebuildAndRecord, recentFailure, refreshRunning, takeRefreshLock } from "@/app/lib/signal-fundamentals";
import { needsDailyRefresh } from "@/app/lib/signal-fundamentals-shared";

/**
 * GET /api/signal-fundamentals[?refresh=1] — the FactSet fundamentals behind
 * the signal grid.
 *
 * ONE BUILD A DAY. The saved copy is always returned at once. When it was not
 * built on today's Eastern day, the FIRST request starts one rebuild after the
 * response (a short Redis lock stops a second tab starting another) and the
 * answer carries `refreshing: true`, so the page asks again a few seconds
 * later and picks up today's figures without a reload. Every later request
 * that day reads the saved copy: no FactSet call.
 *
 * `?refresh=1[&tickers=A,B]` (the "Refresh data" button, and the page itself
 * when it shows a name with no figures): when today's copy is on file, ONLY
 * the names it lacks are pulled (ours, plus the ones named in `tickers`, e.g.
 * a name added to the watchlist a moment ago) and added to it; a name already
 * pulled today is never pulled again, and with nothing missing FactSet is not
 * called. When the copy is not from today it starts the daily rebuild and
 * ignores the 30-minute pause that follows a failed one. `?refresh=all`
 * rebuilds everything now (by URL only; no button uses it).
 * A failed or empty rebuild never replaces the saved copy; it is reported in
 * `error`. Writes only the caches pm:signal-fundamentals and pm:signal-history
 * (the 5-year monthly histories, pulled for the names that are due after
 * today's figures are saved) and the two self-expiring guard keys.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const EMPTY = { at: null, source: "FactSet", names: {}, sectors: {}, market: { peMedian: null, names: 0 }, notes: [] as string[] };

export async function GET(req: NextRequest) {
  const q = new URL(req.url).searchParams;
  const force = Boolean(q.get("refresh"));
  const saved = await readSignalFundamentals();
  const stale = needsDailyRefresh(saved?.at, new Date());

  // Today's copy is on file and a refresh was asked for: pull only the names it lacks.
  if (force && q.get("refresh") !== "all" && saved && !stale) {
    const asked = (q.get("tickers") ?? "").split(",").filter(Boolean).slice(0, 80);
    const missing = await namesToFill(saved, asked);
    if (!missing.length) return NextResponse.json({ ...saved, refreshing: await refreshRunning() });
    if (await takeRefreshLock()) {
      after(async () => {
        await fillAndRecord(missing);
      });
      return NextResponse.json({ ...saved, refreshing: true });
    }
    return NextResponse.json({ ...saved, refreshing: await refreshRunning() });
  }

  const due = force || stale;
  // Today's figures are saved, but the same rebuild may still be filling in the 5-year histories:
  // keep the page asking until the lock is released so it picks those up without a reload.
  if (!due) return NextResponse.json({ ...saved, refreshing: await refreshRunning() });

  // A rebuild failed in the last 30 minutes: do not hit FactSet again on every page open.
  const failed = force ? null : await recentFailure();
  if (failed) return NextResponse.json({ ...(saved ?? EMPTY), refreshing: false, error: failed });

  if (await takeRefreshLock()) {
    after(async () => {
      await rebuildAndRecord();
    });
    return NextResponse.json({ ...(saved ?? EMPTY), refreshing: true });
  }
  // Someone else holds the lock: their rebuild is running (or the lock is about to expire).
  const running = await refreshRunning();
  return NextResponse.json({ ...(saved ?? EMPTY), refreshing: running });
}
