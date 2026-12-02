/**
 * The 5-year monthly histories behind the signal grid's "vs its own 5-year
 * average" rows (Nov 30 2026): trailing P/E, forward P/E, EV/EBITDA and price
 * to free cash flow, computed by the dashboard from FactSet for every name
 * the same way. Nothing here depends on an emailed report.
 *
 * Redis: pm:signal-history — a PURE REGENERABLE CACHE (safe to drop; the next
 * refresh pulls it again). One entry per ticker. Monthly data, so a name's
 * history is pulled again only every `SIGNAL_CONFIG.history.refreshDays`;
 * each daily build works through the names that are due, oldest first, until
 * its time runs out, and the rest follow at the next refresh. Never deletes.
 *
 * One request per name carries every formula (FactSet's batch flow). If that
 * request is refused, the same name is asked for fewer formulas: first the
 * building blocks only, then FG_PE alone (the one form proven since Sep 2026).
 */

import { getRedis } from "./redis";
import { createLogger } from "./logger";
import { timeSeriesBatchFormulas } from "./factset";
import { SIGNAL_CONFIG } from "./signal-config";
import { HISTORY_BLOCKS, computeNameHistory, historyFormulas, parseHistoryPayload, type HistoryTier, type NameHistory, type ParsedHistory } from "./signal-fundamentals-shared";

const log = createLogger("Signal-history");
export const SIGNAL_HISTORY_KEY = "pm:signal-history";
const CONCURRENCY = 4;
const REQUEST_WAIT_MS = 20_000;
const SAVE_EVERY = 16;
const TIERS: HistoryTier[] = ["full", "blocks", "peOnly"];

/** "filings" = built from SEC filings and prices (filings-history-load.ts), not pulled from FactSet. */
export type EntryTier = HistoryTier | "filings";
export type HistoryStore = { at: string; tier?: HistoryTier; names: Record<string, NameHistory & { id: string; tier: EntryTier; /** Version of the filings method that built the entry; an older one is rebuilt. */ v?: number }> };

