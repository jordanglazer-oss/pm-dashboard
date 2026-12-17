import { NextRequest, NextResponse } from "next/server";
import { confirmFundPrices } from "@/app/lib/fund-price-confirm-run";

/**
 * GET /api/cron/fund-price (see vercel.json): corrects fund buys recorded at an
 * estimated price once the fund's price for the trade day is published. Does
 * nothing when none is waiting. Writes are described in fund-price-confirm-run.ts.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "CRON_SECRET env var not configured" }, { status: 500 });
  if (req.headers.get("authorization") !== `Bearer ${cronSecret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await confirmFundPrices());
}
