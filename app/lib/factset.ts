/**
 * FactSet client — talks to the static-IP relay (factset-relay/), never to
 * FactSet directly. The relay holds the FactSet API key; this client only
 * knows the relay URL + shared secret (FACTSET_RELAY_URL / FACTSET_RELAY_SECRET
 * env vars). See factset-relay/README.md for the security model.
 *
 * Request contract (matches the relay):
 *   GET <RELAY_URL>/?u=<url-encoded FactSet path + query>
 *   Header: x-relay-key: <RELAY_SECRET>
 *
 * Nothing imports this yet — it's wired into the price / fund-data / refresh
 * paths one data type at a time, FactSet-primary with the existing source as
 * fallback. Dormant until FACTSET_RELAY_URL + FACTSET_RELAY_SECRET are set.
 */

import { createLogger } from "@/app/lib/logger";
import { resolveFactsetId } from "@/app/lib/factset-symbols";

const log = createLogger("FactSet");

const RELAY_URL = process.env.FACTSET_RELAY_URL;
const RELAY_SECRET = process.env.FACTSET_RELAY_SECRET;

export function factsetConfigured(): boolean {
  return !!(RELAY_URL && RELAY_SECRET);
}

/** Formula codes confirmed working via live testing (June 2026). */
export const FACTSET_FORMULAS = {
  price: "P_PRICE",
  beta: "P_BETA",
  pe: "FG_PE",
  marketCap: "FG_MKT_VALUE",
  dividendYield: "FG_DIV_YLD",
  sector: "FG_GICS_SECTOR",
  priceTargetMean: "FE_ESTIMATE(PRICE_TGT,MEAN,ANN_ROLL,0,NOW,'')",
  salesAnnual: "FF_SALES(ANN,0)",
} as const;

/** Total return between two YYYYMMDD dates (e.g. P_TOTAL_RETURNC(20250626,20260626)). */
export function totalReturnFormula(startYYYYMMDD: string, endYYYYMMDD: string): string {
  return `P_TOTAL_RETURNC(${startYYYYMMDD},${endYYYYMMDD})`;
}

export type FactsetValue = number | string | null;

type FactsetDataItem = {
  dataItemName: string;
  result: FactsetValue[];
  dataType: string;
  error: number;
  errorMessage?: string;
};
type FactsetCrossSectional = { data?: FactsetDataItem[]; meta?: unknown };

function relayBase(): string {
  return (RELAY_URL || "").replace(/\/$/, "");
}

/** Hard cap on a single relay round-trip. Without this, a slow/unresponsive
 *  relay makes fetch() hang forever and takes the ENTIRE calling price route
 *  down with it (the route times out at the platform level instead of falling
 *  back to Yahoo). Fast-failing here lets every caller degrade to its existing
 *  source. Kept comfortably under the price routes' own maxDuration. */
const RELAY_TIMEOUT_MS = 7000;

/** Opt-in longer cap for HEAVY calls on routes that are not latency-sensitive.
 *  The 7s default is tuned for the price routes, where fast-failing to Yahoo is
 *  the right trade. It is the WRONG trade for the 55-formula companySnapshot()
 *  on the scoring / synthesis paths, where FactSet is the primary source and
 *  the route has minutes of budget: observed AVGO synthesis 2026-08-29 losing
 *  its entire fundamentals block to a single 7s abort. */
export const RELAY_HEAVY_TIMEOUT_MS = 15000;

/** Low-level: pass a raw FactSet API path+query through the relay. */
async function relayGet(factsetPath: string, timeoutMs: number = RELAY_TIMEOUT_MS): Promise<unknown> {
  if (!factsetConfigured()) throw new Error("FactSet relay not configured");
  const url = `${relayBase()}/?u=${encodeURIComponent(factsetPath)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "x-relay-key": RELAY_SECRET as string },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) {
      // Surface FactSet's error body (the relay forwards it) — a 400 explains
      // exactly what's wrong with the query, which a bare status code hides.
      const body = await res.text().catch(() => "");
      throw new Error(`FactSet relay returned ${res.status}${body ? `: ${body.slice(0, 600)}` : ""}`);
    }
    return await res.json();
  } catch (e) {
    // Normalize an abort into a clear, catchable error so callers fall back.
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error(`FactSet relay timed out after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retry wrapper for SCORING-path relay calls. The 7s single-shot timeout above
 * is right for latency-sensitive price routes (fast fallback to Yahoo), but on
 * the rescore path FactSet is the PRIMARY source and the route has minutes of
 * budget — one transient relay hiccup silently downgrading a whole rescore to
 * Yahoo is the wrong trade (observed: NVDA rescore 2026-07-20). Retries on
 * timeouts / 5xx / network errors; does NOT retry 4xx (a bad query won't heal).
 */
export async function relayRetry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 800): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (/returned 4\d\d/.test(msg)) throw e; // permanent — don't retry
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}

