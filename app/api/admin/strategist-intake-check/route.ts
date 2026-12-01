import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { readInboxLog } from "@/app/lib/inbox-log";
import { listStrategistReports, needsSummary, retrySummary } from "@/app/lib/strategist-reports";
import { sourceOf } from "@/app/lib/strategist-sources";
import { agentsKeyState } from "@/app/lib/agents/gateway";
import { readAgentSettings } from "@/app/lib/agents/settings";
import { spendSummary } from "@/app/lib/agents/spend";

/**
 * GET /api/admin/strategist-intake-check — why a strategist report has no summary.
 *
 * READ-ONLY by default. Shows, in one page:
 *   reader     whether the report reader can run HERE (its key, the pause
 *              switches, the month's spend against the stop line) and its
 *              last calls;
 *   reports    every emailed report filed in the last 30 days: which source it
 *              was matched to, whether it has a summary, and the exact reason
 *              when it does not;
 *   arrivals   what the inbox received in the last 3 days and what it answered.
 *
 * `?retry=YES` reads again every report on file WITHOUT a summary, from its
 * stored text, and adds the summary to that same record (never touches one
 * that has a summary; at most 12 per call). It spends on the report-reader
 * key of the deployment it is opened on.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const log = createLogger("Strategist-intake-check");
const DAY = 86_400_000;

export async function GET(req: NextRequest) {
  const retry = new URL(req.url).searchParams.get("retry") === "YES";
  const [all, settings, spend, events] = await Promise.all([listStrategistReports(), readAgentSettings(), spendSummary(), readInboxLog()]);
  const since = Date.now() - 30 * DAY;
  const emailed = all.filter((r) => r.source !== "note" && Date.parse(r.receivedAt) >= since);
  const missing = emailed.filter(needsSummary);

  let retried: { id: string; ok: boolean; message: string }[] | undefined;
  if (retry) {
    retried = [];
    for (const r of missing.slice(0, 12)) retried.push(await retrySummary(r.id));
    log.info(`retried ${retried.length}, added ${retried.filter((x) => x.ok).length}`);
  }

  const after = retry ? (await listStrategistReports()).filter((r) => r.source !== "note" && Date.parse(r.receivedAt) >= since) : emailed;
  const keyState = agentsKeyState();
  const readerOff = Boolean(settings.off?.["report-reader"]);
  const canRun = keyState === "ok" && !settings.paused && !readerOff && !spend.stopped;
  return NextResponse.json({
    mode: retry ? "RETRY: summaries were added only to reports that had none" : "READ-ONLY: nothing was changed",
    reader: {
      canRunOnThisDeployment: canRun,
      key: keyState,
      allWatchersPaused: Boolean(settings.paused),
      reportReaderSwitchedOff: readerOff,
      monthSpendUsd: Number(spend.totalUsd.toFixed(2)),
      stopLineUsd: spend.stopUsd,
      lastCalls: spend.recent.filter((c) => (c as { watcher?: string }).watcher === "report-reader").slice(0, 8),
    },
    summary: { emailedReportsLast30Days: after.length, withSummary: after.filter((r) => r.summary).length, withoutSummary: after.filter(needsSummary).length },
    ...(retried ? { retried } : {}),
    reports: after
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .map((r) => ({
        id: r.id,
        received: r.receivedAt,
        subject: r.subject,
        firm: r.firm,
        kind: r.kind,
        matchedTo: sourceOf(r)?.name ?? "no strategist card (shown under Other reports)",
        title: r.title,
        from: r.source,
        pages: r.pages ?? null,
        storedTextChars: r.chars,
        hasSummary: Boolean(r.summary),
        ...(r.summary ? { view: r.summary.view ?? r.summary.stance ?? null } : { whyNoSummary: r.summaryError ?? "no reason recorded" }),
      })),
    arrivals: events
      .filter((e) => Date.parse(e.receivedAt) >= Date.now() - 3 * DAY)
      .slice(0, 60)
      .map((e) => ({ at: e.receivedAt, status: e.status, subject: e.subject ?? "", file: e.filename ?? "", answer: e.message })),
  });
}
