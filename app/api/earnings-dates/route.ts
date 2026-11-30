import { NextRequest, NextResponse } from "next/server";
import { loadBookEarningsDates } from "@/app/lib/earnings-dates";

/**
 * GET /api/earnings-dates — the next earnings date for every Portfolio and
 * Watchlist individual stock, each with its source and when it was fetched.
 *
 * Each ticker is looked up at most once per Eastern day (Yahoo, plus FactSet's
 * report date when a candidate formula answers). READ-ONLY apart from the
 * regenerable cache `pm:earnings-dates` and its 2-minute lock; pm:stocks is
 * never written. `?refresh=1` looks every ticker up again. Never throws.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const force = new URL(req.url).searchParams.get("refresh") === "1";
  return NextResponse.json(await loadBookEarningsDates({ force }));
}
