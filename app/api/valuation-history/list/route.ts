import { NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { readSignalHistory } from "@/app/lib/signal-history";
import { companyNames } from "@/app/lib/filings-history-load";

/**
 * GET /api/valuation-history/list — the stocks whose valuation history is built from SEC filings
 * (from the cache pm:signal-history), for the picker on the check page. READ-ONLY.
 */
export const dynamic = "force-dynamic";
const log = createLogger("Valuation-history-list");

export async function GET() {
  try {
    const [store, names] = await Promise.all([readSignalHistory(), companyNames()]);
    const stocks = Object.entries(store?.names ?? {})
      .filter(([, e]) => e.tier === "filings" && Object.values(e.reads ?? {}).some((r) => r?.basis === "filings"))
      .map(([ticker, e]) => ({ ticker, name: names.get(ticker.toUpperCase()) ?? null, months: e.reads?.trailingPe?.stat?.months ?? 0, builtAt: e.at }))
      .sort((a, b) => a.ticker.localeCompare(b.ticker));
    return NextResponse.json({ stocks });
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ stocks: [], error });
  }
}
