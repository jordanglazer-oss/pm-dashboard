/**
 * Loader for the valuation history built from SEC filings (see filings-history.ts).
 *
 * One name = one SEC company-facts file (fetched fresh, NEVER cached: several MB
 * each) + one Yahoo monthly price history with its split dates. Covers companies
 * that file quarterly with the SEC in US dollars under US accounting rules: US
 * companies, and Canadian companies that file 10-K / 10-Q. A company that files
 * yearly only (40-F), or not at all, reads "source pending".
 *
 * Writes ONLY the regenerable cache pm:signal-history (the same store FactSet's
 * history would fill), by re-read-merge of the names it built. A name that
 * already has a FactSet history is left alone. Safe to drop.
 */
import { getRedis } from "./redis";
import { createLogger } from "./logger";
import { fetchCompanyFactsUncached, getCikForTickerWithCrossList, stripCanadianSuffix } from "./edgar";
import { SIGNAL_CONFIG } from "./signal-config";
import { HISTORY_METRICS, historyStat, type HistoryMetric, type HistoryRead } from "./signal-fundamentals-shared";
import { SIGNAL_HISTORY_KEY, readSignalHistory, type HistoryStore, type HistoryTarget } from "./signal-history";
import { buildFilingsDetail, sameCompany, type Concepts, type FilingsDetail, type MonthPrice, type Split } from "./filings-history";
import { yahooClassShare } from "./yahoo-symbol";

const log = createLogger("Filings-history");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";
export const FILINGS_SOURCE = "SEC filings and month-end prices";
export const FILINGS = { refreshDays: 7, retryDays: 3, gapMs: 250, saveEvery: 10, stopAfterFailures: 3 };
/**
 * Bump when the method changes in a way that makes entries on file wrong; every older entry is rebuilt.
 * 2 (2026-12-02): a Canadian ticker was matched to an unrelated US company by its bare letters
 * (L.TO → Loews, EFX.TO → Equifax, PPL.TO → PPL Corp, CNR.TO → Core Natural Resources).
 * 3 (2026-12-02): the median counts months above the upper limit; today's figure is kept when it is above it.
 * 4 (2026-12-03): a history of 12 to 23 usable months is kept, marked short, instead of withheld.
 */
export const FILINGS_VERSION = 4;
const FORWARD_PENDING = "source pending: forward P/E history needs FactSet's dated history, which is not enabled on our account";