/** Unauthenticated relay health check. */
export async function relayHealthy(): Promise<boolean> {
  try {
    if (!RELAY_URL) return false;
    const res = await fetch(`${relayBase()}/health`, { cache: "no-store" });
    if (!res.ok) return false;
    const j = (await res.json()) as { ok?: boolean };
    return j?.ok === true;
  } catch {
    return false;
  }
}

/**
 * Map the cross-sectional response into { [factsetId]: { [formula]: value } }.
 * The `requestId` data item carries the id order FactSet used; every other
 * data item is one formula, aligned to that id order by index. A formula whose
 * `error` is non-zero (e.g. 107 "Unknown expression") yields null for all ids.
 */
function parseCrossSectional(
  raw: FactsetCrossSectional,
  requestedFormulas: string[]
): Record<string, Record<string, FactsetValue>> {
  const out: Record<string, Record<string, FactsetValue>> = {};
  const items = raw?.data || [];
  const reqIdItem = items.find((d) => d.dataItemName === "requestId");
  const idOrder = (reqIdItem?.result || []).map((x) => String(x));
  const formulaItems = items.filter((d) => d.dataItemName !== "requestId");

  for (const id of idOrder) out[id] = {};

  formulaItems.forEach((item, fi) => {
    const key = requestedFormulas[fi] ?? item.dataItemName;
    if (item.error !== 0 && item.errorMessage) {
      log.warn(`formula "${key}" -> error ${item.error}: ${item.errorMessage}`);
    }
    idOrder.forEach((id, i) => {
      out[id][key] = item.error === 0 ? item.result?.[i] ?? null : null;
    });
  });

  return out;
}

/**
 * Cross-sectional query: N FactSet ids x M formulas in one round trip.
 * Inner commas in a formula (FF_SALES(ANN,0)) are encoded %2C so they aren't
 * read as formula separators; the relay's ?u= transport preserves the
 * distinction between an inner %2C and a separator comma (see factset-relay).
 */
export async function crossSectional(
  ids: string[],
  formulas: string[],
  timeoutMs?: number
): Promise<Record<string, Record<string, FactsetValue>>> {
  if (ids.length === 0 || formulas.length === 0) return {};
  const idStr = ids.join(",");
  const formulaStr = formulas.map((f) => f.replace(/,/g, "%2C")).join(",");
  const path = `/formula-api/v1/cross-sectional?ids=${idStr}&formulas=${formulaStr}`;
  const raw = (await relayGet(path, timeoutMs)) as FactsetCrossSectional;
  return parseCrossSectional(raw, formulas);
}

/**
 * Latest FactSet price keyed by the DASHBOARD ticker (resolves each ticker to a
 * FactSet id first). Tickers we deliberately keep on the existing source
 * (funds, USD-TSE ETFs — see FACTSET_OVERRIDES) are omitted, as are any FactSet
 * can't price. On relay/FactSet failure returns {} so the caller falls back to
 * its existing source. One batched cross-sectional call. Used to make FactSet
 * the primary price source in /api/prices while Yahoo stays as fallback +
 * metadata (previousClose, currency, name).
 */
export async function getFactsetPricesByTicker(tickers: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  if (!factsetConfigured() || tickers.length === 0) return out;
  const idToTickers = new Map<string, string[]>();
  for (const t of tickers) {
    const r = resolveFactsetId(t);
    if (r.source !== "factset") continue;
    const list = idToTickers.get(r.id) ?? [];
    list.push(t);
    idToTickers.set(r.id, list);
  }
  const ids = [...idToTickers.keys()];
  if (ids.length === 0) return out;

  // Chunk the ids so a large batch doesn't blow a single cross-sectional call.
  // The nav "Refresh" button batches EVERY portfolio/watchlist + research-list
  // ticker (100-200+ ids) into one /api/prices call; packing all of those ids
  // into one relay GET (?u=...&ids=A-US,B-US,...) overran the request and the
  // whole call threw → {} → no FactSet override → silent Yahoo fallback (stale
  // prices). Chunking keeps each call small AND isolates failures: one bad
  // chunk only drops FactSet for its own ids, not the entire refresh.
  const CHUNK = 40;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const merged: Record<string, Record<string, FactsetValue>> = {};
  await Promise.all(
    chunks.map(async (chunkIds) => {
      try {
        const data = await crossSectional(chunkIds, [FACTSET_FORMULAS.price]);
        Object.assign(merged, data);
      } catch (e) {
        log.warn(`getFactsetPricesByTicker chunk of ${chunkIds.length} failed, those fall back to Yahoo:`, e instanceof Error ? e.message : e);
      }
    })
  );
  for (const id of ids) {
    const v = merged[id]?.[FACTSET_FORMULAS.price];
    const price = typeof v === "number" && v > 0 ? v : null;
    if (price == null) continue;
    for (const t of idToTickers.get(id) ?? []) out[t] = price;
  }
  return out;
}

