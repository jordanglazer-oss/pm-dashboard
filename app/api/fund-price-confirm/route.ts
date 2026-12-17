import { NextRequest, NextResponse } from "next/server";
import { confirmFundPrices } from "@/app/lib/fund-price-confirm-run";
import { isFundCode } from "@/app/lib/fund-nav";

/**
 * POST /api/fund-price-confirm: check the fund buys waiting for their price now.
 *   {}                          run the check
 *   { mark: { symbol, day } }   put a recent buy entered at a typed price on the list, then check
 *   { byHand: { symbol, day, nav } }  apply a price typed by the PM to one waiting buy
 * Writes are described in fund-price-confirm-run.ts.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const valid = (x: unknown): x is { symbol: string; day: string } => {
  const o = x as { symbol?: unknown; day?: unknown } | null;
  return !!o && typeof o.symbol === "string" && isFundCode(o.symbol) && typeof o.day === "string" && DAY.test(o.day);
};

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { mark?: unknown; byHand?: { nav?: unknown } };
  if (body.mark !== undefined && !valid(body.mark)) return NextResponse.json({ error: "mark needs a fund code and a day" }, { status: 400 });
  if (body.byHand !== undefined && (!valid(body.byHand) || typeof body.byHand.nav !== "number" || !(body.byHand.nav > 0))) {
    return NextResponse.json({ error: "byHand needs a fund code, a day and a price" }, { status: 400 });
  }
  const out = await confirmFundPrices({
    ...(valid(body.mark) ? { mark: body.mark } : {}),
    ...(body.byHand ? { byHand: body.byHand as { symbol: string; day: string; nav: number } } : {}),
  });
  return NextResponse.json(out, { status: out.ok ? 200 : 409 });
}