export async function readSignalHistory(): Promise<HistoryStore | null> {
  try {
    const raw = await (await getRedis()).get(SIGNAL_HISTORY_KEY);
    const v = raw ? (JSON.parse(raw) as HistoryStore) : null;
    return v && typeof v === "object" && v.names && typeof v.names === "object" ? v : null;
  } catch {
    return null;
  }
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

/** One name's raw history at one tier. Never throws. */
export async function pullHistory(id: string, tier: HistoryTier, now = new Date()): Promise<{ ok: boolean; status: string; parsed: ParsedHistory; formulas: string[] }> {
  const formulas = historyFormulas(tier);
  const start = new Date(now);
  start.setFullYear(start.getFullYear() - SIGNAL_CONFIG.history.years);
  start.setMonth(start.getMonth() - 1);
  try {
    const got = await timeSeriesBatchFormulas(id, formulas, ymd(start), ymd(now), "M", { maxWaitMs: REQUEST_WAIT_MS });
    const parsed = parseHistoryPayload(got.result, formulas);
    const pe = parsed.series[HISTORY_BLOCKS.pe]?.values ?? [];
    return { ok: got.status === "SUCCESS" && pe.length > 0, status: got.status, parsed, formulas };
  } catch (e) {
    return { ok: false, status: (e instanceof Error ? e.message : String(e)).slice(0, 200), parsed: { dates: null, series: {} }, formulas };
  }
}

export type HistoryTarget = {
  ticker: string;
  id: string;
  financial: boolean;
  estFactorAt?: (month: string) => number | null;
  fundFactorAt?: (month: string) => number | null;
};

const ageDays = (at: string | undefined, now: number) => (at ? (now - Date.parse(at)) / 86_400_000 : Infinity);

/** Which names are due a pull, oldest first: none on file, older than the refresh interval, or a failed pull from a day or more ago. */
export function dueForHistory(targets: HistoryTarget[], store: HistoryStore | null, now = Date.now(), refreshDays: number = SIGNAL_CONFIG.history.refreshDays): HistoryTarget[] {
  return targets
    .map((t) => {
      const e = store?.names?.[t.ticker];
      const age = ageDays(e?.at, now);
      const failed = e && !e.reads?.trailingPe?.stat;
      // A history built from SEC filings is a stand-in: FactSet's own is still wanted when it can be had.
      return { t, age, due: !e || e.tier === "filings" || age > refreshDays || (failed && age > 1) };
    })
    .filter((x) => x.due)
    .sort((a, b) => b.age - a.age)
    .map((x) => x.t);
}

/**
 * Pull the histories that are due until `deadline` (ms epoch), saving as it
 * goes. Entries already on file are kept; a name whose pull fails keeps the
 * history it had. Never throws.
 */
export async function refreshHistories(targets: HistoryTarget[], deadline: number): Promise<{ store: HistoryStore; pulled: number; failed: number; remaining: number; note: string | null }> {
  const redis = await getRedis();
  const store: HistoryStore = (await readSignalHistory()) ?? { at: new Date().toISOString(), names: {} };
  const due = dueForHistory(targets, store);
  let tierIdx = 0;
  let downshifts = 0;
  let pulled = 0;
  let failed = 0;
  let next = 0;
  let sinceSave = 0;
  const endDay = new Date().toISOString().slice(0, 10);
  const save = async () => {
    try {
      store.at = new Date().toISOString();
      store.tier = TIERS[tierIdx];
      await redis.set(SIGNAL_HISTORY_KEY, JSON.stringify(store));
    } catch (e) {
      log.warn("save failed:", e instanceof Error ? e.message : e);
    }
  };
  const worker = async () => {
    while (next < due.length && Date.now() + REQUEST_WAIT_MS < deadline) {
      const t = due[next++];
      let done = false;
      for (let i = tierIdx; i < TIERS.length && !done && Date.now() + REQUEST_WAIT_MS < deadline; i++) {
        const got = await pullHistory(t.id, TIERS[i]);
        if (!got.ok) continue;
        const reads = computeNameHistory({ parsed: got.parsed, endDay, financial: t.financial, estFactorAt: t.estFactorAt, fundFactorAt: t.fundFactorAt });
        store.names[t.ticker] = { at: new Date().toISOString(), id: t.id, tier: TIERS[i], reads };
        done = true;
        // The fuller request was refused but a smaller one worked: after two names, stop asking for the fuller one this run.
        if (i > tierIdx && ++downshifts >= 2) tierIdx = i;
      }
      if (done) pulled++;
      else failed++;
      if (++sinceSave >= SAVE_EVERY) {
        sinceSave = 0;
        await save();
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  } catch (e) {
    log.warn("history run stopped:", e instanceof Error ? e.message : e);
  }
  if (pulled > 0) await save();
  const remaining = Math.max(0, due.length - pulled - failed);
  const note = due.length === 0 ? null : `5-year histories: ${pulled} pulled${failed ? `, ${failed} failed` : ""}${remaining ? `, ${remaining} still to pull at the next refresh` : ""}${tierIdx > 0 ? ` (FactSet refused the full request; pulling ${TIERS[tierIdx] === "peOnly" ? "trailing P/E only" : "the building blocks only"})` : ""}.`;
  if (note) log.info(note);
  return { store, pulled, failed, remaining, note };
}

// ── The slow overnight pull ──────────────────────────────────────────

/**
 * FactSet serves a dated history as a QUEUED batch job: on 2026-11-30 a single
 * FG_PE request sat in the queue for 150 s, and several at once drew "API rate
 * limit exceeded" on a connection the live site's scoring shares. So the
 * histories are filled SLOWLY, by a job that runs at night:
 *   - ONE request at a time, never side by side;
 *   - the request's dates are fixed to the last month-end, so a job that was
 *     still queued when a run ended is the SAME request at the next run and is
 *     simply collected then (FactSet returns the finished job for an identical
 *     request);
 *   - the first rate-limit answer ends the run and pauses the job for
 *     SLOW.pauseHours; a request still queued when its wait is up ends the run
 *     too (nothing more is piled onto a slow queue);
 *   - each name is saved the moment it arrives.
 * State: pm:signal-history:state (regenerable; safe to drop).
 */
export const SLOW = { waitMs: 75_000, pauseHours: 3, refreshDays: 30, keepLog: 30 };
export const HISTORY_STATE_KEY = "pm:signal-history:state";
export type SlowRun = { at: string; pulled: string[]; stillQueued: string | null; refused: string[]; stopped: string; remaining: number; tier: HistoryTier; /** The FactSet job that was still queued; the next run waits on this same job. */ queuedJobId?: string; checks?: number; /** What FactSet actually answered for each request that gave nothing usable. */ why?: string[] };
/** A submitted job that had not finished: the next run waits on IT (by id) rather than submitting again. Forgotten after PENDING_MAX_MS. */
export type PendingJob = { ticker: string; jobId: string; tier: HistoryTier; submittedAt: string; endDay: string };
export const PENDING_MAX_MS = 6 * 3_600_000;
export type HistoryState = { pausedUntil?: string; tier?: HistoryTier; pending?: PendingJob; runs: SlowRun[] };

/** PURE: the last day of the month before `now` (UTC) — the fixed end date of every history request this month. */
export function lastMonthEnd(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
}

/** PURE: a short description of an unusable answer, for the run log (status, per-formula errors, or the payload's shape). */
export function describeUnusable(status: string, result: unknown, parsed: ParsedHistory): string {
  const parts = [status];
  const errs = Object.entries(parsed.series).map(([f, v]) => (v.error ? `${f}: ${v.error}` : `${f}: ${v.values.filter((x) => x != null).length} values`));
  if (errs.length) parts.push(errs.slice(0, 4).join(" | "));
  else if (result != null) {
    let shape = "";
    try {
      shape = JSON.stringify(result).slice(0, 260);
    } catch {
      shape = typeof result;
    }
    parts.push(`answer: ${shape}`);
  }
  return parts.join("; ").slice(0, 600);
}

/** PURE: what a request's status means for the run. */
export function classifyStatus(status: string): "ok" | "rate-limit" | "queued" | "failed" {
  if (status === "SUCCESS") return "ok";
  if (/429|rate limit/i.test(status)) return "rate-limit";
  if (/timed out|QUEUED|EXECUTING|RUNNING/i.test(status)) return "queued";
  return "failed";
}

export async function readHistoryState(): Promise<HistoryState> {
  try {
    const raw = await (await getRedis()).get(HISTORY_STATE_KEY);
    const v = raw ? (JSON.parse(raw) as HistoryState) : null;
    return v && Array.isArray(v.runs) ? v : { runs: [] };
  } catch {
    return { runs: [] };
  }
}

/** One slow run: names that are due, oldest first, one request at a time, until `deadline` (ms epoch). Never throws. */
export async function refreshHistoriesSlow(targets: HistoryTarget[], deadline: number, now = new Date()): Promise<SlowRun & { skipped?: string }> {
  const redis = await getRedis();
  const state = await readHistoryState();
  const blank = (stopped: string, skipped?: string): SlowRun & { skipped?: string } => ({ at: now.toISOString(), pulled: [], stillQueued: null, refused: [], stopped, remaining: 0, tier: state.tier ?? "full", ...(skipped ? { skipped } : {}) });
  if (state.pausedUntil && Date.parse(state.pausedUntil) > now.getTime()) return blank("paused", `paused until ${state.pausedUntil} after a rate-limit answer`);
  if (!targets.length) return blank("no names", "the signal grid has not been built yet, so there is no list of names to pull");

  const store: HistoryStore = (await readSignalHistory()) ?? { at: now.toISOString(), names: {} };
  const due = dueForHistory(targets, store, now.getTime(), SLOW.refreshDays);
  const end = lastMonthEnd(now);
  const start = new Date(end);
  start.setUTCFullYear(start.getUTCFullYear() - SIGNAL_CONFIG.history.years);
  const endDay = end.toISOString().slice(0, 10);
  let tierIdx = Math.max(0, TIERS.indexOf(state.tier ?? "full"));
  const run: SlowRun = { at: now.toISOString(), pulled: [], stillQueued: null, refused: [], stopped: "all due names done", remaining: 0, tier: TIERS[tierIdx] };
  let done = 0;

  outer: for (const t of due) {
    for (let i = tierIdx; i < TIERS.length; i++) {
      if (Date.now() + SLOW.waitMs + 5_000 > deadline) {
        run.stopped = "out of time for this run";
        break outer;
      }
      const formulas = historyFormulas(TIERS[i]);
      let status = "failed";
      let lastJobId = "";
      let lastChecks = 0;
      let lastSubmittedAt = new Date().toISOString();
      let parsed: ParsedHistory = { dates: null, series: {} };
      let rawResult: unknown = null;
      try {
        // A job for this name and request that was still queued last run is waited on by its id; nothing is submitted again.
        const pend = state.pending;
        const resume = pend && pend.ticker === t.ticker && pend.tier === TIERS[i] && pend.endDay === endDay && Date.now() - Date.parse(pend.submittedAt) < PENDING_MAX_MS ? pend : undefined;
        const got = await timeSeriesBatchFormulas(t.id, formulas, ymd(start), ymd(end), "M", { maxWaitMs: SLOW.waitMs, pollMs: 15_000, ...(resume ? { jobId: resume.jobId } : {}) });
        status = got.status;
        lastJobId = got.jobId ?? "";
        lastChecks = got.checks ?? 0;
        lastSubmittedAt = resume?.submittedAt ?? new Date().toISOString();
        rawResult = got.result;
        parsed = parseHistoryPayload(got.result, formulas);
      } catch (e) {
        status = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      }
      const kind = classifyStatus(status);
      if (/^(status|result)-endpoint:/.test(status)) {
        run.stopped = `FactSet's job ${status} (job ${lastJobId} for ${t.ticker}); nothing more was sent`;
        if (lastJobId) state.pending = { ticker: t.ticker, jobId: lastJobId, tier: TIERS[i], submittedAt: lastSubmittedAt, endDay };
        break outer;
      }
      if (state.pending?.ticker === t.ticker && kind !== "queued") delete state.pending;
      if (kind === "rate-limit") {
        state.pausedUntil = new Date(Date.now() + SLOW.pauseHours * 3_600_000).toISOString();
        run.stopped = `FactSet answered "rate limit" on ${t.ticker}; paused for ${SLOW.pauseHours} hours`;
        break outer;
      }
      if (kind === "queued") {
        run.stillQueued = t.ticker;
        run.queuedJobId = lastJobId;
        run.checks = lastChecks;
        if (lastJobId) state.pending = { ticker: t.ticker, jobId: lastJobId, tier: TIERS[i], submittedAt: lastSubmittedAt, endDay };
        run.stopped = `${t.ticker} was still in FactSet's queue after ${SLOW.waitMs / 1000}s; it is collected at the next run`;
        break outer;
      }
      const pe = parsed.series[HISTORY_BLOCKS.pe]?.values ?? [];
      if (kind === "ok" && pe.length > 0) {
        const reads = computeNameHistory({ parsed, endDay, financial: t.financial, estFactorAt: t.estFactorAt, fundFactorAt: t.fundFactorAt });
        store.names[t.ticker] = { at: new Date().toISOString(), id: t.id, tier: TIERS[i], reads };
        store.at = new Date().toISOString();
        store.tier = TIERS[i];
        await redis.set(SIGNAL_HISTORY_KEY, JSON.stringify(store)).catch(() => undefined);
        run.pulled.push(t.ticker);
        done++;
        // A fuller request was refused and a smaller one worked: start from the smaller one from now on.
        if (i > tierIdx) tierIdx = i;
        continue outer;
      }
      // Nothing usable at this tier: record what FactSet answered, then try the next, smaller request.
      (run.why ??= []).push(`${t.ticker} ${TIERS[i]}: ${describeUnusable(status, rawResult, parsed)}`);
      if (i === TIERS.length - 1) {
        run.refused.push(t.ticker);
        // Only a request that FINISHED with no P/E is saved as "no history" (asked again in a day).
        // A request that failed outright saves nothing, so the name stays due.
        if (kind === "ok" && !store.names[t.ticker]?.reads?.trailingPe?.stat) {
          store.names[t.ticker] = { at: new Date().toISOString(), id: t.id, tier: TIERS[i], reads: computeNameHistory({ parsed, endDay, financial: t.financial }) };
          await redis.set(SIGNAL_HISTORY_KEY, JSON.stringify(store)).catch(() => undefined);
          done++;
        }
        // Every request for this name failed and nothing has worked in this run: stop rather than
        // repeat the same failure for the next names.
        if (!run.pulled.length) {
          run.stopped = `${t.ticker} gave nothing usable at any request size; stopped so the same failure is not repeated (see "why")`;
          break outer;
        }
      }
    }
  }
  run.tier = TIERS[tierIdx];
  run.remaining = Math.max(0, due.length - done);
  state.tier = TIERS[tierIdx];
  state.runs = [run, ...state.runs].slice(0, SLOW.keepLog);
  await redis.set(HISTORY_STATE_KEY, JSON.stringify(state)).catch(() => undefined);
  log.info(`slow run: ${run.pulled.length} pulled, ${run.remaining} to go; ${run.stopped}`);
  return run;
}