/** Lightweight per-ticker analyst-estimate fields (mean target, # analysts,
 *  EPS FY+1 up/down revisions) — the small, cheap slice we can refresh DAILY
 *  without a full rescore. Resolves each ticker to a FactSet id, then fetches
 *  all four formulas for every id in chunked batched cross-sectional calls
 *  (N ids × 4 formulas per call — a handful of calls covers the whole book).
 *  Keyed by the dashboard ticker. Unresolvable tickers (funds/dual-listings)
 *  are simply absent. Returns {} on total failure so callers no-op safely. */
export type FactsetEstimates = {
  tgtPriceMean: number | null;
  numEstFy1: number | null;
  revUp: number | null;
  revDown: number | null;
};
const ESTIMATE_FORMULAS = {
  tgtPriceMean: "FE_ESTIMATE(PRICE_TGT,MEAN,ANN_ROLL,0,NOW,'')",
  numEstFy1: "FE_ESTIMATE(EPS,NEST,ANN_ROLL,1,NOW,'')",
  revUp: "FE_ESTIMATE(EPS,UP,ANN_ROLL,1,NOW,'')",
  revDown: "FE_ESTIMATE(EPS,DOWN,ANN_ROLL,1,NOW,'')",
} as const;
// NOTE: a quarterly EPS-surprise (beat/miss) signal was scoped here but dropped
// — the relay serves neither a native surprise item (all FE_*SURP* variants
// resolved null) nor a usable pre-report consensus (FE_ESTIMATE for a reported
// quarter converges to the actual, so actual − estimate ≈ 0). The forward
// "raise" half of beat-raise is already captured by the revision-momentum tilt
// in computeAnalystConsensus. Revisit only via a dated-estimate build (per-
// quarter report dates + as-of consensus) if the "beat" half is ever needed.

export async function getFactsetEstimatesByTicker(tickers: string[]): Promise<Record<string, FactsetEstimates>> {
  const out: Record<string, FactsetEstimates> = {};
  if (!factsetConfigured() || tickers.length === 0) return out;
  const idToTickers = new Map<string, string[]>();
  for (const t of tickers) {
    const r = resolveFactsetId(t);
    if (r.source !== "factset") continue;
    const list = idToTickers.get(r.id) ?? [];
    list.push(t);
    idToTickers.set(r.id, list);
  }
  const ids = [...idToTickers.keys()];
  if (ids.length === 0) return out;
  const formulaList = Object.values(ESTIMATE_FORMULAS);
  const CHUNK = 40;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const merged: Record<string, Record<string, FactsetValue>> = {};
  await Promise.all(
    chunks.map(async (chunkIds) => {
      try {
        const data = await crossSectional(chunkIds, formulaList);
        Object.assign(merged, data);
      } catch (e) {
        log.warn(`getFactsetEstimatesByTicker chunk of ${chunkIds.length} failed:`, e instanceof Error ? e.message : e);
      }
    })
  );
  const num = (v: FactsetValue | undefined): number | null => (typeof v === "number" && isFinite(v) ? v : null);
  for (const id of ids) {
    const row = merged[id];
    if (!row) continue;
    const est: FactsetEstimates = {
      tgtPriceMean: num(row[ESTIMATE_FORMULAS.tgtPriceMean]),
      numEstFy1: num(row[ESTIMATE_FORMULAS.numEstFy1]),
      revUp: num(row[ESTIMATE_FORMULAS.revUp]),
      revDown: num(row[ESTIMATE_FORMULAS.revDown]),
    };
    // Skip ids where FactSet returned nothing usable at all.
    if (est.tgtPriceMean == null && est.numEstFy1 == null && est.revUp == null && est.revDown == null) continue;
    for (const t of idToTickers.get(id) ?? []) out[t] = est;
  }
  return out;
}

