import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { loadHistoryTargets } from "@/app/lib/signal-fundamentals";
import { dueForHistory, readHistoryState, readSignalHistory, refreshHistoriesSlow, SLOW } from "@/app/lib/signal-history";

/**
 * GET /api/admin/signal-history-run            → STATUS only: how many names have a history, how
 *                                               many are due, the last runs, any pause. Writes nothing.
 * GET /api/admin/signal-history-run?confirm=YES → run ONE step of the slow pull now (the same step
 *                                               the nightly job runs): one FactSet request at a time,
 *                                               up to about four minutes. Writes only the regenerable
 *                                               caches pm:signal-history and pm:signal-history:state.
 * Signed-in users only. Exists because scheduled jobs run on the live site only.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const log = createLogger("Signal-history-run");

export async function GET(req: NextRequest) {
  try {
    const targets = await loadHistoryTargets();
    const confirm = new URL(req.url).searchParams.get("confirm") === "YES";
    const run = confirm ? await refreshHistoriesSlow(targets, Date.now() + 240_000) : null;
    const [store, state] = await Promise.all([readSignalHistory(), readHistoryState()]);
    const withHistory = targets.filter((t) => store?.names?.[t.ticker]?.reads?.trailingPe?.stat).length;
    return NextResponse.json({
      ok: true,
      mode: confirm ? "ran one step" : "status only (add ?confirm=YES to run one step)",
      names: targets.length,
      withHistory,
      due: dueForHistory(targets, store, Date.now(), SLOW.refreshDays).length,
      pausedUntil: state.pausedUntil ?? null,
      ...(run ? { thisRun: run } : {}),
      lastRuns: state.runs.slice(0, 5),
      ...(targets.length ? {} : { note: "No list of names yet: open Holdings once so the grid is built, then run this again." }),
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
