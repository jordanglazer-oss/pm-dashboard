import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { getTodayET } from "@/app/lib/market-hours";
import { closeBefore, closeOn, closeOnOrBefore, dailyCloses } from "@/app/lib/historical-closes";
import {
  allowedBackdates, backdateIso, backdateProblem, cutPerformance, prevWeekday, reassertCut, seriesMissingDay, tradesAfter,
} from "@/app/lib/rebalance-backdate";
import { POST as updateDailyValue } from "@/app/api/update-daily-value/route";
import type { PimModelData, PimPerformanceData, PimPortfolioState } from "@/app/lib/pim-types";

/**
 * POST /api/rebalance-backdate — the server half of a Positioning rebalance
 * recorded as of an earlier day (one of the last 5 trading days). The page
 * still sizes and writes the trades through its usual save paths; this route
 * supplies that day's prices and moves recorded performance to match. Rules:
 * app/lib/rebalance-backdate.ts.
 *
 *   { mode: "check", groupId, asOf, symbols: [] }
 *     READ-ONLY. The close BEFORE asOf for each symbol (what the desk sized
 *     on), asOf's own close (a mutual fund's NAV that day), USD/CAD for both,
 *     and every reason the date cannot be used (later trades on file, no
 *     performance recorded for that day, a missing price).
 *
 *   { mode: "begin", groupId, asOf, allGroups?, confirm: "BACKDATE <asOf>" }
 *     Refuses on any problem. Otherwise saves the pre-images
 *       pm:pim-performance.pre-backdated-rebalance-<ts>
 *       pm:pim-positions.pre-backdated-rebalance-<ts>
 *       pm:pim-portfolio-state.pre-backdated-rebalance-<ts>
 *     and CUTS pm:pim-performance over at asOf: for the group's series (every
 *     group with allGroups, used when a switch changes every model) the asOf
 *     entry is pinned and later entries are dropped. Nothing else is written.
 *     Safe to abandon: the next daily refresh recomputes the dropped days.
 *
 *   { mode: "finish", groupId, asOf, stamp, allGroups?, expectSymbols?: [] }
 *     After the page has saved the trades: waits (≤ 12 s) for the group's
 *     model to hold expectSymbols (a switch's model save is asynchronous),
 *     re-asserts the cut-over from the pre-image (whatever a refresh in
 *     between did), then runs the daily performance job so every day after
 *     asOf is computed on the new holdings. Safe to call again.
 *
 * Writes ONLY pm:pim-performance (and the three stashes). Never the models,
 * positions, trade log or pm:stocks.
 */

const log = createLogger("Rebalance-backdate");
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const PERF = "pm:pim-performance";
const STASH = "pre-backdated-rebalance";

type Body = {
  mode?: "check" | "begin" | "finish";
  groupId?: string;
  asOf?: string;
  symbols?: string[];
  allGroups?: boolean;
  confirm?: string;
  stamp?: number;
  expectSymbols?: string[];
};

