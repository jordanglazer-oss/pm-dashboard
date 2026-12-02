import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { loadHistoryTargets } from "@/app/lib/signal-fundamentals";
import { refreshHistoriesSlow } from "@/app/lib/signal-history";
import { refreshFilingsHistories } from "@/app/lib/filings-history-load";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";

/**
 * GET /api/cron/signal-history — the slow overnight pull of the 5-year monthly
 * valuation histories behind the signal grid (see signal-history.ts). ONE
 * FactSet request at a time; stops at the first rate-limit answer or the first
 * request still queued. Writes only the regenerable caches pm:signal-history
 * and pm:signal-history:state. Never touches a holding, a model or a score.
 * Scheduled in vercel.json (crons run on the LIVE site only). CRON_SECRET.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const log = createLogger("Cron-signal-history");

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "CRON_SECRET env var not configured" }, { status: 500 });
  if (req.headers.get("authorization") !== `Bearer ${cronSecret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const targets = await loadHistoryTargets();
    // First the histories built from SEC filings (works today), then one FactSet step (refused until
    // FactSet enables dated requests on our account; it stops after its first failure).
    const started = Date.now();
    const filings = await refreshFilingsHistories(targets, started + 150_000);
    const run = SIGNAL_CONFIG.history.factsetDatedAllowed ? await refreshHistoriesSlow(targets, started + 270_000) : { skipped: "FactSet dated requests are not enabled on our account (signal-config: history.factsetDatedAllowed)" };
    return NextResponse.json({ ok: true, names: targets.length, filings, run });
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