/** Convenience: latest price for one or more FactSet ids ({ id: price|null }). */
export async function getPrices(ids: string[]): Promise<Record<string, number | null>> {
  const data = await crossSectional(ids, [FACTSET_FORMULAS.price]);
  const out: Record<string, number | null> = {};
  for (const id of Object.keys(data)) {
    const v = data[id][FACTSET_FORMULAS.price];
    out[id] = typeof v === "number" ? v : null;
  }
  return out;
}

/**
 * Time-series query — dated history of a single formula for one id. This is the
 * CORRECT way to get historical valuation multiples (e.g. FG_PE over 5 years):
 * FactSet computes the point-in-time value at each date (right price + right
 * trailing EPS), so there's no manual price÷EPS math or fiscal misalignment.
 * Returns the RAW relay JSON so a typed parser can be layered on once the exact
 * shape is confirmed via the probe. startDate/endDate are YYYYMMDD; frequency is
 * a FactSet code (e.g. "M" monthly, "AY" annual-fiscal). Reachable through the
 * relay today — its allow-list is the "/formula-api/v1/" prefix.
 */
export async function timeSeriesRaw(
  id: string,
  formula: string,
  startDate: string,
  endDate: string,
  frequency: string,
  opts?: { endpoint?: "time-series" | "cross-sectional"; batch?: boolean }
): Promise<unknown> {
  const f = formula.replace(/,/g, "%2C");
  const endpoint = opts?.endpoint ?? "cross-sectional";
  // FactSet: iterated (dated) results require batch=Y alongside start/end/freq.
  const batch = opts?.batch === false ? "" : "&batch=Y";
  const path = `/formula-api/v1/${endpoint}?ids=${id}&formulas=${f}&startDate=${startDate}&endDate=${endDate}&frequency=${frequency}${batch}`;
  return relayGet(path);
}

/**
 * Run a FactSet batch (iterated/time-series) request end to end: submit with
 * batch=Y, poll batch-status until it finishes, then fetch batch-result.
 * FactSet only serves dated/time-series data this way. Bounded by maxWaitMs so
 * it stays under the route's maxDuration. Returns the final status + raw result
 * payload (parser layered on once the shape is confirmed via the probe).
 *
 * The status/result endpoint paths are best-guess FactSet Formula API v1
 * conventions; if wrong, the relay's now-surfaced error body reveals the fix.
 */
export async function timeSeriesBatch(
  id: string,
  formula: string,
  startDate: string,
  endDate: string,
  frequency: string,
  opts?: { maxWaitMs?: number; pollMs?: number }
): Promise<{ status: string; batchId: string; result: unknown; submit: unknown }> {
  const submit = (await timeSeriesRaw(id, formula, startDate, endDate, frequency, {
    endpoint: "cross-sectional",
    batch: true,
  })) as { data?: { id?: string; status?: string } };
  const batchId = submit?.data?.id ?? "";
  if (!batchId) return { status: "no-batch-id", batchId, result: null, submit };

  const maxWait = opts?.maxWaitMs ?? 24_000;
  const pollMs = opts?.pollMs ?? 1_500;
  const deadline = Date.now() + maxWait;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let status = String(submit?.data?.status ?? "QUEUED");

  // FactSet batch retrieval: RE-SEND the identical request — FactSet dedupes by
  // request signature and returns the SAME job (confirmed: identical id +
  // startTime across re-sends). While processing → { data: { status } }
  // (OBJECT); when done → the cross-sectional payload { data: [ ... ] } (ARRAY).
  // (?id=<batchId>&batch=Y does NOT work — it still demands formulas.)
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const poll = (await timeSeriesRaw(id, formula, startDate, endDate, frequency, {
      endpoint: "cross-sectional",
      batch: true,
    })) as { data?: unknown };
    if (Array.isArray(poll?.data)) {
      return { status: "SUCCESS", batchId, result: poll, submit };
    }
    const st = (poll?.data as { status?: string })?.status;
    status = String(st ?? status);
    if (/FAIL|ERROR|CANCEL/i.test(status)) {
      return { status, batchId, result: poll, submit };
    }
  }
  return { status: `${status} (timed out after ${Math.round(maxWait / 1000)}s)`, batchId, result: null, submit };
}

