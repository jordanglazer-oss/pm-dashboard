import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { loadHoldingFacts } from "@/app/lib/why-facts-load";

/**
 * GET /api/why-we-own/facts?symbol=X — the dated, sourced facts on file for
 * one holding (analyst reports, FactSet figures, FactSet alerts, the thesis,
 * the fund one-pager), which the "why we own it" sub-points are built from.
 * READ-ONLY; no model call; writes nothing. `{ facts: [] }` on any failure.
 */

export const dynamic = "force-dynamic";
const log = createLogger("Why-facts");

export async function GET(req: NextRequest) {
  const symbol = (new URL(req.url).searchParams.get("symbol") ?? "").trim();
  if (!symbol || symbol.length > 24) return NextResponse.json({ error: "A holding symbol is needed." }, { status: 400 });
  try {
    const f = await loadHoldingFacts(symbol);
    return NextResponse.json({ symbol: f.symbol, name: f.name, isFund: f.isFund, facts: f.facts });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ symbol, facts: [] });
  }
}