/** Monthly closes (split-adjusted) and the split dates for one Yahoo symbol. Throws on a failed fetch. */
export async function monthlyPrices(symbol: string, now = new Date()): Promise<{ prices: MonthPrice[]; splits: Split[]; currency: string | null }> {
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${SIGNAL_CONFIG.history.years + 1}y&interval=1mo&events=split`;
  const res = await fetch(url, { cache: "no-store", headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`price history fetch failed for ${symbol}: HTTP ${res.status}`);
  const r = (await res.json())?.chart?.result?.[0];
  const ts: number[] = r?.timestamp ?? [];
  const cl: (number | null)[] = r?.indicators?.quote?.[0]?.close ?? [];
  const today = now.toISOString().slice(0, 10);
  const byMonth = new Map<string, MonthPrice>();
  for (let i = 0; i < ts.length; i++) {
    const v = cl[i];
    if (v == null || !Number.isFinite(v) || v <= 0) continue;
    const month = new Date(ts[i] * 1000).toISOString().slice(0, 7);
    // The month's last calendar day; for the month in progress, today.
    const [y, m] = month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    byMonth.set(month, { month, day: last > today ? today : last, close: v });
  }
  const splits: Split[] = Object.values((r?.events?.splits ?? {}) as Record<string, { date: number; numerator: number; denominator: number }>)
    .filter((s) => s && s.numerator > 0 && s.denominator > 0)
    .map((s) => ({ date: new Date(s.date * 1000).toISOString().slice(0, 10), ratio: s.numerator / s.denominator }));
  return { prices: [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)), splits, currency: typeof r?.meta?.currency === "string" ? r.meta.currency : null };
}

export type FilingsBuild =
  | { covered: true; ticker: string; secTicker: string; cik: number; entityName: string; crossListed: boolean; currency: "USD" | "CAD"; detail: FilingsDetail; reads: Partial<Record<HistoryMetric, HistoryRead>> }
  | { covered: false; ticker: string; reason: string; reads: Partial<Record<HistoryMetric, HistoryRead>> };

const pendingAll = (why: string): Partial<Record<HistoryMetric, HistoryRead>> => Object.fromEntries(HISTORY_METRICS.map((m) => [m, { pending: `source pending: ${why}` }])) as Partial<Record<HistoryMetric, HistoryRead>>;

/** The three reads from one name's working. Pure. */
export function readsFromDetail(d: FilingsDetail, financial: boolean): Partial<Record<HistoryMetric, HistoryRead>> {
  const cfg = SIGNAL_CONFIG.history;
  const labels = d.months.map((m) => m.month);
  const out: Partial<Record<HistoryMetric, HistoryRead>> = { forwardPe: { pending: FORWARD_PENDING } };
  for (const metric of ["trailingPe", "evEbitda", "pFcf"] as const) {
    if (financial && metric !== "trailingPe") {
      out[metric] = { pending: "not used for banks and insurers" };
      continue;
    }
    const series = d.months.map((m) => m[metric]);
    const read = historyStat(series, labels, cfg.limits[metric], cfg);
    if (!read.stat) {
      out[metric] = { pending: (read.pending ?? "source pending").replace("FactSet returned no monthly history", "no figures in the SEC filings"), basis: "filings", source: FILINGS_SOURCE };
      continue;
    }
    const now = series[series.length - 1];
    const lim = cfg.limits[metric];
    out[metric] = { stat: read.stat, source: FILINGS_SOURCE, basis: "filings", ...(typeof now === "number" && Number.isFinite(now) && now > lim.above ? { current: Math.round(now * 10) / 10 } : {}), ...(d.months[d.months.length - 1]?.quarterEnd ? { currentQuarter: d.months[d.months.length - 1].quarterEnd as string } : {}) };
  }
  return out;
}

/** The company names on file (pm:stocks + pm:stocks-suggested, READ-ONLY), by ticker in capitals. */
export async function companyNames(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const redis = await getRedis();
    const [a, b] = await Promise.all([redis.get("pm:stocks"), redis.get("pm:stocks-suggested")]);
    for (const raw of [a, b]) {
      const v = raw ? JSON.parse(raw) : null;
      const list: { ticker?: string; name?: string }[] = Array.isArray(v) ? v : Array.isArray(v?.stocks) ? v.stocks : [];
      for (const s of list) if (s?.ticker && s.name && !out.has(s.ticker.toUpperCase())) out.set(s.ticker.toUpperCase(), s.name);
    }
  } catch {
    /* no names: a cross-listed match is then not trusted */
  }
  return out;
}

/**
 * One name's history from its filings. Throws only when the SEC or the price feed could not be reached.
 * `nameOnFile` is the company's name as the dashboard has it: an SEC filer found by dropping a Canadian
 * suffix is used ONLY when its name matches (never guessed).
 */
export async function buildFilingsHistory(ticker: string, financial: boolean, nameOnFile?: string | null): Promise<FilingsBuild> {
  const no = (reason: string): FilingsBuild => ({ covered: false, ticker, reason, reads: pendingAll(reason) });
  const cik = await getCikForTickerWithCrossList(ticker);
  if (!cik) return no("this company does not file with the SEC, and FactSet's dated history is not enabled on our account");
  const bare = stripCanadianSuffix(ticker.trim().toUpperCase());
  if (cik.crossListed && !sameCompany(nameOnFile, cik.entityName)) {
    return no(nameOnFile ? `the US ticker ${bare} belongs to ${cik.entityName}, not ${nameOnFile}; this company does not file with the SEC under that ticker` : `the US ticker ${bare} belongs to ${cik.entityName}; with no company name on file it cannot be confirmed as the same company`);
  }
  const facts = await fetchCompanyFactsUncached(cik.paddedCik);
  const gaap = facts?.facts?.["us-gaap"] as Concepts | undefined;
  const epsIn = (unit: string) => gaap?.EarningsPerShareDiluted?.units?.[unit] ?? gaap?.EarningsPerShareBasicAndDiluted?.units?.[unit] ?? [];
  const quarterly = (unit: string) => epsIn(unit).some((f) => /^10-Q/.test(f.form));
  // US dollars first; a Canadian company that files 10-Qs in Canadian dollars is read against its Toronto price.
  const currency: "USD" | "CAD" | null = quarterly("USD/shares") ? "USD" : cik.crossListed && quarterly("CAD/shares") ? "CAD" : null;
  if (!currency) {
    if (!gaap) return no(facts?.facts?.["ifrs-full"] ? "this company files yearly with the SEC under international accounting rules; quarterly figures are not in its SEC data" : "no figures under US accounting rules in this company's SEC data");
    if (epsIn("USD/shares").length || epsIn("CAD/shares").length) return no("this company files yearly only with the SEC; quarterly figures are not in its SEC data");
    const units = Object.keys(gaap.EarningsPerShareDiluted?.units ?? gaap.EarningsPerShareBasicAndDiluted?.units ?? {});
    return no(`no usable earnings per share in this company's SEC data (${units.length ? `reported in ${units.join(", ")}` : "the standard diluted EPS label is not used"})`);
  }
  // Price and reported figures in the same currency: the US listing for US dollars, the Toronto listing for Canadian.
  const secTicker = currency === "CAD" ? ticker.trim().toUpperCase() : cik.crossListed ? bare : ticker;
  const px = await monthlyPrices(currency === "CAD" ? yahooClassShare(secTicker.replace(/-T$/, ".TO")) : secTicker.replace(/\./g, "-"));
  if (px.currency && px.currency !== currency) return no(`the price history for ${secTicker} is in ${px.currency}, the reported figures in ${currency}`);
  if (px.prices.length < SIGNAL_CONFIG.history.shortMinMonths) return no(`only ${px.prices.length} months of price history for ${secTicker}`);
  const detail = buildFilingsDetail(gaap as Concepts, px.prices, px.splits, { financial, currency });
  return { covered: true, ticker, secTicker, cik: cik.cik, entityName: cik.entityName, crossListed: cik.crossListed, currency, detail, reads: readsFromDetail(detail, financial) };
}

