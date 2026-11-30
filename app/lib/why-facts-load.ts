/**
 * Loads what is on file for ONE holding and hands it to the pure fact builder
 * (why-facts.ts). READ-ONLY: pm:stocks, pm:analyst-snapshots,
 * pm:analyst-reports, pm:analyst-report-history:<TICKER>,
 * pm:signal-fundamentals, pm:street-takeaways, pm:position-theses,
 * pm:fund-one-pagers. Writes nothing; a store that cannot be read simply
 * contributes no facts.
 */

import { getRedis } from "./redis";
import { tickerMatch } from "./rebalance";
import { canonicalTicker } from "./ticker";
import { getReportsForTicker, getSnapshotForTicker, type AnalystReports, type AnalystSnapshots } from "./analyst-snapshots";
import { parseTickerHistory, reportHistoryKey } from "./analyst-report-history";
import { readSignalFundamentals } from "./signal-fundamentals";
import { loadStreetTakeaways, type StreetTakeawaysStore } from "./street-takeaways";
import { pillarTrends } from "./metric-resolver";
import { describeCondition, type KillCondition, type ThesisPillar } from "./kill-conditions";
import { loadOnePagers } from "./fund-one-pagers";
import { buildFacts, type FactsInput, type WhyFact } from "./why-facts";
import { whyKey } from "./why-we-own";

type StockRow = { ticker: string; name?: string; price?: number; currency?: string; instrumentType?: string; fundData?: FactsInput["fundData"] & { fundservCode?: string } };
type Thesis = { why?: string; pillars?: ThesisPillar[]; killConditions?: KillCondition[]; underwrittenAt?: string };

const parse = <T,>(raw: string | null, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

/** Look a symbol up in a map keyed any of the ways the stores key tickers. */
function pick<T>(map: Record<string, T> | null | undefined, symbol: string): T | undefined {
  if (!map) return undefined;
  const up = symbol.toUpperCase();
  for (const k of [whyKey(symbol), up, canonicalTicker(symbol), canonicalTicker(symbol).toUpperCase(), up.replace(/(-T|\.TO)$/, "")]) if (map[k] !== undefined) return map[k];
  const hit = Object.keys(map).find((k) => tickerMatch(k, symbol));
  return hit ? map[hit] : undefined;
}

export type HoldingFacts = { symbol: string; name: string; isFund: boolean; facts: WhyFact[]; thesis: Thesis | null; hasPager: boolean };

export async function loadHoldingFacts(symbolRaw: string): Promise<HoldingFacts> {
  const symbol = symbolRaw.trim().toUpperCase();
  const redis = await getRedis();
  const get = (k: string) => redis.get(k).catch(() => null);
  const [stocksRaw, snapsRaw, reportsRaw, thesesRaw, historyRaw, fundamentals, takeaways, pagers] = await Promise.all([
    get("pm:stocks"),
    get("pm:analyst-snapshots"),
    get("pm:analyst-reports"),
    get("pm:position-theses"),
    get(reportHistoryKey(symbol)),
    readSignalFundamentals().catch(() => null),
    loadStreetTakeaways().catch(() => ({}) as StreetTakeawaysStore),
    loadOnePagers().catch(() => ({ pagers: {} })),
  ]);

  const stocksParsed = parse<unknown>(stocksRaw, []);
  const stocks = Array.isArray(stocksParsed) ? (stocksParsed as StockRow[]) : [];
  const stock = stocks.find((s) => s && typeof s.ticker === "string" && (tickerMatch(s.ticker, symbol) || (s.fundData?.fundservCode ?? "").toUpperCase() === symbol));
  const isFund = stock?.instrumentType === "etf" || stock?.instrumentType === "mutual-fund";
  const ticker = stock?.ticker ?? symbol;

  const snapshot = getSnapshotForTicker(parse<AnalystSnapshots>(snapsRaw, {}), ticker) ?? null;
  const tr = getReportsForTicker(parse<AnalystReports>(reportsRaw, {}), ticker);
  const thesis = pick(parse<Record<string, Thesis>>(thesesRaw, {}), ticker) ?? null;
  const pillars = Array.isArray(thesis?.pillars) ? thesis!.pillars! : [];
  const conditions = Array.isArray(thesis?.killConditions) ? thesis!.killConditions! : [];
  const names = pick(fundamentals?.names, ticker);
  const store = takeaways as StreetTakeawaysStore;
  const tk = store[canonicalTicker(ticker).toUpperCase()] ?? pick(store, ticker) ?? [];
  const pager = pick(pagers.pagers, ticker) ?? null;

  const facts = buildFacts({
    symbol: ticker,
    price: stock?.price,
    currency: stock?.currency,
    isFund,
    snapshot,
    reports: { rbc: tr?.rbc?.extracted, jpm: tr?.jpm?.extracted, morningstar: tr?.morningstar?.extracted },
    reportHistory: parseTickerHistory(historyRaw),
    fundamentals: names ? { ...names, at: fundamentals?.at } : null,
    takeaways: tk,
    thesis: thesis
      ? {
          pillars,
          underwrittenAt: thesis.underwrittenAt,
          killConditions: conditions.map((c) => ({ id: c.id, kind: c.kind, note: c.note, theme: c.theme, pillarId: c.pillarId, trippedAt: c.trippedAt, describe: describeCondition(c) })),
        }
      : null,
    trends: pillars.length ? pillarTrends(store, ticker, pillars, 3) : null,
    pager,
    fundData: isFund ? (stock?.fundData ?? null) : null,
  });
  return { symbol: ticker, name: stock?.name ?? ticker, isFund, facts, thesis, hasPager: Boolean(pager) };
}