/**
 * The same batch (dated) flow as timeSeriesBatch, for SEVERAL formulas in one
 * request for one id: FactSet returns one data item per formula, each holding
 * one value per date. Used by the signal grid's 5-year monthly histories so a
 * name costs one request rather than one per formula. A formula FactSet does
 * not know comes back as that item's own error; the caller reads the items.
 * Bounded by maxWaitMs. Never used on a price route.
 */
export async function timeSeriesBatchFormulas(
  id: string,
  formulas: string[],
  startDate: string,
  endDate: string,
  frequency: string,
  opts?: { maxWaitMs?: number; pollMs?: number; /** A job submitted earlier: wait on it instead of submitting again. */ jobId?: string }
): Promise<{ status: string; result: unknown; jobId?: string; checks?: number }> {
  if (!formulas.length) return { status: "no-formulas", result: null };
  let jobId = opts?.jobId ?? "";
  let status = "QUEUED";
  if (!jobId) {
    const f = formulas.map((x) => x.replace(/,/g, "%2C")).join(",");
    const path = `/formula-api/v1/cross-sectional?ids=${id}&formulas=${f}&startDate=${startDate}&endDate=${endDate}&frequency=${frequency}&batch=Y`;
    const submit = (await relayGet(path, RELAY_HEAVY_TIMEOUT_MS)) as { data?: unknown };
    if (Array.isArray(submit?.data)) return { status: "SUCCESS", result: submit };
    const first = submit?.data as { id?: string; status?: string } | undefined;
    if (!first?.id) return { status: "no-batch-id", result: submit };
    jobId = String(first.id);
    status = String(first.status ?? "QUEUED");
  }
  // The request is submitted ONCE. Its progress is then read by job id from FactSet's
  // batch-status endpoint and its answer from batch-result. Re-sending the request itself
  // (what this did until 2026-11-30) starts a NEW job every time: one run showed six job
  // ids for one submit and five checks, which fills FactSet's queue instead of draining it.
  const maxWait = opts?.maxWaitMs ?? 24_000;
  const pollMs = opts?.pollMs ?? 5_000;
  const deadline = Date.now() + maxWait;
  let checks = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    let st: { data?: { status?: string; error?: unknown } };
    try {
      st = (await relayGet(`/formula-api/v1/batch-status?id=${encodeURIComponent(jobId)}`)) as typeof st;
    } catch (e) {
      // The status endpoint itself did not answer: stop here. Never fall back to re-sending.
      return { status: `status-endpoint: ${(e instanceof Error ? e.message : String(e)).slice(0, 180)}`, result: null, jobId, checks };
    }
    checks++;
    status = String(st?.data?.status ?? status).toUpperCase();
    if (/DONE|SUCCESS|COMPLETE/.test(status)) {
      try {
        const result = await relayGet(`/formula-api/v1/batch-result?id=${encodeURIComponent(jobId)}`, RELAY_HEAVY_TIMEOUT_MS);
        return { status: "SUCCESS", result, jobId, checks };
      } catch (e) {
        return { status: `result-endpoint: ${(e instanceof Error ? e.message : String(e)).slice(0, 180)}`, result: null, jobId, checks };
      }
    }
    if (/FAIL|ERROR|CANCEL/.test(status)) return { status, result: st, jobId, checks };
  }
  return { status: `${status} (timed out after ${Math.round(maxWait / 1000)}s)`, result: null, jobId, checks };
}

export type FactsetFormulaDiagnostic = {
  formula: string;
  value: FactsetValue;
  error: number; // 0 = ok; 107 = unknown expression (bad formula code); other = no data / not entitled
  errorMessage?: string;
};

/**
 * Diagnostic single-id query that preserves each formula's error code, so we
 * can tell a bad formula NAME (error 107 "Unknown expression") apart from a
 * valid formula that simply returned no data. Used by the admin probe to
 * validate the scoring formula set before wiring FactSet into the score route.
 */
export async function crossSectionalDiagnostic(
  id: string,
  formulas: string[]
): Promise<FactsetFormulaDiagnostic[]> {
  if (!formulas.length) return [];
  const formulaStr = formulas.map((f) => f.replace(/,/g, "%2C")).join(",");
  const path = `/formula-api/v1/cross-sectional?ids=${id}&formulas=${formulaStr}`;
  const raw = (await relayGet(path)) as FactsetCrossSectional;
  const items = (raw?.data || []).filter((d) => d.dataItemName !== "requestId");
  return formulas.map((f, i) => {
    const item = items[i];
    return {
      formula: f,
      value: item ? item.result?.[0] ?? null : null,
      error: item ? item.error : -1,
      errorMessage: item?.errorMessage,
    };
  });
}
