import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { loadHistoryTargets } from "@/app/lib/signal-fundamentals";
import { readSignalHistory } from "@/app/lib/signal-history";
import { dueForFilings, refreshFilingsHistories } from "@/app/lib/filings-history-load";

/**
 * GET /api/admin/filings-history-run            → STATUS only: how many names have a history built
 *                                                from SEC filings, how many are due. Writes nothing.
 * GET /api/admin/filings-history-run?confirm=YES → build the due histories now (the same step the
 *                                                nightly job runs), one name at a time, up to about
 *                                                four minutes. Writes only the regenerable cache
 *                                                pm:signal-history; a FactSet history is never replaced.
 * Signed-in users only. Exists because scheduled jobs run on the live site only.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const log = createLogger("Filings-history-run");

export async function GET(req: NextRequest) {
  try {
    const targets = await loadHistoryTargets();
    const confirm = new URL(req.url).searchParams.get("confirm") === "YES";
    const run = confirm ? await refreshFilingsHistories(targets, Date.now() + 240_000) : null;
    const store = await readSignalHistory();
    const entries = targets.map((t) => store?.names?.[t.ticker]);
    return NextResponse.json({
      ok: true,
      mode: confirm ? "ran one step" : "status only (add ?confirm=YES to run one step)",
      names: targets.length,
      withHistoryFromFilings: entries.filter((e) => e?.tier === "filings" && e.reads?.trailingPe?.stat).length,
      withHistoryFromFactSet: entries.filter((e) => e && e.tier !== "filings" && e.reads?.trailingPe?.stat).length,
      due: dueForFilings(targets, store).length,
      ...(run ? { thisRun: run } : {}),
      ...(targets.length ? {} : { note: "No list of names yet: open Holdings once so the grid is built, then run this again." }),
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