const ageDays = (at: string | undefined, now: number) => (at ? (now - Date.parse(at)) / 86_400_000 : Infinity);

/** Names to build: none on file, a FactSet attempt that gave nothing, or a filings history that is a week old. A FactSet history is never replaced. */
export function dueForFilings(targets: HistoryTarget[], store: HistoryStore | null, now = Date.now()): HistoryTarget[] {
  return targets.filter((t) => {
    const e = store?.names?.[t.ticker];
    if (!e) return true;
    const has = !!e.reads?.trailingPe?.stat;
    if (e.tier !== "filings") return !has;
    if (e.v !== FILINGS_VERSION) return true;
    return ageDays(e.at, now) > (has ? FILINGS.refreshDays : FILINGS.retryDays);
  });
}

export type FilingsRun = { at: string; built: string[]; notCovered: { ticker: string; reason: string }[]; failed: { ticker: string; error: string }[]; remaining: number; stopped: string };

/** Build the histories that are due, one name at a time, until `deadline` (ms epoch). Never throws. */
export async function refreshFilingsHistories(targets: HistoryTarget[], deadline: number): Promise<FilingsRun> {
  const run: FilingsRun = { at: new Date().toISOString(), built: [], notCovered: [], failed: [], remaining: 0, stopped: "all due names done" };
  const redis = await getRedis();
  const due = dueForFilings(targets, await readSignalHistory());
  const names = await companyNames();
  const fresh: HistoryStore["names"] = {};
  // Re-read and merge only the names built here, so a FactSet run in between is not undone.
  const save = async () => {
    if (!Object.keys(fresh).length) return;
    try {
      const store: HistoryStore = (await readSignalHistory()) ?? { at: new Date().toISOString(), names: {} };
      for (const [t, e] of Object.entries(fresh)) {
        const cur = store.names[t];
        if (cur && cur.tier !== "filings" && cur.reads?.trailingPe?.stat) continue;
        store.names[t] = e;
      }
      store.at = new Date().toISOString();
      await redis.set(SIGNAL_HISTORY_KEY, JSON.stringify(store));
      for (const t of Object.keys(fresh)) delete fresh[t];
    } catch (e) {
      log.warn("save failed:", e instanceof Error ? e.message : e);
    }
  };
  let done = 0;
  let failuresInARow = 0;
  for (const t of due) {
    if (Date.now() + 15_000 > deadline) {
      run.stopped = "out of time for this run";
      break;
    }
    try {
      const b = await buildFilingsHistory(t.ticker, t.financial, names.get(t.ticker.toUpperCase()) ?? null);
      fresh[t.ticker] = { at: new Date().toISOString(), id: t.id, tier: "filings", v: FILINGS_VERSION, reads: b.reads };
      if (b.covered) run.built.push(t.ticker);
      else run.notCovered.push({ ticker: t.ticker, reason: b.reason });
      failuresInARow = 0;
      done++;
    } catch (e) {
      run.failed.push({ ticker: t.ticker, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
      if (++failuresInARow >= FILINGS.stopAfterFailures) {
        run.stopped = `${FILINGS.stopAfterFailures} fetches failed in a row; stopped`;
        break;
      }
    }
    if (Object.keys(fresh).length >= FILINGS.saveEvery) await save();
    await new Promise((r) => setTimeout(r, FILINGS.gapMs));
  }
  await save();
  run.remaining = Math.max(0, due.length - done - run.failed.length);
  log.info(`filings run: ${run.built.length} built, ${run.notCovered.length} not covered, ${run.failed.length} failed, ${run.remaining} to go; ${run.stopped}`);
  return run;
}
