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

export type HistoryStore = { at: string; tier?: HistoryTier; names: Record<string, NameHistory & { id: string; tier: HistoryTier }> };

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
      return { t, age, due: !e || age > refreshDays || (failed && age > 1) };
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
