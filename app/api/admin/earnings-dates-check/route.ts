import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/app/lib/redis";
import { checkEarningsDates } from "@/app/lib/earnings-dates";
import { bookStocks, type Stock } from "@/app/lib/types";
import { isDirectStock } from "@/app/lib/holdings-earnings";

/**
 * GET /api/admin/earnings-dates-check[?ticker=AAPL,CLS-T] — READ-ONLY check of
 * where each next earnings date comes from. Per ticker: Yahoo's date,
 * FactSet's answer for EACH candidate formula (the raw value, how it reads as
 * a date, whether it is usable, or the error code: 107 = FactSet does not know
 * the formula), the date on the stock's record, what is in the cache, and the
 * date the dashboard would show.
 *
 * With no ticker it checks the first 8 Portfolio stocks. Writes nothing and
 * takes no lock. Its purpose: find out which FactSet formula (if any) returns
 * the next report date on our entitlement.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX = 12;

export async function GET(req: NextRequest) {
  try {
    const asked = (new URL(req.url).searchParams.get("ticker") ?? "")
      .split(",")
      .map((t) => t.trim().toUpperCase())
      .filter((t) => /^[A-Z0-9.\-]{1,14}$/.test(t));
    let tickers = asked;
    if (!tickers.length) {
      const raw = await (await getRedis()).get("pm:stocks");
      const parsed = raw ? (JSON.parse(raw) as Stock[] | { stocks?: Stock[] }) : [];
      const list = bookStocks(Array.isArray(parsed) ? parsed : (parsed?.stocks ?? []));
      tickers = list.filter((s) => s.bucket === "Portfolio" && isDirectStock(s)).map((s) => s.ticker.toUpperCase()).slice(0, 8);
    }
    // &formula=<FactSet formula> (repeatable): try a formula name without a deploy.
    const tryFormulas = new URL(req.url).searchParams.getAll("formula").map((f) => f.trim()).filter((f) => f.length > 2 && f.length < 200).slice(0, 8);
    const result = await checkEarningsDates(tickers.slice(0, MAX), tryFormulas);
    const working = result.candidates.map((f) => ({ formula: f, tickersWithAUsableDate: result.rows.filter((r) => r.factset.some((x) => x.formula === f && x.usable)).length }));
    return NextResponse.json({
      ok: true,
      note: "Read-only. A FactSet formula is 'usable' for a ticker when it returns a real date from today to 200 days out. Error 107 means FactSet does not know that formula.",
      checked: result.rows.length,
      factsetCandidates: working,
      ...result,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
