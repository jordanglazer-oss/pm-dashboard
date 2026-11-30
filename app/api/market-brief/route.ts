import { NextResponse } from "next/server";
import { loadMarketBrief } from "@/app/lib/market-brief-load";

/**
 * GET /api/market-brief — the market line, the Brief's calendar and the
 * market bellwethers' earnings dates for the Market Brief page.
 *
 * READ-ONLY apart from the regenerable `pm:earnings-dates` cache its calendar
 * loader already owns. No model call. Never throws.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  return NextResponse.json(await loadMarketBrief());
}
