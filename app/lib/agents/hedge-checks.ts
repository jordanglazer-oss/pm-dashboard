import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { listFlags, raiseFlag } from "./flags";
import { isWatcherOn, readAgentSettings } from "./settings";
import { getVolAnchor } from "@/app/lib/hedging";
import { CHEAP_PERCENTILE, EXPIRY_DAYS, cheapHedging, expiringHedges, type HedgeLike } from "./hedge-checks-rules";

/**
 * Hedge checks (Dec 2 2026): the weekday after-close job's replacement for
 * the retired stance watch. Plain rules, NO model call, in-app flags only
 * (never emailed; see notify-policy.ts):
 *   - a hedge on the books expires within three weeks (one flag per hedge);
 *   - 3-month implied volatility (VIX3M) is in the bottom fifth of its FULL
 *     history, about 16+ years (one flag a month). Our own saved option prices
 *     are only a few months deep, so they are context, never the yardstick.
 *
 * Redis: READS pm:hedges and pm:hedging-history; the long history comes from
 * getVolAnchor (the regenerable 24h cache pm:vol-anchor, rebuilt from Yahoo). WRITES the last-run
 * marker pm:agent-state:hedge-checks ({ at, date, expiring, cheap, raised };
 * overwritten each run, safe to nuke) and, for a new finding, one
 * pm:agent-flag:* through raiseFlag. A finding whose dedupeKey is already on
 * file in ANY status is not raised again. Never throws.
 */

const log = createLogger("Hedge-checks");
const WATCHER = "hedge-window";
export const HEDGE_CHECKS_STATE_KEY = "pm:agent-state:hedge-checks";
const etDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

export type HedgeChecksResult = { ok: boolean; date: string; expiring: number; cheap: boolean; raised: string[]; skipped?: string; error?: string };

function parse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function runHedgeChecks(): Promise<HedgeChecksResult> {
  const today = etDay();
  const base: HedgeChecksResult = { ok: false, date: today, expiring: 0, cheap: false, raised: [] };
  try {
    if (!isWatcherOn(WATCHER, await readAgentSettings())) return { ...base, ok: true, skipped: "switched off" };
    const redis = await getRedis();
    const hedgesRaw = parse<{ hedges?: HedgeLike[] } | HedgeLike[] | null>(await redis.get("pm:hedges"), null);
    const hedges = Array.isArray(hedgesRaw) ? hedgesRaw : Array.isArray(hedgesRaw?.hedges) ? hedgesRaw.hedges : [];
    const history = parse<{ snapshots?: Parameters<typeof cheapHedging>[1] } | null>(await redis.get("pm:hedging-history"), null);
    const anchor = await getVolAnchor(); // null on any failure: then no "cheap" finding

    const expiring = expiringHedges(hedges, today);
    const cheap = cheapHedging(anchor?.vix3m, history?.snapshots ?? []);
    const flags = await listFlags();
    const onFile = (k: string) => flags.some((f) => f.dedupeKey === k);
    const raised: string[] = [];

    for (const h of expiring) {
      const dedupeKey = `hedge-expiry-${h.id}`;
      if (onFile(dedupeKey)) continue;
      const what = [h.tenorLabel, h.strikePrice != null ? `strike $${h.strikePrice}` : null].filter(Boolean).join(", ");
      const flag = await raiseFlag({
        watcher: WATCHER,
        priority: "medium",
        dedupeKey,
        title: `A hedge expires in ${h.daysLeft} day${h.daysLeft === 1 ? "" : "s"} (${h.expiry})`,
        detail: `The hedge put on ${h.implementedAt}${what ? ` (${what})` : ""} expires on ${h.expiry}.`,
        suggestion: "Decide whether to let it run off, roll it or replace it. The Hedging page shows today's cost.",
        evidence: [{ label: `Rule: an active hedge within ${EXPIRY_DAYS} days of expiry` }],
      });
      raised.push(flag.id);
    }

    if (cheap) {
      const dedupeKey = `hedge-cheap-${today.slice(0, 7)}`;
      if (!onFile(dedupeKey)) {
        const flag = await raiseFlag({
          watcher: WATCHER,
          priority: "low",
          dedupeKey,
          title: `Hedging is unusually cheap: 3-month volatility is in the lowest ${cheap.percentile}% of ${cheap.years} years`,
          detail: `3-month implied volatility (VIX3M) is ${cheap.level}, lower than on ${100 - cheap.percentile}% of days in its ${cheap.years}-year history.${cheap.ourCost ? ` Our own latest price: a 3-month SPY put 5% out of the money costs ${cheap.ourCost.pct.toFixed(2)}% of exposure (prices from ${cheap.ourCost.asOf}).` : ""}`,
          suggestion: "If protection is wanted, this is a cheaper moment than usual. The Hedging page has the full table.",
          evidence: [{ label: `Rule: VIX3M at or below the ${CHEAP_PERCENTILE}th percentile of its full history` }],
        });
        raised.push(flag.id);
      }
    }

    const result: HedgeChecksResult = { ok: true, date: today, expiring: expiring.length, cheap: Boolean(cheap), raised };
    await redis.set(HEDGE_CHECKS_STATE_KEY, JSON.stringify({ at: new Date().toISOString(), ...result }));
    return result;
  } catch (e) {
    log.error("failed:", e);
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}
