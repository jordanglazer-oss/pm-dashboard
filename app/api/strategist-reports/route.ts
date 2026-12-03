import { NextRequest, NextResponse } from "next/server";
import { getStrategistReport, isShelfKind, listStrategistReports } from "@/app/lib/strategist-reports";
import { createLogger } from "@/app/lib/logger";

const log = createLogger("Strategist-reports");

/**
 * GET /api/strategist-reports          → every report on file, newest first
 *                                        (facts + summaries, no full text)
 * GET /api/strategist-reports?id=<id>  → one report with its full text
 *
 * READ-ONLY. Reports are filed only by the intake (email or the drop box).
 * Moving or removing ONE filed report by hand is /api/strategist-reports/manage.
 */
export async function GET(req: NextRequest) {
  const id = new URL(req.url).searchParams.get("id");
  try {
    if (id) {
      const report = await getStrategistReport(id);
      if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });
      return NextResponse.json({ report });
    }
    // Year-ahead outlooks are their own shelf: only returned when asked for (?kind=outlook), so the
    // strategist cards, the Market Brief and the currency views never mix one in with the regular reports.
    // Thematic outlooks are a shelf of their own too (?kind=thematic).
    const want = new URL(req.url).searchParams.get("kind");
    const all = await listStrategistReports();
    return NextResponse.json({ reports: all.filter((r) => (isShelfKind(want ?? undefined) ? r.kind === want : !isShelfKind(r.kind))) });
  } catch (e) {
    log.error("read failed:", e);
    return id ? NextResponse.json({ error: "Read failed" }, { status: 500 }) : NextResponse.json({ reports: [] });
  }
}