const norm = (s: string) => (s || "").trim().toUpperCase().replace(/-T$/, ".TO");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reasons the date cannot be used, from what is on file (no price fetch). */
async function recordProblems(groupId: string, asOf: string, allGroups: boolean) {
  const redis = await getRedis();
  const [stateRaw, perfRaw] = await Promise.all([redis.get("pm:pim-portfolio-state"), redis.get(PERF)]);
  const problems: string[] = [];
  let state: PimPortfolioState | null = null;
  try { state = stateRaw ? (JSON.parse(stateRaw) as PimPortfolioState) : null; } catch { problems.push("The trade log could not be read."); }
  const later = tradesAfter(state, groupId, asOf);
  if (later.length) {
    problems.push(`Trades are already on file after ${asOf} (${later.slice(0, 5).join("; ")}${later.length > 5 ? "; …" : ""}). A rebalance dated before them would re-base them: pick a later date.`);
  }
  let perf: PimPerformanceData | null = null;
  try { perf = perfRaw ? (JSON.parse(perfRaw) as PimPerformanceData) : null; } catch { problems.push("Recorded performance could not be read."); }
  const missing = seriesMissingDay(perf, groupId, asOf, allGroups);
  return { redis, problems, perf, perfRaw, missing };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Body;
    const groupId = (body.groupId || "").trim();
    const asOf = body.asOf || "";
    if (!groupId) return NextResponse.json({ error: "groupId required" }, { status: 400 });
    const today = getTodayET();
    const bad = backdateProblem(asOf, today);
    if (bad) return NextResponse.json({ error: bad, allowedDates: allowedBackdates(today) }, { status: 400 });
    const allGroups = body.allGroups === true;
    const scope = { groupId, allGroups };

    // ── check: read-only ──
    if (body.mode === "check" || !body.mode) {
      const { problems, missing } = await recordProblems(groupId, asOf, allGroups);
      if (missing.length) problems.push(`No performance is recorded for ${asOf} (${missing.slice(0, 4).join(", ")}${missing.length > 4 ? ", …" : ""}). If it was a market holiday pick another day; otherwise open Performance, press Refresh and try again.`);
      const symbols = [...new Set((Array.isArray(body.symbols) ? body.symbols : []).filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()))].slice(0, 120);
      const [fx, ...closes] = await Promise.all([dailyCloses("USDCAD=X"), ...symbols.map((s) => dailyCloses(s))]);
      const sizing: Record<string, number> = {};
      const sizingDates: Record<string, string> = {};
      const asOfClose: Record<string, number> = {};
      const unpriced: string[] = [];
      symbols.forEach((s, i) => {
        const before = closeBefore(closes[i], asOf);
        if (before && before.price > 0) { sizing[s] = before.price; sizingDates[s] = before.date; } else unpriced.push(s);
        const on = closeOn(closes[i], asOf);
        if (on && on > 0) asOfClose[s] = on;
      });
      const fxSizing = closeOnOrBefore(fx, prevWeekday(asOf));
      const fxAsOf = closeOnOrBefore(fx, asOf);
      if (!fxSizing || !fxAsOf) problems.push("No USD/CAD rate was found for that day or the day before. Try again in a minute.");
      return NextResponse.json({
        ok: problems.length === 0, asOf, iso: backdateIso(asOf), sizingDate: prevWeekday(asOf),
        sizing, sizingDates, asOfClose, unpriced, fxSizing, fxAsOf, problems, allowedDates: allowedBackdates(today),
      });
    }

    // ── begin: stash + cut performance over ──
    if (body.mode === "begin") {
      if (body.confirm !== `BACKDATE ${asOf}`) return NextResponse.json({ error: `confirm must be "BACKDATE ${asOf}"` }, { status: 400 });
      let { redis, problems, perfRaw, missing } = await recordProblems(groupId, asOf, allGroups);
      if (problems.length) return NextResponse.json({ error: "That date cannot be used. Nothing was written.", problems }, { status: 409 });
      if (missing.length) {
        // asOf must be on file, computed on the OLD holdings, before the cut.
        try { await updateDailyValue(); } catch (e) { log.warn("pre-cut performance refresh failed:", e); }
        ({ redis, problems, perfRaw, missing } = await recordProblems(groupId, asOf, allGroups));
        if (problems.length || missing.length) {
          return NextResponse.json({ error: `No performance is recorded for ${asOf} (${missing.slice(0, 4).join(", ")}). Nothing was written.`, problems }, { status: 409 });
        }
      }
      if (!perfRaw) return NextResponse.json({ error: "No performance data on file. Nothing was written." }, { status: 409 });
      const stamp = Date.now();
      const [posRaw, stateRaw] = await Promise.all([redis.get("pm:pim-positions"), redis.get("pm:pim-portfolio-state")]);
      await redis.set(`${PERF}.${STASH}-${stamp}`, perfRaw);
      if (posRaw) await redis.set(`pm:pim-positions.${STASH}-${stamp}`, posRaw);
      if (stateRaw) await redis.set(`pm:pim-portfolio-state.${STASH}-${stamp}`, stateRaw);
      const cut = cutPerformance(JSON.parse(perfRaw) as PimPerformanceData, asOf, scope);
      await redis.set(PERF, JSON.stringify({ ...cut.perf, lastUpdated: new Date().toISOString() }));
      log.info(`cut over ${groupId}${allGroups ? " (all groups)" : ""} at ${asOf}: ${cut.series} series, ${cut.anchored} pinned, ${cut.dropped} later entries dropped; stash ${stamp}`);
      return NextResponse.json({
        ok: true, asOf, stamp, series: cut.series, anchored: cut.anchored, dropped: cut.dropped,
        stashes: [`${PERF}.${STASH}-${stamp}`, `pm:pim-positions.${STASH}-${stamp}`, `pm:pim-portfolio-state.${STASH}-${stamp}`],
      });
    }

    // ── finish: re-assert the cut, recompute the later days ──
    if (body.mode === "finish") {
      const stamp = Number(body.stamp);
      if (!Number.isFinite(stamp) || stamp <= 0) return NextResponse.json({ error: "stamp required" }, { status: 400 });
      const redis = await getRedis();
      const preRaw = await redis.get(`${PERF}.${STASH}-${stamp}`);
      if (!preRaw) return NextResponse.json({ error: "The saved copy from the start of this rebalance was not found. Performance was not restated; open Performance and press Refresh." }, { status: 404 });

      // A switch saves the models asynchronously from the page. Computing the
      // later days before that save lands would price the old holdings.
      const expect = (Array.isArray(body.expectSymbols) ? body.expectSymbols : []).filter((s) => typeof s === "string" && s.trim()).map(norm);
      let modelsReady = expect.length === 0;
      for (let i = 0; i < 24 && !modelsReady; i++) {
        try {
          const raw = await redis.get("pm:pim-models");
          const g = raw ? (JSON.parse(raw) as PimModelData).groups.find((x) => x.id === groupId) : null;
          const held = new Set((g?.holdings ?? []).map((h) => norm(h.symbol)));
          modelsReady = expect.every((s) => held.has(s));
        } catch { /* try again */ }
        if (!modelsReady) await sleep(500);
      }

      const freshRaw = await redis.get(PERF);
      if (!freshRaw) return NextResponse.json({ error: "No performance data on file." }, { status: 409 });
      const next = reassertCut(JSON.parse(freshRaw) as PimPerformanceData, JSON.parse(preRaw) as PimPerformanceData, asOf, scope);
      await redis.set(PERF, JSON.stringify({ ...next, lastUpdated: new Date().toISOString() }));

      if (!modelsReady) {
        log.warn(`models did not show ${expect.join(", ")} within 12s; later days left for the next refresh`);
        return NextResponse.json({ ok: true, asOf, recomputed: false, note: "The model save had not arrived yet, so the days after the rebalance were left for the next performance refresh. Open Performance and press Refresh in a minute." });
      }
      let recomputed = true;
      try { await updateDailyValue(); } catch (e) { recomputed = false; log.warn("post-rebalance performance refresh failed:", e); }
      let through: string | null = null;
      try {
        const after = JSON.parse((await redis.get(PERF)) || "null") as PimPerformanceData | null;
        const mine = (after?.models ?? []).filter((m) => m.groupId === groupId);
        through = mine.map((m) => m.history[m.history.length - 1]?.date ?? "").sort()[0] || null;
      } catch { /* report without it */ }
      log.info(`back-dated rebalance ${groupId} as of ${asOf} finished: recomputed=${recomputed}, series through ${through}`);
      return NextResponse.json({ ok: true, asOf, recomputed, through });
    }

    return NextResponse.json({ error: "unknown mode" }, { status: 400 });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ error: "The back-dated rebalance step failed." }, { status: 500 });
  }
}
