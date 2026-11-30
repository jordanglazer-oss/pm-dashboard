import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { getRedis } from "@/app/lib/redis";
import { crossSectionalDiagnostic, factsetConfigured, timeSeriesBatchFormulas } from "@/app/lib/factset";
import { resolveFactsetId } from "@/app/lib/factset-symbols";
import { fxHistory } from "@/app/lib/range-attribution-load";
import { getSnapshotForTicker, type AnalystSnapshots } from "@/app/lib/analyst-snapshots";
import { pullHistory } from "@/app/lib/signal-history";
import { CURRENCY_FORMULAS, HISTORY_BLOCKS, HISTORY_RATIOS, computeNameHistory, isPointInTime, median, monthLabels, parseHistoryPayload, type ParsedHistory, type Series } from "@/app/lib/signal-fundamentals-shared";

/**
 * GET /api/admin/signal-history-check[?ticker=CLS-T]  (one ticker by default; up to three, checked side by side)
 *
 * READ-ONLY: writes nothing. Asks FactSet, for up to four tickers, for every
 * formula the signal grid's 5-year histories and currency checks rely on, and
 * reports what came back, so the candidates that work can be confirmed and
 * the ones that do not can be dropped:
 *
 *   history    each formula as a 5-year monthly series: how many points, how
 *              many different values (1 = FactSet ignored the date), first and
 *              last month, min / median / max, and the error text if any; then
 *              the four own-history reads built from them and which formula
 *              produced each.
 *   today      the point-in-time building blocks (price, market value, EPS,
 *              free cash flow, EBITDA, debt, cash, street target, 52-week high).
 *   currency   the currency-code candidates, and the same figures asked for in
 *              a named currency.
 *   onFile     what the dashboard holds for the name (price, its currency, the
 *              technical reading's price and 52-week high, the street target),
 *              and today's USD/CAD.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const log = createLogger("Signal-history-check");

const TODAY = [
  "P_PRICE",
  "FG_MKT_VALUE",
  "FG_PE",
  "FE_ESTIMATE(EPS,MEAN,NTMA,0,NOW,'')",
  "FE_ESTIMATE(EPS,MEAN,LTMA,0,NOW,'')",
  "FF_FREE_CF(LTM,0)",
  "FF_EBITDA_OPER(LTM,0)",
  "FF_DEBT(ANN,0)",
  "FF_CASH_ST(ANN,0)",
  "FE_ESTIMATE(PRICE_TGT,MEAN,ANN_ROLL,0,NOW,'')",
  "P_PRICE_HIGH(-52W,0)",
];
const CURRENCY_CODES = [...CURRENCY_FORMULAS.price, ...CURRENCY_FORMULAS.estimates, ...CURRENCY_FORMULAS.fundamentals];
/** The same figures asked for in a named currency. Each is tried on its own so one refused form cannot hide the others. */
const IN_A_CURRENCY = [
  "P_PRICE(NOW,USD)",
  "P_PRICE(NOW,CAD)",
  "FE_ESTIMATE(EPS,MEAN,NTMA,0,NOW,'USD')",
  "FE_ESTIMATE(EPS,MEAN,NTMA,0,NOW,'CAD')",
  "FE_ESTIMATE(PRICE_TGT,MEAN,ANN_ROLL,0,NOW,'USD')",
  "FE_ESTIMATE(PRICE_TGT,MEAN,ANN_ROLL,0,NOW,'CAD')",
];

const r2 = (v: number) => parseFloat(v.toFixed(2));

function seriesStats(values: Series, labels: string[]) {
  const idx = values.map((v, i) => (typeof v === "number" ? i : -1)).filter((i) => i >= 0);
  const nums = idx.map((i) => values[i] as number);
  if (!nums.length) return { points: values.length, withValue: 0 };
  return {
    points: values.length,
    withValue: nums.length,
    differentValues: new Set(nums.map((v) => v.toPrecision(6))).size,
    walkedBackThroughTime: isPointInTime(values),
    first: labels[idx[0]] ?? null,
    last: labels[idx[idx.length - 1]] ?? null,
    min: r2(Math.min(...nums)),
    median: r2(median(nums) as number),
    max: r2(Math.max(...nums)),
  };
}

async function diag(id: string, formulas: string[]) {
  try {
    return (await crossSectionalDiagnostic(id, formulas)).map((d) => ({ formula: d.formula, value: d.value, ...(d.error ? { error: d.error, errorMessage: d.errorMessage?.slice(0, 160) } : {}) }));
  } catch (e) {
    return [{ formula: formulas.join(" | "), value: null, error: -1, errorMessage: (e instanceof Error ? e.message : String(e)).slice(0, 240) }];
  }
}

