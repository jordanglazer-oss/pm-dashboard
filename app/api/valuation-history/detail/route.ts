import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { buildFilingsHistory, companyNames } from "@/app/lib/filings-history-load";
import { detailCsv, filingUrl } from "@/app/lib/filings-history";
import { isFinancial } from "@/app/lib/signal-fundamentals-shared";
import { readSignalFundamentals } from "@/app/lib/signal-fundamentals";
import { tickerMatch } from "@/app/lib/rebalance";

/**
 * GET /api/valuation-history/detail?ticker=AAPL[&format=csv]
 *
 * The full working behind one name's valuation history built from SEC filings:
 * every month's price and multiples, and for every quarter used the reported
 * figures with the filing each came from. Computed on request; READ-ONLY (it
 * stores nothing). For checking the figures by hand against the filings.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const log = createLogger("Valuation-history-detail");

export async function GET(req: NextRequest) {
  const q = new URL(req.url).searchParams;
  const ticker = (q.get("ticker") ?? "").trim().toUpperCase();
  if (!ticker || !/^[A-Z0-9.\-]{1,12}$/.test(ticker)) return NextResponse.json({ error: "ticker required" }, { status: 400 });
  try {
    const saved = await readSignalFundamentals().catch(() => null);
    const hit = saved ? Object.entries(saved.names).find(([t]) => tickerMatch(t, ticker)) : undefined;
    const financial = isFinancial(hit?.[1]?.sector ?? null);
    const names = await companyNames();
    const onFile = [...names.entries()].find(([t]) => tickerMatch(t, hit?.[0] ?? ticker));
    const b = await buildFilingsHistory(hit?.[0] ?? onFile?.[0] ?? ticker, financial, onFile?.[1] ?? null);
    if (!b.covered) return NextResponse.json({ ticker, covered: false, reason: b.reason });
    if (q.get("format") === "csv") {
      return new NextResponse(detailCsv(b.ticker, b.detail), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="valuation-history-${b.secTicker}.csv"` } });
    }
    const link = <T extends { accn?: string }>(p: T) => ({ ...p, url: filingUrl(b.cik, p.accn) });
    const quarters = b.detail.quarters.map((x) => ({
      ...x,
      eps: x.eps && { ...x.eps, parts: x.eps.parts.map(link) },
      operatingIncome: x.operatingIncome && { ...x.operatingIncome, parts: x.operatingIncome.parts.map(link) },
      da: x.da && { ...x.da, parts: x.da.parts.map(link) },
      ocf: x.ocf && { ...x.ocf, parts: x.ocf.parts.map(link) },
      capex: x.capex && { ...x.capex, parts: x.capex.parts.map(link) },
      debt: x.debt && { ...x.debt, parts: x.debt.parts.map(link) },
      cash: x.cash && { ...x.cash, parts: x.cash.parts.map(link) },
      shares: x.shares && { ...x.shares, part: x.shares.part ? link(x.shares.part) : undefined },
    }));
    return NextResponse.json({
      ticker: b.ticker, covered: true, secTicker: b.secTicker, company: b.entityName, crossListed: b.crossListed, currency: b.currency, financial,
      filingsPage: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${b.cik}&type=10-&dateb=&owner=include&count=40`,
      reads: b.reads, months: b.detail.months, quarters, splits: b.detail.splits, notes: b.detail.notes,
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ error }, { status: 500 });
  }
}