export async function GET(req: NextRequest) {
  if (!factsetConfigured()) return NextResponse.json({ error: "FactSet is not configured for this deployment" }, { status: 500 });
  const asked = (new URL(req.url).searchParams.get("ticker") ?? "CLS-T").split(",").map((t) => t.trim().toUpperCase()).filter(Boolean).slice(0, 3);
  const endDay = new Date().toISOString().slice(0, 10);
  const endYmd = endDay.replace(/-/g, "");
  const startYmd = `${Number(endDay.slice(0, 4)) - 5}${endDay.slice(5, 7)}${endDay.slice(8, 10)}`;
  try {
    const redis = await getRedis();
    const [stocksRaw, snapsRaw, fx] = await Promise.all([redis.get("pm:stocks").catch(() => null), redis.get("pm:analyst-snapshots").catch(() => null), fxHistory(endDay)]);
    type S = { ticker: string; price?: number; currency?: string; technicals?: { currentPrice?: number; week52High?: number }; healthData?: { currentPrice?: number } };
    let stocks: S[] = [];
    let snaps: AnalystSnapshots = {};
    try {
      stocks = stocksRaw ? (JSON.parse(stocksRaw) as S[]) : [];
      snaps = snapsRaw ? (JSON.parse(snapsRaw) as AnalystSnapshots) : {};
    } catch {
      /* read-only: an unreadable store just leaves this part empty */
    }
    const norm = (t: string) => t.toUpperCase().replace(/\.TO$/, "-T");
    const usdCad = fx.adj.length ? fx.adj[fx.adj.length - 1] : null;

    // Tickers are checked side by side, and so are the one-formula requests: run one after
    // another, three tickers took over five minutes and the page timed out (2026-11-30).
    const names = await Promise.all(asked.map(async (ticker) => {
      const res = resolveFactsetId(ticker);
      if (res.source !== "factset") return { ticker, error: `not on FactSet: ${res.reason}` };
      const id = res.id;
      // 1. The whole history in one request; if FactSet refuses it, the building blocks only.
      let request = "all formulas in one request";
      let got = await pullHistory(id, "full");
      const fullStatus = got.status;
      if (!got.ok) {
        request = "building blocks only (the full request was refused)";
        got = await pullHistory(id, "blocks");
      }
      const blocksStatus = got.ok ? "SUCCESS" : got.status;
      // 2. Any formula with nothing in that answer is asked for on its own, to get its own error.
      const all = [...Object.values(HISTORY_BLOCKS), ...Object.values(HISTORY_RATIOS)];
      const parsed: ParsedHistory = { dates: got.parsed.dates, series: { ...got.parsed.series } };
      const alone: Record<string, string> = {};
      const missing = all.filter((f) => !(parsed.series[f]?.values.length));
      {
        await Promise.all(
          missing.map(async (f) => {
            const one = await timeSeriesBatchFormulas(id, [f], startYmd, endYmd, "M", { maxWaitMs: 15_000 }).catch((e) => ({ status: (e instanceof Error ? e.message : String(e)).slice(0, 200), result: null as unknown }));
            const p = parseHistoryPayload(one.result, [f]);
            alone[f] = one.status;
            if (p.series[f]?.values.length) parsed.series[f] = p.series[f];
            else parsed.series[f] = { values: [], error: p.series[f]?.error ?? one.status };
            if (!parsed.dates && p.dates) parsed.dates = p.dates;
          }),
        );
      }
      const n = Math.max(0, ...Object.values(parsed.series).map((s) => s.values.length));
      const labels = parsed.dates && parsed.dates.length === n ? parsed.dates.map((d) => d.slice(0, 7)) : monthLabels(endDay, n);
      const history = Object.fromEntries(all.map((f) => [f, { ...seriesStats(parsed.series[f]?.values ?? [], labels), ...(parsed.series[f]?.error ? { error: parsed.series[f]?.error } : {}), ...(alone[f] ? { askedAlone: alone[f] } : {}) }]));
      const reads = computeNameHistory({ parsed, endDay, financial: false });

      const [today, codes, ...named] = await Promise.all([diag(id, TODAY), diag(id, CURRENCY_CODES), ...IN_A_CURRENCY.map((f) => diag(id, [f]))]);
      const st = stocks.find((x) => norm(x.ticker ?? "") === norm(ticker));
      const snap = getSnapshotForTicker(snaps, ticker);
      return {
        ticker,
        factsetId: id,
        historyRequest: { used: request, fullRequestStatus: fullStatus, blocksRequestStatus: blocksStatus, datesReturnedByFactSet: Boolean(parsed.dates), points: n },
        history,
        ownHistoryReads: reads,
        today,
        currencyCodes: codes,
        inANamedCurrency: named.flat(),
        onFile: st
          ? { price: st.price ?? null, currency: st.currency ?? null, technicalsPrice: st.technicals?.currentPrice ?? null, week52High: st.technicals?.week52High ?? null, streetTarget: snap?.factset?.averageTarget ?? null, streetTargetAsOf: snap?.factset?.asOf ?? null }
          : "not in pm:stocks",
      };
    }));
    return NextResponse.json({
      at: new Date().toISOString(),
      usdCad,
      howToRead: "history: a formula works as a history when walkedBackThroughTime is true (it has many different values). differentValues 1 means FactSet returned today's value at every date. ownHistoryReads shows the four comparisons built from them and the formula each used. currencyCodes: any three-letter value is the currency FactSet reports. inANamedCurrency: a value means that form of the formula is accepted.",
      names,
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ error }, { status: 500 });
  }
}
