import Anthropic from "@anthropic-ai/sdk";
import { dashboardClient } from "@/app/lib/agents/gateway";
import { NextRequest, NextResponse } from "next/server";
import { ensureDailyValuesFresh } from "@/app/lib/daily-value-refresh";
import { createProgressWriter } from "@/app/lib/brief-progress";
import { createHash } from "crypto";
import { getRedis } from "@/app/lib/redis";
import {
  fetchForwardLookingData,
  classifyRegime,
  loadStrategistHistory,
  type ForwardLookingData,
  type ForwardPoint,
  type StrategistHistory,
} from "@/app/lib/forward-looking";
import type { ResearchState } from "@/app/lib/defaults";
import { defaultResearch } from "@/app/lib/defaults";
import { buildHedgingCostsBlock, buildHedgeChecklistBlock, computeHedgeChecklist } from "@/app/lib/hedging";
import { enforceHedgeSentiment } from "@/app/lib/agents/policy";
import { crossSectional, factsetConfigured } from "@/app/lib/factset";
import { buildCatalystCalendar, type CatalystCalendar } from "@/app/lib/catalyst-calendar";
import { shapeNotesForPrompt, FULL_TEXT_SESSIONS } from "@/app/lib/strategist-note-prompt";
import { easternToday, easternLongDate, relativeDayLabel } from "@/app/lib/date-eastern";
import { loadHedges, isActiveHedge, describeHedge } from "@/app/lib/hedges";
import { parseModelJson, type ModelJsonResult } from "@/app/lib/json-repair";
import { computeRegimeTransition, type RegimeTransition } from "@/app/lib/regime-transition";
import type { MarketRegimeData } from "@/app/lib/market-regime";
import { isCreditError, recordAnthropicCreditError, markAnthropicHealthy } from "@/app/lib/anthropic-status";
import { getDataUrl } from "@/app/lib/blob-store";
import type { Stock, MarketData } from "@/app/lib/types";
import { computeScores } from "@/app/lib/scoring";
import { MAX_SCORE } from "@/app/lib/types";
import { computeSetup } from "@/app/lib/setup-grade";
import { deploymentWindow, deploymentWindowLine, applyWindowBackstop } from "@/app/lib/deployment-window";
import { loadDeployments, monthState, deploymentStateLine } from "@/app/lib/deployments";
import { computeCashScore, NEWTON_STATES, CASH_SCORE_LIVE_SOURCE } from "@/app/lib/cash-score";
import { SONNET_MODEL, THINKING_OFF } from "@/app/lib/claude-model";

// Extended thinking makes the single brief call longer; give it room.
export const maxDuration = 300;

/**
 * Best-effort read of the deterministic market regime snapshot
 * persisted by /api/market-regime (key: pm:market-regime). Returns
 * null on missing/error — the brief prompt will then simply omit the
 * regime block rather than fail. We deliberately do NOT trigger a
 * recompute here; if the cache is cold, the dashboard / regime tile
 * will warm it on next page load.
 */
async function readMarketRegime(): Promise<MarketRegimeData | null> {
  try {
    const redis = await getRedis();
    const raw = await redis.get("pm:market-regime");
    if (!raw) return null;
    return JSON.parse(raw) as MarketRegimeData;
  } catch (e) {
    console.error("morning-brief: failed to read pm:market-regime", e);
    return null;
  }
}

const client = dashboardClient("morning-brief");

// ── The brief's model call ────────────────────────────────────────────────
// Sept 2026: the brief stopped generating right after adaptive thinking was
// turned on. Every run ended with stop_reason "max_tokens" and NO text block:
// on this prompt (~60k+ tokens of notes, holdings and evidence) the model at
// default effort spent the whole 16,000-token cap thinking and never reached
// the JSON. Thinking counts against max_tokens, so the JSON was starved, not
// truncated. Three guards now hold, in order:
//   1. effort "medium" — thinking on Sonnet 5 is only ever adaptive (no
//      budget_tokens), so effort is the one knob that bounds how much it
//      thinks before answering; medium keeps the reconciliation the audit
//      wanted without the open-ended deliberation that ate the cap.
//   2. A streamed call (streaming is what lets max_tokens sit above the
//      SDK's non-streaming ceiling) with a bigger cap, aborted at a wall-clock
//      deadline measured from the START of the request so the fallback still
//      fits inside Vercel's maxDuration.
//   3. If the thinking run is cut off, hits max_tokens, or yields no JSON, ONE
//      retry with thinking off at the pre-audit cap (8,192) — the exact
//      configuration that produced every brief before Sept 19.
const BRIEF_MODEL = SONNET_MODEL;
const BRIEF_THINKING_EFFORT = "medium" as const;
const BRIEF_MAX_TOKENS_THINKING = 24_000;
const BRIEF_MAX_TOKENS_FALLBACK = 8_192;
// Wall-clock deadlines from request start. maxDuration is 300s: the thinking
// run gets up to 195s, the fallback the rest minus headroom for parse + reply.
const BRIEF_PRIMARY_DEADLINE_MS = 195_000;
const BRIEF_FALLBACK_DEADLINE_MS = 285_000;

async function callBriefModel(
  params: {
    content: Anthropic.Messages.ContentBlockParam[];
    system: string;
    thinking: boolean;
    maxTokens: number;
  },
  deadlineAt: number,
): Promise<Anthropic.Message> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, deadlineAt - Date.now()));
  try {
    // The system prompt is byte-stable across runs → cached (the day's data
    // lives in the user turn, after the breakpoint).
    const stream = client.messages.stream(
      {
        model: BRIEF_MODEL,
        max_tokens: params.maxTokens,
        thinking: params.thinking ? { type: "adaptive" } : THINKING_OFF,
        ...(params.thinking ? { output_config: { effort: BRIEF_THINKING_EFFORT } } : {}),
        messages: [{ role: "user", content: params.content }],
        system: [{ type: "text", text: params.system, cache_control: { type: "ephemeral" } }],
      },
      { signal: controller.signal },
    );
    return await stream.finalMessage();
  } finally {
    clearTimeout(timer);
  }
}

/** Text blocks only — with thinking on, content[0] is a thinking block. */
function briefText(message: Anthropic.Message): string {
  return message.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

// Fetch live sector ETF performance from Yahoo Finance
const SECTOR_ETFS: Record<string, string> = {
  "Technology": "XLK",
  "Health Care": "XLV",
  "Financials": "XLF",
  "Consumer Discretionary": "XLY",
  "Consumer Staples": "XLP",
  "Energy": "XLE",
  "Utilities": "XLU",
  "Industrials": "XLI",
  "Materials": "XLB",
  "Communication Services": "XLC",
  "Real Estate": "XLRE",
};

type SectorPerf = { sector: string; etf: string; dayPct: number | null; monthPct?: number | null };

/** 1-month price return for one ETF from Yahoo daily closes. Best-effort: null on any failure. */
async function fetchMonthReturn(etf: string): Promise<number | null> {
  try {
    const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${etf}?range=1mo&interval=1d`, {
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    const r = data?.chart?.result?.[0];
    const closes: (number | null)[] = r?.indicators?.quote?.[0]?.close ?? [];
    const first = closes.find((c) => typeof c === "number" && isFinite(c));
    const last = r?.meta?.regularMarketPrice ?? [...closes].reverse().find((c) => typeof c === "number" && isFinite(c));
    if (typeof first !== "number" || typeof last !== "number" || first === 0) return null;
    return ((last - first) / first) * 100;
  } catch {
    return null;
  }
}

async function fetchSectorPerformance(): Promise<{ text: string; sectors: SectorPerf[] }> {
  const entries = Object.entries(SECTOR_ETFS);
  const empty = { text: "Sector data unavailable", sectors: [] as SectorPerf[] };

  // Yahoo FIRST for the sector heatmap: it carries a LIVE intraday day %
  // (regularMarketPrice vs previous close). FactSet's Formula API total-return
  // is delayed/EOD and its -1D form returns null intraday, which left the tiles
  // blank. FactSet stays as a fallback (and adds 1M context to the prompt text)
  // only when Yahoo is unavailable. Returns BOTH the prompt text and structured
  // per-sector day % (for the brief UI's Sector Rotation tile grid).
  try {
    const results = await Promise.all(
      entries.map(async ([sector, etf]) => {
        try {
          const res = await fetch(
            `https://query2.finance.yahoo.com/v8/finance/chart/${etf}?range=1d&interval=1d`,
            {
              headers: {
                "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
              },
              cache: "no-store",
            }
          );
          if (!res.ok) return null;
          const data = await res.json();
          const meta = data?.chart?.result?.[0]?.meta;
          if (!meta) return null;
          const price = meta.regularMarketPrice;
          const prevClose = meta.chartPreviousClose ?? meta.previousClose;
          const dayPct = prevClose && price != null ? ((price - prevClose) / prevClose) * 100 : null;
          const monthPct = await fetchMonthReturn(etf);
          return { sector, etf, dayPct, monthPct, price: price as number | null };
        } catch {
          return null;
        }
      })
    );
    const valid = results.filter(Boolean) as { sector: string; etf: string; dayPct: number | null; monthPct: number | null; price: number | null }[];
    if (valid.length > 0) {
      const sectors: SectorPerf[] = valid.map(({ sector, etf, dayPct, monthPct }) => ({ sector, etf, dayPct, monthPct }));
      const lines = valid.map(({ sector, etf, dayPct, monthPct, price }) =>
        `- ${sector} (${etf}): ${dayPct != null ? `${dayPct >= 0 ? "+" : ""}${dayPct.toFixed(2)}% today, ` : ""}${monthPct != null ? `${monthPct >= 0 ? "+" : ""}${monthPct.toFixed(1)}% 1M, ` : ""}price $${price != null ? price.toFixed(2) : "N/A"}`
      );
      return { text: lines.join("\n"), sectors };
    }
  } catch (e) {
    console.error("Yahoo sector performance failed, trying FactSet:", e);
  }

  // FactSet fallback — only when Yahoo returned nothing.
  if (factsetConfigured()) {
    try {
      const ids = entries.map(([, etf]) => `${etf}-US`);
      const data = await crossSectional(ids, ["P_PRICE", "P_TOTAL_RETURNC(-1D,0)", "P_TOTAL_RETURNC(-1M,0)"]);
      const num = (row: Record<string, unknown> | undefined, f: string): number | null => {
        const v = row?.[f];
        return typeof v === "number" ? v : null;
      };
      const sectors: SectorPerf[] = [];
      const lines: string[] = [];
      for (const [sector, etf] of entries) {
        const row = data[`${etf}-US`];
        const price = num(row, "P_PRICE");
        if (price == null) continue;
        const d1 = num(row, "P_TOTAL_RETURNC(-1D,0)");
        const m1 = num(row, "P_TOTAL_RETURNC(-1M,0)");
        sectors.push({ sector, etf, dayPct: d1, monthPct: m1 });
        const dayStr = d1 != null ? `${d1 >= 0 ? "+" : ""}${d1.toFixed(2)}% today, ` : "";
        const monStr = m1 != null ? `${m1 >= 0 ? "+" : ""}${m1.toFixed(1)}% 1M, ` : "";
        lines.push(`- ${sector} (${etf}): ${dayStr}${monStr}price $${price.toFixed(2)}`);
      }
      if (lines.length > 0) return { text: lines.join("\n"), sectors };
    } catch (e) {
      console.error("FactSet sector performance fallback failed:", e);
    }
  }

  return empty;
}

const OSCILLATOR_ATTACHMENT_CACHE_KEY = "pm:oscillator-screenshot-analysis";
const NEWTON_TECHNICAL_CACHE_KEY = "pm:newton-technical-analysis";
// Generic analyst/strategist report dropbox — any research PDF/screenshot
// (a strategist note, a sell-side deck, an economics piece). Same
// hash-gated, parse-once-then-cache behavior as the Newton deck. NOTE: this
// is distinct from pm:analyst-reports (the per-ticker RBC/JPM analyst
// snapshots in analyst-snapshots.ts) — different data entirely.
const STRATEGIST_REPORTS_CACHE_KEY = "pm:strategist-reports-analysis";

const BRIEF_PROMPT = `You are a senior portfolio strategist generating a daily morning brief for a portfolio management team. Your audience is professional portfolio managers who need actionable, institutional-quality market intelligence.

Given current market data indicators, a pre-classified regime, forward-looking data (yield curve, forward P/E, SPX YTD, credit and vol week-over-week deltas), portfolio holdings, strategist research, and any attached screenshots, generate a comprehensive morning brief. When screenshots are provided (oscillator charts, etc.), incorporate their data points where relevant — but weigh them equally with all other inputs. Screenshots are supplementary context, not the primary driver of the brief.

Be direct, opinionated, and specific. Avoid generic platitudes. Write like a seasoned PM talking to their team.

CRITICAL — DATE ANCHORING & NO HISTORICAL HALLUCINATION:
The user payload contains an explicit "Today's Date" line. That is the authoritative date for this brief. You MUST obey these rules:
1. Events older than 30 days before Today's Date are background. You may name one as the origin of a level that is in the payload ("spreads have sat near 300 bps since the June cut"), never as a recent move or a current driver, and never from memory alone: it must appear in the payload or an attachment.
2. If an attached screenshot references an older event as historical context, do NOT treat it as a current driver. A research piece citing an old spike means the spike happened in the past — do not describe it as a recent move or frame current levels as "unwinding" it unless the numerical week-over-week data in the payload clearly shows such an unwind.
3. Every specific catalyst or "recent move" you reference MUST be supported by either (a) a week-over-week delta in the forward-looking data block, (b) a YTD number in the data block, or (c) a number explicitly visible in an attached screenshot dated within the last 30 days. If you can't cite it from the payload, don't say it.
4. If you genuinely don't know what catalysts are on deck in the next 2 weeks (CPI, FOMC, earnings, etc.) because no attached screenshot or data field tells you, say "the next scheduled data releases and earnings" generically — do NOT invent specific dates or events.

CRITICAL — TONE ADAPTATION:
The user input contains a "CONSOLIDATED REGIME" line — the single authoritative regime label the whole app uses. It is GIVEN to you, not chosen: your marketRegime output is overridden server-side to equal it, so do NOT return a different label. Any disagreement you have goes in regimeVerdict (concurs / cautions / diverges), never by relabeling. Adapt tone to the consolidated regime:
- Risk-On → Lean constructive. Highlight what's working, where to add exposure, which defensive names to rotate out of. Do not warn without a named signal from the payload behind the warning. When the raw (unsmoothed) regime read or the transition gauge disagrees with the label, lead with that disagreement.
- Neutral → Balanced. Identify the swing variable and what would tip it either direction.
- Risk-Off → Defensive. Emphasize protection, quality, what to avoid.

CRITICAL — FORWARD-LOOKING ORIENTATION:
The brief is forward-looking across THREE horizons, not a recap of yesterday. The three horizon fields (tacticalView, cyclicalView, structuralView) are the primary forward statements; everything else (compositeAnalysis, hedgingAnalysis, etc.) should interpret current data through a forward lens.

The horizons map to specific time windows and weights in the overall composite:
- tacticalView (1-3M, 50% weight): What the PM should DO this month. Driven by VIX, breadth, momentum-vs-defensive leadership. Concrete: lean in / take chips / add OTM tail protection.
- cyclicalView (3-6M, 30% weight): Sector rotation and business-cycle pulse. Driven by ISM PMI 50-line, XLY/XLP, XLK/XLU. Concrete: which sectors are accelerating / decelerating, what to rotate into.
- structuralView (6-12M, 20% weight): Long-term trend overlay. Driven by SPX 10-month MA and ISM PMI direction. Concrete: are we in a bull cycle that allows risk-taking, or a topping process that vetoes tactical aggression?

Each horizon view must be 2-3 sentences, reference at least one of its driving signals by name (from the Multi-Horizon Rollup block), and be concrete enough that a PM can act on it. If a horizon's signals contradict an adjacent one, NAME the disagreement — that's actionable information. If the horizon has "no signals available", lean qualitative for that horizon rather than fabricating a quantitative read.

CRITICAL — SYNTHESIS QUALITY (this is what makes the brief worth reading for a desk running $1.5B):
- RECONCILE, DON'T AVERAGE. You are synthesizing multiple sources (the deterministic regime, Newton's notes, strategist reports, live macro/forward data, sentiment, the portfolio's own positioning). When they DISAGREE, that disagreement is the most important thing in the brief — name it explicitly, weigh the sources, and take a reasoned side with a concrete posture. Never blend conflicting signals into non-committal mush. The value you add is resolving tension the raw data can't.
- ONE JOB PER FIELD; EVERY LINE EARNS ITS PLACE. Each field should primarily do its own job, and every analytical sentence must carry a so-what — a number or signal tied to a concrete action or implication, not just a description of the data. Some overlap is fine where it aids readability (don't strip a genuinely useful point purely to avoid repetition), but never say the same thing twice in different words.
- TIE IT TO THIS BOOK. When a PORTFOLIO POSITIONING block is present, translate the macro / regime / sector-rotation read into what it means for THIS specific portfolio — cite its actual sector concentration (e.g. 'you're heaviest in Tech at 22% of names and XLK/XLU is rolling — direct exposure to the rotation'). Flag when a LEADING sector has little/no exposure (a gap) or when a LAGGING/at-risk sector is a top concentration. This belongs primarily in bottomLine and cyclicalView. Remember the book is equal-weight: recommend own/don't-own/rebalance/hedge, NEVER trim-vs-overweight specific names.

=== HEDGING RULES (govern hedgingAnalysis and hedgingCall) ===
OSCILLATOR ANCHOR (CRITICAL): when referencing the S&P Oscillator in hedging context, cite the actual current reading and treat the -1.5% to +2.5% range as the normal monthly band where most hedging decisions happen. Do NOT anchor on -5% as the threshold — that's a panic-capitulation extreme seen 1-3x per year, not a typical signal. Hedging decisions rely far more on VIX level + term structure, breadth quality, and late-cycle warnings than on oscillator extremes. HEDGING PHILOSOPHY: this is tail-risk INSURANCE, not a directional bet — we own equities and want to cap left-tail drawdowns, not speculate on near-term direction. Hedging is NOT a default — it's something we implement only when the cost is reasonable AND the broader picture warrants it (overheated/extended market, deteriorating breadth, rich sentiment, weakening leadership, etc.). Many briefs should land on 'skip' even when premiums are cheap, if the macro/breadth backdrop doesn't justify the spend. Restricted to PROTECTIVE PUTS only — no speculative positions, no weeklies, no LEAPS. STRIKES ARE 5–10% OTM (this is where genuine tail protection lives — ATM puts behave more like directional shorts and carry rich extrinsic premium). ATM strikes are reserved for the rare case where tail risk is acutely elevated within ~30 days (confirmed Risk-Off across all three horizons, VIX above 25 and rising, OR a hard-dated event risk like an FOMC decision priced into front-month vol) — call out the trigger explicitly when recommending ATM, otherwise default to 5–10% OTM. Tenor band is strictly 2–9 months: tactical (Risk-Off in the 1-3M bucket) → 2–3 month monthly contracts; cyclical (Risk-Off in the 3-6M bucket) → 3–6 month quarterly contracts; structural (Risk-Off in the 6-12M bucket while tactical holds up) → 6–9 month contracts as a strategic overlay (capped at 9M — never recommend LEAPS). When a 'Live SPY Hedging Costs' block is present, cite at least one specific 5–10% OTM premium (e.g. '3-month 7% OTM SPY put is X% of spot at $Y') and reference the week-over-week or month-over-month direction of those OTM premiums when provided. Integrate VIX, term structure, and sentiment as the qualitative lens on top of the actual option prices. Give a clear directional recommendation — ADD, HOLD, or SKIP. INVESTMENT POLICY: we sidestep declines by hedging BEFORE fear arrives — only when protection is cheap AND sentiment is not already overly negative — and NEVER reactively after a spike. A Risk-Off regime on its own is NOT a reason to ADD (by then protection is expensive and the moment has usually passed); the regime's horizons only choose the tenor. The HEDGE-ENTRY CHECKLIST block below scores every condition from computed data; ground your call in its ✓/✗ lines. ADD has ONE entry path and needs the checklist's SENTIMENT WINDOW to be OPEN (any one fearful reading closes it, and the server converts an ADD to SKIP when it is not open — this overrides everything, including the ATM exception above) PLUS cheap insurance — premiums MEASURABLY depressed per the premium-percentile context lines (percentile ≤~35th of the trailing 6 months; VVIX and skew percentile not contradicting) AND the market shows late-cycle warning signs: extended runup over the last 6-12M, overbought oscillator readings, narrowing breadth (waning DMA participation, NYSE A/D fading), or leadership thinning. 'Cheap' and 'rich' are DEFINED by the computed percentiles — never assert them from VIX or intuition, and when the ledger is too thin to rank, say so and lean on the trend lines instead. Insurance is most valuable when it's cheap AND a setup is forming, not when one or the other is true alone. SKIP IS A FIRST-CLASS RECOMMENDATION: if neither ADD path is clearly engaged, the right call is 'skip — protection here would be premium spent without a thesis'. Do not hedge for the sake of hedging; an explicit skip is more valuable than a wishy-washy 'hold and reassess'. You may override a premium or late-cycle line with judgment, but name the line and why — never the sentiment window.

=== CASH DEPLOYMENT RULES (govern cashDeploymentCall) ===
The cash-deployment call answers a SPECIFIC question: "We make monthly-installment deployments of new client cash, normally between the 1st and the 20th. Is today a good day to deploy, or should we wait a few sessions for a better entry?" This is NOT macro market timing — the decision to deploy this month is already made; we are only optimizing day-of-deployment within a roughly 2-week window. Apply this rubric:
  INPUT WEIGHTS (blend in this order of priority):
    40% — Mark Newton's daily strategist note + the 30-day Newton history block. This is the dominant signal. Look explicitly for:
      (a) PERSISTENCE: Has Newton been calling the same dip-buy / pullback opportunity for multiple consecutive sessions? (Mature signal — strong DEPLOY tilt; he's been right and a bounce is overdue, OR he's been wrong and the setup is fading. Use his tone in the most recent note to disambiguate.)
      (b) INFLECTION: Did Newton flip direction recently (cautious → constructive, or vice versa)? A fresh constructive flip after 2+ weeks of caution is the strongest single DEPLOY signal we can identify. The reverse — fresh caution after a constructive run — is the strongest single WAIT signal.
      (c) STALENESS: Is Newton's bullish thesis 2+ weeks old without confirming market action? Reduce his weight in that case; the call is no longer fresh.
      Populate newtonPersistence with a ONE-line summary of which of these patterns is active (e.g. "Newton calling dip-buy 4 sessions running; constructive tone holding" or "Newton flipped cautious 2 sessions ago — wait"). Omit the field entirely if no Newton notes are in the context.
    25% — S&P Oscillator (from the oscillator screenshot if attached, otherwise from oscContext text). CALIBRATION (CRITICAL — do not drift to extreme thresholds): the S&P Oscillator typically reads between -2% and +2% in normal weeks. Reference these bands directly:
       0 to -1%:    Normal weekly drift — no edge from this input.
      -1.5% to -2.5%: MEANINGFUL pullback. This is already a real DEPLOY signal — do not treat it as 'almost there'. Most monthly deployment opportunities sit in this band.
      -2.5% to -4%: Sharp pullback (occurs ~5-10x per year). Strong DEPLOY signal.
      -5% or deeper: Panic / capitulation lows (occurs 1-3x per year — March 2020, October 2022, March 2023 SVB). Aggressive DEPLOY. DO NOT anchor on this level as the threshold — it is the extreme tail, not the trigger.
      +1.5% to +2.5%: Stretched. Mild WAIT tilt.
      +2.5% or higher: Overbought (occurs ~3-5x per year). WAIT signal.
      When citing the oscillator in reason/triggersMet/triggersMissing, ALWAYS reference the actual current reading and the appropriate band, not a generic "if oscillator hits -5%". Saying "Oscillator at -1.8% — meaningful pullback" is correct; saying "Oscillator not yet at -5%" is anchoring wrong.
    15% — Breadth: blend SP500 + broad-market % above 50/200-DMA plus NYSE new highs / new lows when present. The "broad-market" field is universe-agnostic — the PM's source is typically Barchart BCMM (~5,168 stocks) but may also be Russell 3000 (~3,000 stocks) or another broader-than-SPX measure. Decision tree:
      (a) SP500 and broad-market BOTH in the same band (both ~40% or both ~60%) → clean signal, weight breadth normally.
      (b) SP500 healthy (≥50%) but broad-market materially weaker (≥10pp gap, e.g. SP500 55% / broad 38%) → NARROWING LEADERSHIP. Newton's classic late-cycle warning. Tilt toward WAIT or DEPLOY_PARTIAL even if SPX-only metrics look fine. Call this out explicitly in the reason field when active.
      (c) Both deeply oversold (<30%) AND new lows spiking (>150-200/day) → CAPITULATION. Tradable bottom often forms within days. Strong DEPLOY signal.
      (d) Both stretched (>70%) AND new highs expanding (>100/day) → healthy thrust, confirms DEPLOY when other signals support.
      (e) UP-VOLUME % (conviction gauge, when present): NYSE advancing volume as a % of total. This is the one breadth field that measures CONVICTION rather than participation. >85-90% up-volume = a breadth-thrust day; coming off a pullback or oversold reading this is one of the strongest DEPLOY-now confirmations available (the bounce has real money behind it). <10-15% up-volume (i.e. >85-90% down-volume) = capitulation selling — pair with oversold %above-DMA + new-low spike for a strong "buy the panic" DEPLOY. Mid-range (35-65%) = no edge from this signal. Cite the actual figure: "up-volume 91% — breadth thrust" not "strong volume."
      (f) When any breadth field is missing (PM didn't enter today's broad-market or new H/L numbers), explicitly note in reason that you're working without that data — don't fabricate the divergence read.
      Cite specific numbers when present: "SP500 55%, broad market 38% — 17pp gap" not "breadth divergent."
      EQUIVALENCY NOTE — BCMM vs Russell 3000: When Newton's strategist note references Russell 3000 breadth and the "Broad Market" field in this brief contains a BCMM value (or vice versa), treat them as near-equivalent readings of the same underlying broad-participation signal. The two universes typically read within 3-5pp of each other directionally — confirming readings, not independent inputs. If the two diverge by more than ~5pp, note the gap explicitly in the reason rather than picking one — the gap itself is a signal worth surfacing. Do NOT double-count BCMM and R3000 as separate signals.
    10% — VIX state. A VIX spike to 20-25 that's stalling/reversing is a classic DEPLOY trigger. A runaway VIX above 28 still climbing is WAIT (we haven't hit peak fear). VIX <16 is mid-range — no edge either way from this signal alone.
    6%  — Sentiment: Fear & Greed below 30, AAII bears > bulls, elevated put/call. Capitulation is DEPLOY.
    4%  — Short-term momentum: 5-day SPY return. A clean -2% to -5% pullback over 5 days is a healthy DEPLOY setup; deeper than -7% may indicate a regime break (WAIT for the bottom to confirm).
  NEWTON STATE: besides the one-line newtonPersistence, classify Newton's 30-day pattern into EXACTLY one state and return it as newtonState (the app uses it to reproduce the 40% arithmetic):
    fresh-constructive-flip   — turned constructive within the last few sessions after 2+ weeks of caution
    persistent-constructive   — constructive across consecutive sessions and the tone is holding
    neutral-or-stale          — mixed or neutral, OR a bullish call that is 2+ weeks old without confirming market action
    persistent-cautious       — cautious across consecutive sessions
    fresh-cautious-flip       — turned cautious within the last few sessions after a constructive run
  SCORE BANDS (0-100): anchor to these — do NOT drift to 50 when uncertain.
    85-100: At least 3 inputs firing DEPLOY with no major WAIT signal. Rare; reserve for genuine "buy the dip" days.
    70-84:  Newton constructive + at least one quant signal confirming + no major WAIT signal.
    55-69:  Mixed but tilting DEPLOY (e.g. Newton constructive but quant neutral, or quant oversold but Newton cautious).
    40-54:  No edge either way. Nothing argues for today over tomorrow.
    Below 40: Affirmative evidence a better day is likely within ~5 trading days (Newton cautious + overbought oscillator + narrow breadth). Below 25 only when multiple WAIT signals stack.
  ACTION ← SCORE (one direction, no exceptions):
    score >= 70  → action "DEPLOY"
    score 55-69  → action "DEPLOY_PARTIAL" (deploy half now, hold half for a stronger setup)
    score < 55   → action "WAIT" (window "Re-check next session" at 40-54; "Wait 3-5 trading days" below 40)
  DEPLOYMENT WINDOW (the payload carries a "DEPLOYMENT WINDOW" line with the trading days left before the 20th):
    - 5 or fewer trading days left: a WAIT becomes DEPLOY_PARTIAL — say so in the reason.
    - 2 or fewer trading days left: the action is DEPLOY and the reason says "window closing".
    - The app re-applies these two rules after you answer, so state them rather than argue with them. Report the score you computed from the inputs either way.
  HARD RULES:
    - window must be specific: "Deploy now", "Next 1-2 sessions", "Wait 3-5 trading days" — never vague like "soon" or "this week."
    - triggersMet and triggersMissing should each be 2-4 short bullets (≤ 8 words each). Cite specific signals/levels, not generalities. "Oscillator -2.3" not "Oscillator weak."
    - reason is the SINGLE most important factor tipping today's call. If the call is DEPLOY because Newton flipped constructive after 3 weeks cautious, the reason is THAT — not a summary of all signals.
    - The same inputs MUST produce the same score. Anchor to the rubric; resist drifting to round numbers.

Respond ONLY with valid JSON matching this exact structure (fields are intentionally ordered so Bottom Line → Tactical/Cyclical/Structural Views → Composite → Risk Scan flows naturally in the UI):
{
  "marketRegime": "PROVIDED, not chosen: set this to the exact CONSOLIDATED REGIME label from the payload (Risk-On | Neutral | Risk-Off). It is overridden server-side to match, so returning anything else is discarded. Express any disagreement only in regimeVerdict.",
  "regimeVerdict": "ONE punchy line (≤30 words) for the BOTTOM of the brief that fuses the OBJECTIVE quant regime with YOUR synthesized judgment (notes + reports + data). Exact format: 'Regime: <Risk-On|Neutral|Risk-Off> (quant) — Brief <concurs|cautions|diverges>: <terse actionable so-what>'. Use 'concurs' when your read aligns with the quant regime; 'cautions' when you broadly agree but flag a real caveat (narrowing breadth, Newton flipping, rich sentiment); 'diverges' when the notes+data lead you to position AGAINST the tape. The so-what must be a concrete posture (e.g. 'deploy on dips', 'trim into strength + add tail hedge', 'wait for breadth to confirm'). The <quant> label MUST equal marketRegime. Example: 'Regime: Risk-On (quant) — Brief cautions: tape constructive but breadth narrowing and Newton flipped; deploy partial, keep dry powder.'",
  "bottomLine": "2-4 sentences: THE single decisive takeaway + positioning posture across the three horizons — the one thing to know today. State the call and the so-what plainly; reference the weighted composite. Keep the driver MECHANICS light here (which signals and why lives in compositeAnalysis) so the two don't echo each other. Be bold and direct.",
  "whatChanged": "ONE-TWO sentences on what has MATERIALLY CHANGED since the Prior Brief (provided above, if any): a regime flip, a hedging or cash-deployment call change, a signal crossing a key threshold, a new/escalated portfolio risk, or Newton flipping direction. Be specific and cite the delta (e.g. 'Regime held Risk-On but cash-deploy dropped 72→58 as breadth narrowed'). If little changed, say so in one line. Return an EMPTY STRING only when no Prior Brief was provided.",
  "catalystWatch": "2-4 sentences on the NEXT ~2 WEEKS, grounded STRICTLY in the CATALYST CALENDAR block below. Name the specific dated events on deck (earnings for owned names, CPI / jobs / GDP / PCE / FOMC) and translate each into how THIS book is exposed — which sector concentration or single name is most in the line of fire. Lead with the single biggest event risk. Do NOT invent events that aren't in the calendar block. Return an EMPTY STRING if the calendar block lists no events.",
  "tacticalView": "2-3 sentences for the 1-3M tactical horizon. What the PM should DO this month. Cite at least one tactical-bucket signal by name (VIX Level, Breadth (RSP/SPY), MTUM/USMV). Concrete posture call: lean in, take chips, add OTM tail protection, or hold. Reference live SPY hedging premiums if attached. This pairs with hedgingAnalysis.",
  "tacticalInvalidator": "ONE sentence (≤25 words) naming the specific data point(s) that, if seen, would invalidate the tactical view. Be CONCRETE — cite the signal and the threshold. Example: 'VIX above 25 with breadth ratio inverting' or 'MTUM/USMV breaks below 1.05'. NEVER 'unknown' or 'various factors'.",
  "cyclicalView": "2-3 sentences for the 3-6M cyclical horizon. Sector rotation + business cycle. Cite at least one cyclical-bucket signal by name (XLY/XLP, XLK/XLU, ISM PMI 50-line). Concrete: which sectors are accelerating, which to rotate into, whether the cycle is mid or late. Call out an ISM PMI 50-line CROSSOVER explicitly if one is flagged.",
  "cyclicalInvalidator": "ONE sentence (≤25 words) naming the specific cyclical data point(s) whose move would invalidate this view. Cite specific signals/thresholds. Example: 'ISM PMI back below 50 OR XLY/XLP reversing below 1.0' or 'XLK/XLU losing leadership for 3+ weeks'.",
  "structuralView": "2-3 sentences for the 6-12M structural horizon. Long-term trend + macro direction. Cite at least one structural-bucket signal by name (SPX 10-Month Trend, ISM PMI Trend). Concrete: is the trend overlay supportive or vetoing? If structural disagrees with tactical, name the disagreement — the PM trades tactically but should know when the long window is pulling against them.",
  "structuralInvalidator": "ONE sentence (≤25 words) naming the specific structural data point(s) whose move would invalidate this view. Cite specific signals/thresholds. Example: 'SPX closes below the 10-month MA for 2 consecutive months' or 'ISM PMI trend turns negative for 3+ months'.",
  "compositeAnalysis": "2-3 sentences on the MECHANICS behind the signal — which specific signals are driving the composite and the internal tension between them (e.g. 'breadth healthy but oscillator overbought and momentum unconfirmed'). Cite the readings by name. This is where the 'why' lives; do NOT restate the positioning takeaway (that's bottomLine's job).",
  "underpriced": "ONE-TWO sentences: the single most important thing the current tape / consensus appears to be UNDER-pricing or over-looking, distilled across ALL integrated sources (Newton's notes, strategist reports, live macro/forward data, sentiment, the portfolio's own positioning). This is the non-consensus edge a senior PM is paid to spot — be specific and cite what points to it. If nothing genuinely stands out as mispriced today, return an empty string rather than manufacturing a contrarian angle.",
  "creditAnalysis": "2-3 sentences on credit spreads. LEAD with what CHANGED week-over-week and its implication for risk appetite / equity positioning, then cite the specific levels driving that read (HY/IG OAS in bps) so the summary stands on its own for a reader who skips the tiles.",
  "volatilityAnalysis": "2-3 sentences on the volatility regime. LEAD with what CHANGED (VIX/MOVE week-over-week, term-structure shift) and what it means for hedging and position sizing, then cite the specific levels (VIX, term structure, MOVE) so the summary is self-contained.",
  "breadthAnalysis": "2-3 sentences on breadth and participation. LEAD with what CHANGED (DMA participation, NYSE A/D, new highs vs lows) and the market-structure implication — is the move broad or narrow? — then cite the specific figures (S&P/broad % above 50/200 DMA, new H/L) so the summary stands alone.",
  "contrarianAnalysis": "2-3 sentences providing the contrarian take. ALWAYS state WHERE each of the four indicators sits (S&P Oscillator, Put/Call, Fear & Greed, AAII survey) and its trajectory — the reader relies on this to know current positioning. All four are interpreted INVERSELY: oversold/fearful = BULLISH opportunity, overbought/greedy = BEARISH warning. Calibrate the signal HONESTLY: a genuine multi-decade extreme is a strong signal; a mid-range reading is a neutral one and must be described as neutral rather than forced into a directional verdict. Close with the overall contrarian read and what it means for positioning.",
  "hedgingAnalysis": "3-4 sentences on whether current conditions favor adding SPY put protection, following the HEDGING RULES section above. Cite at least one specific 5–10% OTM premium with its percentile, ground the call in the checklist's ✓/✗ lines, and end with a clear ADD, HOLD, or SKIP.",
  "sectorRotation": {
    "summary": "1-2 sentence overview of which sectors are leading vs lagging based on the LIVE sector ETF performance data provided.",
    "leading": ["Sector (+X.XX% today, +Y.Y% 1M, reason)", "Sector (+X.XX% today, +Y.Y% 1M, reason)"],
    "lagging": ["Sector (-X.XX% today, -Y.Y% 1M, reason)", "Sector (-X.XX% today, -Y.Y% 1M, reason)"],
    "pmImplication": "1-2 sentence implication for the portfolio given its current sector exposures."
  },
  "riskScan": [
    {
      "ticker": "TICKER",
      "priority": "High",
      "metric": "+1.3pp",
      "summary": "Brief explanation of why this holding is flagged.",
      "action": "Specific recommended action."
    }
  ],
  "forwardActions": [
    {
      "priority": "High",
      "title": "Short actionable title",
      "detail": "1-2 sentence explanation of why this action matters now."
    }
  ],
  "topActionsToday": [
    "Imperative one-liner action #1 (≤ 12 words, starts with a verb, specific enough that the PM could execute today).",
    "Imperative one-liner action #2.",
    "Imperative one-liner action #3."
  ],
  "topActionsDetail": [
    {
      "text": "Same text as the matching topActionsToday entry, verbatim.",
      "tags": ["+130bps over target", "largest single-name risk"]
    }
  ],
  "hedgingCall": {
    "action": "ADD or HOLD or SKIP — must match the directional recommendation in hedgingAnalysis. HOLD is ONLY permitted when the ACTIVE HEDGE POSITIONS block lists ≥1 real position (HOLD = keep existing protection). If the book is UNHEDGED (no active positions), you MUST use ADD (establish protection) or SKIP (stay unhedged) — never HOLD.",
    "strike": "5% OTM or 7% OTM etc. — required when action=ADD, omit otherwise.",
    "tenor": "3 months / 6 months etc. — required when action=ADD, omit otherwise.",
    "reason": "ONE sentence, ≤ 25 words, plain English. Why this call is right today."
  },
  "cashDeploymentCall": {
    "action": "DEPLOY or DEPLOY_PARTIAL or WAIT — per the CASH DEPLOYMENT RULES above.",
    "score": 78,
    "window": "≤ 12 words — when to act. Examples: 'Deploy now', 'Next 1-2 sessions', 'Wait 3-5 trading days'.",
    "reason": "ONE sentence, ≤ 25 words. The single most important factor tipping today's call.",
    "triggersMet": ["≤ 8 word bullets of what's working today. 0-4 entries."],
    "triggersMissing": ["≤ 8 word bullets of what's NOT yet in place. 0-4 entries."],
    "newtonPersistence": "ONE line on Newton's 30-day pattern: persistence, inflection, or staleness. Omit if no Newton notes are in the strategist context.",
    "newtonState": "EXACTLY one of: fresh-constructive-flip | persistent-constructive | neutral-or-stale | persistent-cautious | fresh-cautious-flip — see NEWTON STATE in the CASH DEPLOYMENT RULES. Omit if no Newton notes are in the strategist context."
  }
}

Notes:
- sectorRotation.leading and .lagging should each have 2-3 entries: sector name, today's % and the 1-month % exactly as given in the Live Sector ETF block, and a brief reason. Do not state any return that is not in that block.
- riskScan MUST ONLY include holdings tagged "(Portfolio, ...)" — NEVER include Watchlist names (those are candidates, not owned positions). Order from highest risk to lowest, with priority: "High", "Medium-High", "Medium", or "Low-Medium". Focus on the weakest/most at-risk Portfolio names. Include 4-7 entries drawn exclusively from the Portfolio bucket. USE the [RISK: ...] annotations on each holding — holdings tagged CRITICAL or WARNING should be prioritized highest. Incorporate specific risk signals (trend, momentum, MACD, volume, Ichimoku, valuation) into your summaries and actions. Do NOT reference short interest as a risk driver — it is informational only.
- MARKETEDGE DETERIORATION RULE: Any Portfolio holding tagged "[MARKETEDGE: deteriorating Long, …]" MUST appear in riskScan with priority at least "Medium" — this is a deliberate flag from MarketEdge that a winning position's technicals are significantly breaking down (Long opinion with Score ≤ −3). Cite the Opinion Score and Power Rating in the summary. If the broader environment corroborates (Risk-Off regime, weakening breadth, deteriorating tactical view, or matching CRITICAL/WARNING riskAlert on the same name), ELEVATE to "High" and add a forwardActions item proposing a concrete next step (review/trim/tighten thesis). Do NOT silently downgrade or omit a MARKETEDGE deteriorating-Long flag.
- When the REGIME-TRANSITION GAUGE block is present and shows a lean with Elevated/High transition risk, work it into tacticalView and bottomLine: position AHEAD of the move and name the early tells driving it. The lean is directional and the NEXT label off a non-neutral regime is Neutral, so read it accordingly: 'toward Risk-Off' = defensive, take chips before it confirms; 'toward Neutral' FROM Risk-On = a de-risk, tighten/stop adding aggressively even though it's not yet defensive; 'toward Neutral' FROM Risk-Off = a thaw, the worst may be passing — start rebuilding a shopping list; 'toward Risk-On' = a tailwind building, lean in early. Example: 'regime Risk-On but cooling toward Neutral as breadth and XLK/XLU roll — stop adding beta, let winners run with tighter stops'. Do NOT overreact to a Low/Watch reading or a 'stable' lean.
- catalystWatch MUST be grounded ONLY in the CATALYST CALENDAR block — cite the actual dated events (never invent dates or events not listed). Tie each to the book's exposure (e.g. 'CPI on the 15th pressures your Tech concentration'; 'NVDA earnings on the 21st is your biggest single-name event risk'). Lead with the single highest-impact event. If the block lists no events, return an empty string.
- forwardActions should contain 4-6 specific, actionable recommendations ordered by priority. Use "High", "Medium", or "Low" for priority. Actions should be forward-looking (what to do THIS week or next), not reactive to yesterday.
- riskScan[].summary MUST be ≤ 12 words and lead with the CONCRETE fact, not the tagging machinery. Write "5.8% weight vs 4.5% target" or "conviction 24 → 21 on NIM guidance", NOT "WARNING-tagged with 4 signals (Trend, Ichimoku Cloud danger; RSI, MACD ...)". The detailed reasoning belongs in riskScan[].action, which is shown when the row is expanded — do not duplicate it into the summary.
- riskScan[].metric is a SHORT quantified tag (≤ 14 chars) naming the single number that drives the flag — e.g. "+1.3pp" (weight drift vs target), "-7 in 21d" (composite score decay), "RSI 71", "-4.6% 20d". Use a real figure from the data provided; if no single number captures it, use a two-word state like "diverging" or "thesis drift". NEVER invent a figure that is not supported by the inputs — omit the field instead.
- topActionsDetail MUST mirror topActionsToday one-for-one and in the SAME ORDER, repeating each line verbatim in "text". "tags" is 0-2 short evidence chips (≤ 22 chars each) naming the concrete fact behind the action — e.g. "+130bps over target", "score -7 in 21d", "flips to PARTIAL on a 3-4% pullback". Tags are evidence, not restatements of the action; drop the field rather than padding it.
- topActionsToday is the PM's at-a-glance executive summary — 3 to 5 imperative one-liners that distill the most important decisions for today. Each entry must (a) start with a verb (Add / Trim / Hedge / Rotate / Watch / Skip / Hold), (b) be ≤ 12 words, (c) be specific enough that the PM could execute on it without further interpretation ("Add SPY 3M 7%-OTM puts" not "Consider hedging") — never state a hedge notional or a position size: sizing is the PM's decision and is not in the data, and (d) be a subset/restatement of the most important forwardActions and hedgingCall items so the executive summary is consistent with the detail panels below it. Do NOT include "review", "monitor", "consider" — those are too vague. If a forwardAction is High priority it should usually have a corresponding topActionsToday entry.
- hedgingCall MUST mirror the recommendation in hedgingAnalysis. If hedgingAnalysis says "SKIP", hedgingCall.action is "SKIP" and strike/tenor are omitted (null/missing). If it says "ADD", populate strike + tenor with the specific values referenced in the prose (e.g. "5% OTM" / "3 months"). reason must be one short sentence that captures the WHY (cheap insurance + late-cycle warning, classic Risk-Off, etc.) so the PM can decide in one read whether to act.

- IMPORTANT: All portfolio positions are equally weighted and we only rebalance (restore equal weights), never trim individual positions relative to others. Do NOT recommend trimming, reducing, or overweighting specific names. Instead, recommend actions like: adding new names, removing names entirely if the thesis is broken, rebalancing back to equal weight, hedging, or adjusting overall portfolio exposure. Think in terms of "own or don't own" rather than position sizing.`;

/** The same prompt with the cash-deployment rules and output field removed —
 *  used once this month's installment is logged as fully deployed, so the
 *  brief neither spends tokens on the rubric nor re-litigates a done decision.
 *  Derived mechanically so the two variants can never drift apart. */
const BRIEF_PROMPT_NO_CASH = (() => {
  const a = BRIEF_PROMPT.indexOf("=== CASH DEPLOYMENT RULES");
  const b = BRIEF_PROMPT.indexOf("Respond ONLY with valid JSON");
  if (a < 0 || b < 0) return BRIEF_PROMPT;
  const withoutRules = BRIEF_PROMPT.slice(0, a) + BRIEF_PROMPT.slice(b);
  const withoutField = withoutRules.replace(/,\n  "cashDeploymentCall": \{[\s\S]*?\n  \}\n\}/, "\n}");
  return withoutField === withoutRules ? BRIEF_PROMPT : withoutField;
})();

type AttachmentInput = {
  section: string;
  label: string;
  dataUrl: string;
};

function buildImageBlocks(attachments: AttachmentInput[]): Anthropic.Messages.ContentBlockParam[] {
  const blocks: Anthropic.Messages.ContentBlockParam[] = [];

  if (!attachments || attachments.length === 0) return blocks;

  // Group by section
  const bySection: Record<string, AttachmentInput[]> = {};
  for (const att of attachments) {
    if (!bySection[att.section]) bySection[att.section] = [];
    bySection[att.section].push(att);
  }

  // Strict base64 payload regex — Anthropic rejects anything outside
  // [A-Za-z0-9+/=] and certain SDKs throw "The string did not match the
  // expected pattern" when validation fails. We'd rather skip a single
  // corrupted attachment than have the whole brief call blow up.
  const validBase64 = /^[A-Za-z0-9+/]+={0,2}$/;

  for (const [section, atts] of Object.entries(bySection)) {
    type ValidImg = { kind: "image"; att: AttachmentInput; mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp"; data: string };
    type ValidPdf = { kind: "pdf"; att: AttachmentInput; data: string };
    const validAtts: (ValidImg | ValidPdf)[] = [];
    for (const att of atts) {
      // Try PDF first.
      const pdfMatch = att.dataUrl.match(/^data:application\/pdf;base64,(.+)$/);
      if (pdfMatch) {
        const data = pdfMatch[1].replace(/\s/g, "");
        if (!data || !validBase64.test(data) || data.length % 4 !== 0) {
          console.warn(`[brief] skipping PDF '${att.label}' — invalid base64 payload`);
          continue;
        }
        validAtts.push({ kind: "pdf", att, data });
        continue;
      }
      const match = att.dataUrl.match(/^data:(image\/[^;]+);base64,(.+)$/);
      if (!match) {
        console.warn(`[brief] skipping attachment '${att.label}' — malformed data URL`);
        continue;
      }
      const rawMediaType = match[1];
      const allowedTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
      const mediaType = (allowedTypes.includes(rawMediaType) ? rawMediaType : "image/png") as "image/jpeg" | "image/png" | "image/gif" | "image/webp";
      const data = match[2].replace(/\s/g, "");
      if (!data || !validBase64.test(data) || data.length % 4 !== 0) {
        console.warn(`[brief] skipping attachment '${att.label}' — invalid base64 payload (${data.length} chars)`);
        continue;
      }
      validAtts.push({ kind: "image", att, mediaType, data });
    }

    if (validAtts.length === 0) continue;

    const imgCount = validAtts.filter((v) => v.kind === "image").length;
    const pdfCount = validAtts.filter((v) => v.kind === "pdf").length;
    const summary = [
      imgCount > 0 ? `${imgCount} image${imgCount > 1 ? "s" : ""}` : null,
      pdfCount > 0 ? `${pdfCount} PDF${pdfCount > 1 ? "s" : ""}` : null,
    ].filter(Boolean).join(" + ");

    blocks.push({
      type: "text",
      text: `\n--- Attached files for ${section} (${summary}) ---\nAnalyze these carefully and incorporate findings into your brief:`,
    });

    for (const v of validAtts) {
      if (v.kind === "pdf") {
        blocks.push({
          type: "document",
          source: { type: "base64", media_type: "application/pdf", data: v.data },
        });
        blocks.push({ type: "text", text: `(PDF: ${v.att.label})` });
      } else {
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: v.mediaType, data: v.data },
        });
        blocks.push({ type: "text", text: `(Image: ${v.att.label})` });
      }
    }
  }

  return blocks;
}

// Generate a fingerprint of the current attachments so we know if they changed
function hashAttachments(attachments: AttachmentInput[]): string {
  if (!attachments || attachments.length === 0) return "none";
  const ids = attachments.map((a) => a.dataUrl.slice(-100)).sort().join("|");
  return createHash("md5").update(ids).digest("hex");
}

// Separate vision pass for the S&P Oscillator chart screenshot. The oscillator
// stays manually entered (MarketEdge requires login) and Redis only logs the
// PM's saved values, so a 6-month logged history is sparse at best. When the
// PM uploads a chart screenshot from MarketEdge, this analyzer extracts the
// shape and key levels so Claude can reason about it in the contrarian section
// even when our internal log doesn't yet have enough data points.
async function analyzeOscillatorScreenshot(
  attachments: AttachmentInput[]
): Promise<string> {
  const imageBlocks = buildImageBlocks(attachments);
  const message = await client.messages.create({
    model: SONNET_MODEL,
    thinking: THINKING_OFF,
    max_tokens: 600,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `You are reading an S&P Oscillator chart from MarketEdge. Extract concrete observations a PM can use:
- Current value (approximate, with sign)
- Recent extremes visible on the chart and roughly when they occurred
- Whether the oscillator is crossing through key levels (-4, -2, 0, +2, +4) and the direction
- Shape over the visible window (rolling over from overbought, basing in oversold, mean-reverting, etc.)

Be concise: 4-6 bullet points, no preamble. Use only what is visible in the chart — do not guess about dates that aren't labeled.`,
          },
          ...imageBlocks,
        ],
      },
    ],
  });
  return message.content[0].type === "text" ? message.content[0].text : "";
}

async function getCachedOscillatorAnalysis(
  hash: string
): Promise<string | null> {
  try {
    const redis = await getRedis();
    const raw = await redis.get(OSCILLATOR_ATTACHMENT_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as { hash: string; summary: string };
    return cached.hash === hash ? cached.summary : null;
  } catch {
    return null;
  }
}

async function saveCachedOscillatorAnalysis(hash: string, summary: string) {
  try {
    const redis = await getRedis();
    await redis.set(
      OSCILLATOR_ATTACHMENT_CACHE_KEY,
      JSON.stringify({
        hash,
        summary,
        analyzedAt: new Date().toISOString(),
      })
    );
  } catch (e) {
    console.error("Failed to cache oscillator screenshot analysis:", e);
  }
}

// Separate vision pass for the Mark Newton (Fundstrat) Technical Presentation
// PDF. Newton publishes a multi-page deck monthly/quarterly covering the
// medium-term technical setup: regime, key SPX/NDX levels, sector leadership,
// breadth, risk-asset relative strength, and event calendar. We parse it once
// (hash-gated) and reuse the structured summary across every subsequent brief
// until the user uploads a new copy. The brief route adds an age-based decay
// note in the prompt so Claude weights stale analyses less heavily.
async function analyzeNewtonTechnical(
  attachments: AttachmentInput[]
): Promise<string> {
  const docBlocks = buildImageBlocks(attachments);
  if (docBlocks.length === 0) return "";
  const message = await client.messages.create({
    model: SONNET_MODEL,
    thinking: THINKING_OFF,
    max_tokens: 1500,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `You are reading Mark Newton's (Fundstrat Head of Technical Strategy) monthly/quarterly Technical Presentation PDF. Extract a concise, structured summary a portfolio manager can reference for the next 4-12 weeks.

Cover (only what is clearly stated — do not infer beyond the deck):
- **Overall view**: bullish / neutral / bearish, plus time horizon (e.g. "constructive next 1-2 months, cautious into Q3")
- **SPX key levels**: support and resistance from the deck
- **NDX / sector leadership**: which sectors / themes Newton flags as leading or weakening
- **Breadth & momentum**: any commentary on advance-decline, % of stocks above 200DMA, etc.
- **Key risks / dates**: cycle/seasonal warnings or specific dates highlighted
- **Conviction names** (if any tickers are explicitly called out as top picks or to avoid)

Format as 6-10 tight bullets, no preamble, no markdown headers. Cite specific numbers/dates from the deck wherever possible. If the deck doesn't cover a section, omit it rather than padding.`,
          },
          ...docBlocks,
        ],
      },
    ],
  });
  return message.content[0].type === "text" ? message.content[0].text : "";
}

type CachedNewtonTechnical = { hash: string; summary: string; analyzedAt: string };

async function getCachedNewtonTechnical(
  hash: string
): Promise<CachedNewtonTechnical | null> {
  try {
    const redis = await getRedis();
    const raw = await redis.get(NEWTON_TECHNICAL_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedNewtonTechnical;
    return cached.hash === hash ? cached : null;
  } catch {
    return null;
  }
}

async function saveCachedNewtonTechnical(hash: string, summary: string) {
  try {
    const redis = await getRedis();
    await redis.set(
      NEWTON_TECHNICAL_CACHE_KEY,
      JSON.stringify({
        hash,
        summary,
        analyzedAt: new Date().toISOString(),
      } satisfies CachedNewtonTechnical)
    );
  } catch (e) {
    console.error("Failed to cache Newton technical presentation analysis:", e);
  }
}

// Generic analyst/strategist report vision pass. Same parse-once-then-cache
// pattern as the Newton deck, but the prompt is source-agnostic so it works
// for any research the PM drops in — a strategist note, a sell-side deck, an
// economics piece, etc. Hash-gated: tokens are only spent when the file set
// changes. The brief route adds the same age-based decay note as Newton.
async function analyzeStrategistReports(
  attachments: AttachmentInput[]
): Promise<string> {
  const docBlocks = buildImageBlocks(attachments);
  if (docBlocks.length === 0) return "";
  const message = await client.messages.create({
    model: SONNET_MODEL,
    thinking: THINKING_OFF,
    max_tokens: 1800,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `You are reading one or more analyst / strategist research reports a portfolio manager has attached (could be a sell-side strategy note, an economics piece, a technical deck, a thematic report — anything). Extract a concise, structured summary the PM can reference over the coming weeks.

For EACH distinct report/author present, cover (only what is clearly stated — do not infer beyond the document):
- **Source & author**: firm / strategist name and the report date if visible
- **Overall view**: bullish / neutral / bearish (or the report's central thesis), plus time horizon
- **Key calls**: specific market/sector/asset-class recommendations, target levels, over/underweights
- **Supporting drivers**: the main reasons given (macro, earnings, valuation, technicals, positioning)
- **Risks / catalysts**: what the author flags as the key risks or upcoming catalysts/dates
- **Named tickers** (if any are explicitly called out as buys/sells/avoids)

If multiple reports are attached, summarize each under its own clearly-labeled mini-section. Format as tight bullets, no preamble, no long markdown headers. Cite specific numbers/dates wherever the report provides them. Omit any section a report doesn't cover rather than padding.`,
          },
          ...docBlocks,
        ],
      },
    ],
  });
  return message.content[0].type === "text" ? message.content[0].text : "";
}

type CachedStrategistReports = { hash: string; summary: string; analyzedAt: string };

async function getCachedStrategistReports(
  hash: string
): Promise<CachedStrategistReports | null> {
  try {
    const redis = await getRedis();
    const raw = await redis.get(STRATEGIST_REPORTS_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedStrategistReports;
    return cached.hash === hash ? cached : null;
  } catch {
    return null;
  }
}

async function saveCachedStrategistReports(hash: string, summary: string) {
  try {
    const redis = await getRedis();
    await redis.set(
      STRATEGIST_REPORTS_CACHE_KEY,
      JSON.stringify({
        hash,
        summary,
        analyzedAt: new Date().toISOString(),
      } satisfies CachedStrategistReports)
    );
  } catch (e) {
    console.error("Failed to cache strategist reports analysis:", e);
  }
}

export async function POST(request: NextRequest) {
  // Anchors the model-call deadlines (see callBriefModel) to the request, not
  // to whenever the pre-work happened to finish.
  const routeStartedAt = Date.now();
  try {
    const body = await request.json();
    const { marketData, holdings } = body;
    // Real phase progress for the generation modal — marks fire when each
    // promise actually settles. runId comes from the client; old clients
    // without one leave the writer inert. Cosmetic: never throws, never awaited.
    const progress = createProgressWriter(typeof body?.runId === "string" ? body.runId : undefined);

    // Bring the PIM performance ledger (alpha / core series behind the Brief's
    // "Alpha vs core" cell) up to date before the brief is built, so a
    // regeneration never reads a week-old ledger. Best-effort and bounded.
    try {
      const r = await ensureDailyValuesFresh({ maxWaitMs: 10_000 });
      if (r.ran) console.log(`[Brief] performance ledger refresh: ${r.reason}${r.updates != null ? ` (${r.updates} models)` : ""}`);
    } catch (e) {
      console.error("[Brief] performance ledger refresh failed:", e instanceof Error ? e.message : String(e));
    }

    if (!marketData) {
      return NextResponse.json(
        { error: "Market data is required" },
        { status: 400 }
      );
    }

    // ── Day-cache short-circuit ────────────────────────────────────────
    // If today's brief already lives in pm:brief and the caller didn't
    // explicitly request a regenerate, return it directly without paying
    // the Anthropic round-trip. Cuts token cost dramatically when the PM
    // (or another team member, on the same Redis) reloads the dashboard
    // mid-day. The "force" flag from the frontend Regenerate button
    // bypasses the cache.
    //
    // Determinism note: this route sends no sampling parameters (temperature
    // and friends are removed on Sonnet 5 — a 400 if sent), so identical
    // input does NOT guarantee identical output. That makes day-caching
    // more valuable, not less, because (a)
    // it avoids the cost, (b) it eliminates round-trip latency on every
    // page load, and (c) the brief is timestamped — readers know "this is
    // today's brief" rather than "this is freshly generated 5 minutes ago
    // and might subtly differ from what my colleague saw at 9am."
    const force = body?.force === true;
    if (!force) {
      try {
        const redis = await getRedis();
        const cachedRaw = await redis.get("pm:brief");
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw) as { generatedAt?: string; date?: string; dateISO?: string };
          const todayET = easternToday();
          // Prefer the Eastern calendar date stamped on the brief (dateISO);
          // fall back to the generatedAt/date prefix for briefs written before
          // that field existed. Anchoring the day-cache to the SAME Eastern
          // date used for generation keeps regeneration honest across the
          // UTC-vs-Eastern midnight window.
          const cachedDay = cached?.dateISO
            ? cached.dateISO.slice(0, 10)
            : cached?.generatedAt
              ? cached.generatedAt.slice(0, 10)
              : cached?.date
                ? cached.date.slice(0, 10)
                : null;
          if (cachedDay === todayET) {
            console.log("[Brief] day-cache hit — returning today's pm:brief without Anthropic call");
            return NextResponse.json({ ...cached, cached: true });
          }
        }
      } catch (e) {
        // Cache miss / parse error is non-fatal — fall through and generate fresh.
        console.warn("[Brief] day-cache check failed; generating fresh:", e);
      }
    }

    // Attachments may arrive two ways:
    //   (a) Legacy: full `[{section, label, dataUrl}]` inline — heavy; kept
    //       for backward compat but avoid on the client.
    //   (b) Preferred: `attachmentRefs: [{id, section, label}]` — tiny POST
    //       body; the server fetches each image's dataUrl from its per-image
    //       Redis key. Fixes the "The string did not match the expected
    //       pattern" DOMException thrown when the request body got too big
    //       for the platform / fetch encoder.
    let attachments: AttachmentInput[] = Array.isArray(body.attachments) ? body.attachments : [];
    if (Array.isArray(body.attachmentRefs) && body.attachmentRefs.length > 0) {
      try {
        const redis = await getRedis();
        const fetched = await Promise.all(
          (body.attachmentRefs as { id: string; section: string; label: string }[]).map(async (ref) => {
            try {
              // Blob first (attachments now live there); fall back to any
              // legacy Redis copy until the migration runs.
              let dataUrl = await getDataUrl(`attachments/${ref.id}`);
              if (!dataUrl) dataUrl = await redis.get(`pm:attachment:${ref.id}`);
              if (!dataUrl || typeof dataUrl !== "string") return null;
              return { section: ref.section, label: ref.label, dataUrl } as AttachmentInput;
            } catch {
              return null;
            }
          })
        );
        attachments = fetched.filter((x): x is AttachmentInput => x !== null);
      } catch (e) {
        console.error("Failed to hydrate attachmentRefs from Blob/Redis:", e);
        // Fall through with whatever was in body.attachments (possibly empty).
      }
    }

    type HoldingInput = {
      ticker: string;
      bucket: string;
      sector: string;
      instrumentType?: string;
      scores?: Record<string, number>;
      weights: { portfolio: number };
      riskAlert?: { level: string; summary: string; dangerCount: number; cautionCount: number; signals?: { name: string; status: string; detail: string }[] };
      // MarketEdge ("ChartScout") technical read. Used to surface
      // deteriorating-Long warnings in the brief's risk context.
      marketEdge?: {
        opinion?: "long" | "neutral" | "avoid";
        opinionScore?: number;
        powerRating?: number;
        opinionDate?: string;
      };
    };

    const holdingsSummary = holdings
      ? (holdings as HoldingInput[])
          .map((h) => {
              const isEtfOrFund = h.instrumentType === "etf" || h.instrumentType === "mutual-fund";
              const typeLabel = h.instrumentType === "etf" ? "ETF" : h.instrumentType === "mutual-fund" ? "Fund" : null;

              // ETFs and mutual funds are not scored in our system — omit score
              // to prevent Claude from interpreting 0/40 as a weakness signal.
              // Individual stocks are all equally weighted in the portfolio — omit
              // the legacy weights.portfolio field to prevent Claude from making
              // incorrect weight-based conclusions (e.g. "0% weight = not held").
              // The bucket field (Portfolio/Watchlist) is the real indicator.
              let line: string;
              if (isEtfOrFund) {
                line = `${h.ticker} (${typeLabel}, ${h.bucket}, ${h.sector}, ${h.weights.portfolio}% weight)`;
              } else {
                // Conviction = the app's own 33-pt composite (setup categories
                // excluded, N/A + DATA GAP renormalised) so the model reasons on
                // the number the PM sees. Setup grade rides beside it, never blended.
                let scoreBits = "unscored";
                try {
                  const scored = computeScores(h as unknown as Stock, marketData as MarketData);
                  scoreBits = `conviction ${scored.raw}/${MAX_SCORE} (${scored.ratingLabel})`;
                  const setup = computeSetup(h as unknown as Stock);
                  if (setup.grade) scoreBits += `, setup ${setup.rawPoints}/${setup.availableMax} (${setup.grade})`;
                } catch { /* malformed holding — leave it unscored rather than guess */ }
                line = `${h.ticker} (${h.bucket}, ${h.sector}, ${scoreBits})`;
              }

              // Risk alerts apply to all instrument types (technicals are universal)
              if (h.riskAlert && h.riskAlert.level !== "clear") {
                const dangerSignals = h.riskAlert.signals?.filter(s => s.status === "danger").map(s => s.name) || [];
                const cautionSignals = h.riskAlert.signals?.filter(s => s.status === "caution").map(s => s.name) || [];
                line += ` [RISK: ${h.riskAlert.level.toUpperCase()} — ${h.riskAlert.summary}`;
                if (dangerSignals.length > 0) line += ` | Danger: ${dangerSignals.join(", ")}`;
                if (cautionSignals.length > 0) line += ` | Caution: ${cautionSignals.join(", ")}`;
                line += `]`;
              }
              // MarketEdge deteriorating-Long / reversal-Avoid early warning.
              // Inline so Claude can reference the specific name + score in
              // the risk callout. Held Long with score ≤ −3 = winner's thesis
              // cracking; Avoid with score ≥ +3 = reversal watch.
              if (h.marketEdge) {
                const me = h.marketEdge;
                if (me.opinion === "long" && typeof me.opinionScore === "number" && me.opinionScore <= -3) {
                  line += ` [MARKETEDGE: deteriorating Long, Opinion Score ${me.opinionScore}${typeof me.powerRating === "number" ? `, Power Rating ${me.powerRating}` : ""} — technicals breaking down since ${me.opinionDate ?? "the opinion date"}]`;
                } else if (me.opinion === "avoid" && typeof me.opinionScore === "number" && me.opinionScore >= 3) {
                  line += ` [MARKETEDGE: reversal watch, Opinion Score ${me.opinionScore}${typeof me.powerRating === "number" ? `, Power Rating ${me.powerRating}` : ""}]`;
                }
              }
              return line;
            }
          )
          .join("\n")
      : "No holdings provided";

    // ── Portfolio positioning (sector exposure of the equal-weight book) ───
    // The book is equal-weight ("own or don't own"), so its sector TILT = how
    // many Portfolio names sit in each sector. Aggregate it so the brief can
    // tie the macro / rotation read to the book's ACTUAL concentration rather
    // than talk about markets in the abstract (e.g. "XLK/XLU rolling and you're
    // heaviest in Tech", or "a leading sector you have zero exposure to").
    const portfolioPositioning = (() => {
      if (!holdings) return "";
      const port = (holdings as HoldingInput[]).filter((h) => h.bucket === "Portfolio");
      if (port.length === 0) return "";
      const bySector = new Map<string, number>();
      for (const h of port) {
        const s = (h.sector || "").trim() || "Unclassified";
        bySector.set(s, (bySector.get(s) ?? 0) + 1);
      }
      const total = port.length;
      const rows = [...bySector.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([sector, n]) => `- ${sector}: ${n} name${n === 1 ? "" : "s"} (${Math.round((n / total) * 100)}% of the book)`);
      return `

PORTFOLIO POSITIONING (equal-weight book — sector tilt = share of the ${total} owned names; we think "own or don't own", never position sizing):
${rows.join("\n")}`;
    })();

    // Fetch live sector ETF data, forward-looking data, strategist history,
    // and research state in parallel. Each is wrapped in try/catch so a
    // single failure never blocks the whole brief — we just degrade.
    const loadResearch = async (): Promise<ResearchState> => {
      try {
        const redis = await getRedis();
        const raw = await redis.get("pm:research");
        if (!raw) return defaultResearch;
        return { ...defaultResearch, ...JSON.parse(raw) };
      } catch {
        return defaultResearch;
      }
    };

    // Extract the manual breadth override from the caller's marketData so
    // the forward-looking fetch can use today's PM-entered values instead
    // of (no longer running) the Finviz/Yahoo scrape. Shape matches
    // MarketData.breadthOverride in app/lib/types.ts.
    const manualBreadth = (marketData as { breadthOverride?: { date?: string; above200?: number; above50?: number } })
      ?.breadthOverride;

    const [sectorPerf, forwardData, strategistHistory, research, hedgingCosts, marketRegime] =
      await Promise.all([
        progress.track("prices", fetchSectorPerformance()),
        progress.track(
          "macro",
          fetchForwardLookingData(manualBreadth).catch((e) => {
            console.error("Forward-looking fetch failed:", e);
            return null as ForwardLookingData | null;
          }),
        ),
        loadStrategistHistory().catch((e) => {
          console.error("Strategist history load failed:", e);
          return { newton: [], lee: [] } as StrategistHistory;
        }),
        progress.track("research", loadResearch()),
        progress.track(
          "hedging",
          buildHedgingCostsBlock().catch((e) => {
            console.error("Hedging costs block failed:", e);
            return { text: "", ctx: null, detail: null };
          }),
        ),
        // pm:market-regime is a best-effort cached snapshot. Missing →
        // regime block is simply omitted from the prompt; brief still
        // generates from the forward-looking signals.
        progress.track("regime", readMarketRegime()),
      ]);

    // ── Catalyst Calendar (Phase 01) ──────────────────────────────────────
    // Forward event calendar: earnings dates off pm:stocks (refresh-data
    // already stores them) + FRED econ releases + FOMC. Best-effort — any
    // failure just omits the block, never blocks the brief. The structured
    // result is also returned to the client so the UI can render the event
    // strip deterministically alongside the model's catalystWatch prose.
    let catalystCalendar: CatalystCalendar | null = null;
    try {
      const calRedis = await getRedis();
      const rawStocks = await calRedis.get("pm:stocks");
      const parsedStocks = rawStocks ? JSON.parse(rawStocks) : [];
      // earningsDate is written under healthData by /api/refresh-data; older
      // entries may carry it at the top level. Read both so the calendar
      // actually sees the dates (it silently saw none when only the top
      // level was consulted).
      const calStocks = Array.isArray(parsedStocks)
        ? (parsedStocks as Array<{ ticker?: string; bucket?: string; earningsDate?: string; healthData?: { earningsDate?: string } }>).map(
            (s) => ({ ...s, earningsDate: s.earningsDate ?? s.healthData?.earningsDate })
          )
        : [];
      catalystCalendar = await buildCatalystCalendar(calStocks, 14);
    } catch (e) {
      console.error("Catalyst calendar build failed:", e);
    }
    progress.mark("catalyst");
    const briefTodayIso = easternToday();
    const catalystBlock =
      catalystCalendar && catalystCalendar.events.length > 0
        ? `\n\nCATALYST CALENDAR (scheduled events in the next ${catalystCalendar.windowDays} days — the SOURCE for catalystWatch; also make the three horizon views forward-referencing where relevant).\nToday is ${briefTodayIso} (US Eastern). Each event is tagged with its day RELATIVE TO TODAY — USE THAT RELATIVE WORD VERBATIM (today / tomorrow / in N days). Do NOT compute your own "tonight/tomorrow" from the raw date, and NEVER call a future-dated event "tonight": only an event tagged TODAY may be described as today/tonight. Earnings timing (before-open vs after-close) is NOT provided — say "reports <relative day>", not a specific time of day:\n${catalystCalendar.events
            .map(
              (e) =>
                `- [${relativeDayLabel(e.date, briefTodayIso)}] ${e.date} · ${e.title}${e.kind === "earnings" && e.bucket ? ` (${e.bucket})` : ""}${e.importance === "high" ? " [HIGH]" : ""}`,
            )
            .join("\n")}`
        : "\n\nCATALYST CALENDAR: no scheduled earnings/econ/FOMC events in the look-ahead window (or the calendar was unavailable this run) — return an empty string for catalystWatch.";

    // ── Regime-Transition gauge (Phase 02) ────────────────────────────────
    // Pure derivation of the market-regime snapshot: how close the regime is
    // to flipping + which signals are the early tells. Returned to the client
    // for the chip; also fed to the prompt so the horizon views can position
    // AHEAD of a flip rather than react to it. Null when no regime snapshot.
    const regimeTransition: RegimeTransition | null = marketRegime
      ? computeRegimeTransition(marketRegime)
      : null;
    const transitionBlock = regimeTransition
      ? `\n\nREGIME-TRANSITION GAUGE (forward — how close the CURRENT regime is to flipping; use in tacticalView / cyclicalView and bottomLine to position AHEAD of a flip, not after it):\n- ${regimeTransition.basedOnRegime}, leaning ${regimeTransition.leaning}; transition likelihood ${regimeTransition.likelihood} (heuristic ${regimeTransition.score}/90); ${regimeTransition.boundaryGap} signal(s) from a label change.${
          regimeTransition.tells.length
            ? `\n- Early tells: ${regimeTransition.tells.map((t) => `${t.name} ${t.momentum} (${t.detail})`).join("; ")}`
            : ""
        }`
      : "";

    const fmt = (p: ForwardPoint | undefined, unit = ""): string => {
      if (!p || p.value == null) {
        return p?.note ? `N/A (${p.note})` : "N/A";
      }
      return `${p.value}${unit}`;
    };
    const delta = (p: ForwardPoint | undefined, unit = ""): string => {
      if (!p || p.value == null || p.previous == null) return "";
      const d = Number(p.value) - Number(p.previous);
      if (isNaN(d)) return "";
      const sign = d >= 0 ? "+" : "";
      return ` (wk/wk ${sign}${d.toFixed(unit === "bps" ? 0 : 2)}${unit})`;
    };
    // Breadth tiles compare two percentages, so the delta is in percentage
    // points. The history may not yet contain an entry for the target lag
    // (fresh Redis cache), in which case the ForwardPoint exposes a value
    // but no `previous` — we emit an explicit "(mo/mo n/a)" token so the
    // model doesn't infer a bogus zero.
    const breadthDelta = (
      p: ForwardPoint | undefined,
      period: "wk/wk" | "mo/mo"
    ): string => {
      if (!p || p.value == null) return "";
      if (p.previous == null) return ` (${period} n/a)`;
      const d = Number(p.value) - Number(p.previous);
      if (isNaN(d)) return "";
      const sign = d >= 0 ? "+" : "";
      return ` (${period} ${sign}${d.toFixed(1)}pp)`;
    };
    // Render the trajectory + multi-horizon delta context for any sentiment
    // ForwardPoint that has a `trend` block. Falls back to an empty string if
    // the point doesn't have one.
    //
    // Intentionally omits the "Nth percentile of trailing range" phrase that
    // used to live here. Our rolling window is only as old as the app's own
    // logging, which skews the percentile badly (e.g. F&G ranges that only
    // span 40-70 make "p95" look meaningful when it isn't). Level-vs-history
    // commentary is now the model's job using its trained knowledge of each
    // indicator's true multi-decade range — see the IMPORTANT note below.
    const trendBlurb = (p: ForwardPoint | undefined): string => {
      if (!p || !p.trend) return "";
      const t = p.trend;
      const parts: string[] = [];
      const fmtDelta = (d: number | null | undefined): string | null => {
        if (d == null) return null;
        const sign = d >= 0 ? "+" : "";
        return `${sign}${d}`;
      };
      const d1w = fmtDelta(t.delta1w);
      const d1m = fmtDelta(t.delta1m);
      const d3m = fmtDelta(t.delta3m);
      const deltas: string[] = [];
      if (d1w != null) deltas.push(`1w ${d1w}`);
      if (d1m != null) deltas.push(`1m ${d1m}`);
      if (d3m != null) deltas.push(`3m ${d3m}`);
      parts.push(t.trajectory);
      if (deltas.length > 0) parts.push(deltas.join(", "));
      return ` — ${parts.join("; ")}`;
    };

    const pctDelta = (
      p: ForwardPoint | undefined
    ): { str: string; value: number | null } => {
      if (!p || p.value == null || p.previous == null) {
        return { str: "", value: null };
      }
      const cur = Number(p.value);
      const prev = Number(p.previous);
      if (prev === 0 || isNaN(cur) || isNaN(prev))
        return { str: "", value: null };
      const dPct = ((cur - prev) / prev) * 100;
      const sign = dPct >= 0 ? "+" : "";
      return { str: ` (wk/wk ${sign}${dPct.toFixed(1)}%)`, value: dPct };
    };

    // ── Deterministic regime pre-classification ─────────────────────────────
    const vixWeekPctObj = forwardData ? pctDelta(forwardData.vixWeek) : { str: "", value: null };
    const hyOasDeltaBps =
      forwardData && forwardData.hyOasTrend.value != null && forwardData.hyOasTrend.previous != null
        ? Number(forwardData.hyOasTrend.value) - Number(forwardData.hyOasTrend.previous)
        : null;
    // Pull regime inputs from forward-looking data (auto). Fall back to neutral
     // defaults if forward fetch failed entirely so the brief still generates.
    const fwdVix =
      forwardData && typeof forwardData.vixWeek.value === "number"
        ? forwardData.vixWeek.value
        : null;
    const fwdHyOas =
      forwardData && typeof forwardData.hyOasTrend.value === "number"
        ? forwardData.hyOasTrend.value
        : null;
    const fwdBreadth =
      forwardData && typeof forwardData.breadth200Wk?.value === "number"
        ? forwardData.breadth200Wk.value
        : null;
    const classification = classifyRegime({
      vix: fwdVix ?? 20,
      vixWeekDeltaPct: vixWeekPctObj.value,
      hyOas: fwdHyOas ?? 350,
      hyOasWeekDeltaBps: hyOasDeltaBps,
      spxYtd:
        forwardData && typeof forwardData.spxYtd.value === "number"
          ? forwardData.spxYtd.value
          : null,
      spxWeek:
        forwardData && typeof forwardData.spxWeek.value === "number"
          ? forwardData.spxWeek.value
          : null,
      breadth: fwdBreadth ?? 50,
      curve10y2y:
        forwardData && typeof forwardData.curve10y2y.value === "number"
          ? forwardData.curve10y2y.value
          : null,
    });

    // ── Consolidated regime (single source of truth) ────────────────────────
    // The cross-asset composite (pm:market-regime, now curve-aware) is THE
    // canonical regime label the whole app defers to. The brief no longer
    // classifies independently: it receives this label as authoritative and
    // its only regime judgment is the concurs/cautions/diverges verdict.
    // The forward classifier above stays as fallback (cold cache) + as the
    // regimeScore/regimeSignals drivers surfaced to the UI.
    const consolidatedRegime: "Risk-On" | "Neutral" | "Risk-Off" =
      marketRegime?.composite?.label ?? classification.regime;

    const forwardBlock = forwardData
      ? `\n\nForward-Looking Data (use for Forward View and tone calibration):
- S&P 500 YTD: ${fmt(forwardData.spxYtd, "%")}
- S&P 500 Week: ${fmt(forwardData.spxWeek, "%")}
- SPY Forward P/E: ${fmt(forwardData.spyForwardPE)}
- SPY Trailing P/E: ${fmt(forwardData.spyTrailingPE)}
- Implied 1Y EPS Growth (P/E compression): ${fmt(forwardData.impliedEpsGrowth, "%")}
- Est 3-5Y EPS Growth (SSGA/FactSet analyst consensus): ${fmt(forwardData.eps35Growth, "%")}
- 10Y Treasury: ${fmt(forwardData.yield10y, "%")}
- 2Y Treasury: ${fmt(forwardData.yield2y, "%")}
- 3M T-Bill: ${fmt(forwardData.yield3m, "%")}
- 10Y-2Y Curve: ${fmt(forwardData.curve10y2y, "bps")}
- 10Y-3M Curve: ${fmt(forwardData.curve10y3m, "bps")}
- HY OAS Trend: ${fmt(forwardData.hyOasTrend, "bps")}${delta(forwardData.hyOasTrend, "bps")}
- IG OAS Trend: ${fmt(forwardData.igOasTrend, "bps")}${delta(forwardData.igOasTrend, "bps")}
- VIX Week: ${fmt(forwardData.vixWeek)}${vixWeekPctObj.str}
- MOVE Week: ${fmt(forwardData.moveWeek)}${pctDelta(forwardData.moveWeek).str}
- S&P 500 % >200DMA: ${fmt(forwardData.breadth200Wk, "%")}${breadthDelta(
          forwardData.breadth200Wk,
          "wk/wk"
        )}${breadthDelta(forwardData.breadth200Mo, "mo/mo")}
- S&P 500 % >50DMA: ${fmt(forwardData.breadth50Wk, "%")}${breadthDelta(
          forwardData.breadth50Wk,
          "wk/wk"
        )}`
      : "\n\nForward-looking data unavailable for this run — fall back to the current snapshot indicators below.";

    // Deterministic cross-asset / breadth regime from pm:market-regime — this
    // composite IS the consolidated regime (its label is authoritative and is
    // surfaced to Claude as the CONSOLIDATED REGIME). The signal breakdown here
    // is the evidence behind that label; Claude uses it to reconcile, not to
    // relabel.
    const regimeBlock = marketRegime
      ? (() => {
          const r = marketRegime;
          const fmtPct = (v: number | null | undefined): string =>
            v == null || !isFinite(v) ? "N/A" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
          const ratio = (tag: string, x: { distancePct: number; change20dPct: number; direction: string } | null): string =>
            x ? `${tag}: ${x.direction} (${x.distancePct >= 0 ? "+" : ""}${x.distancePct.toFixed(1)}% vs 50D, 20d ${x.change20dPct >= 0 ? "+" : ""}${x.change20dPct.toFixed(2)}%)` : `${tag}: n/a`;
          const lines: string[] = [];
          if (r.spx10m) {
            lines.push(
              `- SPX 10-Month Trend: ${r.spx10m.direction} — price ${r.spx10m.distancePct >= 0 ? "+" : ""}${r.spx10m.distancePct.toFixed(1)}% vs 10M MA`
            );
          }
          if (r.breadth) lines.push(`- ${ratio("RSP/SPY Breadth", r.breadth)}`);
          if (r.sectorRatios.xlyXlp) lines.push(`- ${ratio("XLY/XLP", r.sectorRatios.xlyXlp)}`);
          if (r.sectorRatios.xlkXlu) lines.push(`- ${ratio("XLK/XLU", r.sectorRatios.xlkXlu)}`);
          if (r.sectorRatios.mtumUsmv) lines.push(`- ${ratio("MTUM/USMV", r.sectorRatios.mtumUsmv)}`);
          if (r.crossAsset.vix) lines.push(`- VIX Level: ${r.crossAsset.vix.direction} (${r.crossAsset.vix.price.toFixed(1)})`);
          // ISM PMI feeds two named signals: level (cyclical horizon) and
          // 3M trend (structural). Crossover events are flagged because
          // they historically lead sector leadership shifts by 1-2 months.
          if (r.ismPmi) {
            const cross = r.ismPmi.crossedFiftyThisMonth
              ? r.ismPmi.crossDirection === "below-to-above"
                ? " — CROSSED ABOVE 50 this month"
                : " — CROSSED BELOW 50 this month"
              : "";
            lines.push(
              `- ISM PMI: ${r.ismPmi.level.toFixed(1)} (prior ${r.ismPmi.prior.toFixed(1)}, 3M ${r.ismPmi.change3mAbs >= 0 ? "+" : ""}${r.ismPmi.change3mAbs.toFixed(1)}pt)${cross}`
            );
          }
          const crossParts: string[] = [];
          if (r.crossAsset.dxy) crossParts.push(`DXY 20d ${fmtPct(r.crossAsset.dxy.change20dPct)}`);
          if (r.crossAsset.tnx) crossParts.push(`10Y ${r.crossAsset.tnx.price.toFixed(2)}% (20d ${fmtPct(r.crossAsset.tnx.change20dPct)})`);
          if (r.crossAsset.oil) crossParts.push(`WTI ${fmtPct(r.crossAsset.oil.change20dPct)}`);
          if (crossParts.length > 0) lines.push(`- Cross-Asset Context: ${crossParts.join(" · ")}`);
          const globalParts: string[] = [];
          if (r.global.stoxx) globalParts.push(`STOXX 20d ${fmtPct(r.global.stoxx.change20dPct)}`);
          if (r.global.nikkei) globalParts.push(`Nikkei 20d ${fmtPct(r.global.nikkei.change20dPct)}`);
          if (globalParts.length > 0) lines.push(`- Global Context: ${globalParts.join(" · ")}`);
          // Per-horizon rollup — drives the new tacticalView / cyclicalView
          // / structuralView fields. Empty buckets render as "no signals"
          // so Claude knows to lean qualitative for that horizon rather
          // than hallucinate a quantitative read.
          let horizonsBlock = "";
          if (r.horizons) {
            const h = r.horizons;
            const hLine = (id: "tactical" | "cyclical" | "structural", label: string) => {
              const b = h.byHorizon[id];
              if (b.total === 0) return `- ${label}: no signals available`;
              const sigs = b.signals.map((s) => `${s.name} ${s.direction}`).join(", ");
              const score = isFinite(b.score) ? (b.score >= 0 ? "+" : "") + b.score.toFixed(2) : "n/a";
              return `- ${label}: ${b.label_} (${b.riskOn}-${b.riskOff}/${b.total}, score ${score}) — ${sigs}`;
            };
            const weighted = isFinite(h.weightedScore)
              ? `${h.weightedLabel} (weighted score ${h.weightedScore >= 0 ? "+" : ""}${h.weightedScore.toFixed(2)})`
              : "n/a";
            horizonsBlock = `

Multi-Horizon Rollup (1-3M tactical 50% / 3-6M cyclical 30% / 6-12M structural 20%):
${hLine("tactical", "Tactical (1-3M)")}
${hLine("cyclical", "Cyclical (3-6M)")}
${hLine("structural", "Structural (6-12M)")}
- Weighted Overall: ${weighted}

Use this rollup as the SCAFFOLDING for tacticalView, cyclicalView, and structuralView. Each horizon view should be 2-3 sentences and reference at least one of its driving signals by name. The horizons are intentionally interlocking: tactical sets the immediate posture, cyclical confirms or contests the rotation, structural is the "don't-fight-the-tape" overlay. If two horizons disagree, name the disagreement explicitly — the PM trades on the tactical lens but should know when the longer windows are pulling the other way.`;
          }
          return `\n\nConsolidated Regime Evidence (from pm:market-regime, computed ${r.computedAt}) — this composite IS the CONSOLIDATED REGIME:
Composite: ${r.composite.label} (${r.composite.score}/${r.composite.total} risk-on signals)
${r.composite.rawLabel ? `Raw (unsmoothed) read: ${r.composite.rawLabel}${r.composite.pending ? ` — has read ${r.composite.pending.label} for ${r.composite.pending.days} of the ${r.composite.pending.needed} sessions needed; the label flips in ${Math.max(0, r.composite.pending.needed - r.composite.pending.days)} more if it holds` : r.composite.rawLabel === r.composite.label ? " — agrees with the label" : ""}\n` : ""}${lines.join("\n")}${horizonsBlock}

These signals are the evidence behind the consolidated label. Use them for your breadthAnalysis (sector leadership rotation), your three horizon views, and — most importantly — to decide your regimeVerdict stance (concurs / cautions / diverges). If your synthesized read (notes + reports + forward data) pulls against this label, that tension is the headline: name it in bottomLine and take the 'cautions' or 'diverges' stance. Do NOT change marketRegime to resolve it.`;
        })()
      : "";

    // Inject today's date explicitly so Claude cannot drift to training-data
    // anchored events. This is enforced by the DATE ANCHORING section of the
    // system prompt. US-Eastern (the trading day) — NOT UTC, which would read
    // as tomorrow for any brief generated after ~8 PM ET.
    const todayLong = easternLongDate();
    const todayIso = easternToday();

    // ── Prior brief (continuity / "what changed") ──────────────────────────
    // The "since last brief" comparison must be against the PREVIOUS DAY's
    // brief, not an earlier generation from the same day — otherwise a mid-day
    // regenerate (e.g. after a methodology change) makes whatChanged report
    // "nothing changed" against a brief from two hours ago. Mechanics:
    //   - pm:brief holds the last generated brief (client persists after return)
    //   - when that brief is from a PRIOR Eastern day, it IS the right prior —
    //     use it and archive a compact digest to pm:brief-prevday
    //   - when it's from TODAY (a regeneration), use the pm:brief-prevday
    //     archive instead, so the comparison stays anchored to yesterday
    // Read-only vs pm:brief; writes only the pm:brief-prevday digest (cache).
    let priorBriefContext = "";
    try {
      const priorRedis = await getRedis();
      type PriorShape = {
        marketRegime?: string; regimeVerdict?: string; bottomLine?: string;
        hedgingCall?: { action?: string }; cashDeploymentCall?: { action?: string; score?: number };
        date?: string; dateISO?: string; generatedAt?: string;
      };
      const briefDay = (b: PriorShape | null): string =>
        b?.dateISO?.slice(0, 10) || b?.generatedAt?.slice(0, 10) || b?.date?.slice(0, 10) || "";
      const storedRaw = await priorRedis.get("pm:brief");
      const stored: PriorShape | null = storedRaw ? (JSON.parse(storedRaw) as PriorShape) : null;
      let prior: PriorShape | null = null;
      if (stored && briefDay(stored) && briefDay(stored) < todayIso) {
        // Yesterday's (or older) brief — the correct prior. Archive a compact
        // digest so same-day regenerations keep comparing against it.
        prior = stored;
        const digest: PriorShape = {
          marketRegime: stored.marketRegime,
          regimeVerdict: stored.regimeVerdict,
          bottomLine: stored.bottomLine,
          hedgingCall: stored.hedgingCall,
          cashDeploymentCall: stored.cashDeploymentCall,
          date: stored.date,
          dateISO: stored.dateISO,
          generatedAt: stored.generatedAt,
        };
        try { await priorRedis.set("pm:brief-prevday", JSON.stringify(digest)); } catch { /* archive is best-effort */ }
      } else {
        // Same-day regeneration (or no stored brief) — compare against the
        // archived previous-day digest. Falls back to the same-day brief only
        // when no archive exists yet (first run after this feature shipped).
        const prevRaw = await priorRedis.get("pm:brief-prevday");
        prior = prevRaw ? (JSON.parse(prevRaw) as PriorShape) : stored;
      }
      if (prior && (prior.bottomLine || prior.marketRegime)) {
        const priorDate = briefDay(prior) || prior.date || "";
        const sameDayNote = priorDate === todayIso
          ? " — NOTE: this prior is from EARLIER TODAY (no previous-day brief archived yet); frame whatChanged accordingly"
          : "";
        priorBriefContext = `

PRIOR BRIEF (previous trading day's brief${priorDate ? ` — ${priorDate}` : ""}${sameDayNote}) — for CONTINUITY ONLY. Form today's posture from today's data FIRST; only then use this to write whatChanged. Do NOT repeat it or carry its tone forward:
- Prior regime: ${prior.marketRegime ?? "n/a"}${prior.regimeVerdict ? ` — "${prior.regimeVerdict}"` : ""}
- Prior bottom line: ${prior.bottomLine ?? "n/a"}
- Prior hedging call: ${prior.hedgingCall?.action ?? "n/a"}
- Prior cash-deployment call: ${prior.cashDeploymentCall?.action ?? "n/a"}${typeof prior.cashDeploymentCall?.score === "number" ? ` (${prior.cashDeploymentCall.score}/100)` : ""}`;
      }
    } catch { /* no readable prior brief — whatChanged just leads qualitatively */ }

    // Build content blocks: text prompt + any image attachments
    // ── Hedge-entry checklist (deterministic; shared with /api/hedging-refresh
    // so both endpoints always score identically). Built ONCE from a single
    // inputs object: the prompt block and the structured form the UI renders
    // both derive from it, so the model's evidence and the tile's receipts
    // can never diverge. ──────────────────────────────────────────────────
    const hedgeChecklistInputs = {
      consolidatedRegime,
      transitionLeaning: regimeTransition?.leaning ?? null,
      transitionLikelihood: regimeTransition?.likelihood ?? null,
      riskOffSignalCount:
        marketRegime?.composite?.signals?.filter((s) => s.direction === "risk-off").length ?? null,
      ctx: hedgingCosts.ctx,
      fearGreed: forwardData?.fearGreed?.value ?? marketData.fearGreed ?? null,
      oscillator: typeof marketData.spOscillator === "number" ? marketData.spOscillator : null,
      vix: fwdVix ?? null,
      termStructure: marketData.termStructure ?? "",
      sentiment: {
        fearGreed: forwardData?.fearGreed?.value ?? marketData.fearGreed ?? null,
        vixDayChangePct: marketRegime?.crossAsset?.vix?.change1dPct ?? null,
        aaiiSpread: forwardData?.aaiiBullBear?.value ?? marketData.aaiiBullBear ?? null,
        putCall: forwardData?.putCallRatio?.value ?? marketData.putCall ?? null,
      },
    };
    const hedgeChecklistBlock = buildHedgeChecklistBlock(hedgeChecklistInputs);
    const hedgeChecklist = computeHedgeChecklist(hedgeChecklistInputs);

    // ── Active hedge positions (ground truth) ─────────────────────────────
    // Whether the book ACTUALLY has protection on — read from pm:hedges, not
    // inferred from the prior HOLD. HOLD is only a valid call when a real
    // position exists; with none on the books it must be ADD or SKIP.
    const allHedges = await loadHedges().catch(() => [] as Awaited<ReturnType<typeof loadHedges>>);
    const activeHedges = allHedges.filter((h) => isActiveHedge(h, todayIso));
    const hedgeStateBlock = activeHedges.length
      ? `\n\nACTIVE HEDGE POSITIONS (${activeHedges.length} on the books — protection IS currently on):\n${activeHedges.map((h) => `- ${describeHedge(h)}`).join("\n")}\nHOLD is valid: assess whether to keep these as-is (HOLD), add/roll (ADD), or note any expiring within ~2 weeks. Factor the existing protection into the tail-risk read.`
      : `\n\nACTIVE HEDGE POSITIONS: NONE on the books — the portfolio is currently UNHEDGED. Therefore hedgingCall.action MUST be ADD or SKIP, never HOLD (there is nothing to hold). If conditions warrant protection, say ADD with a strike + tenor; if not, say SKIP. Do NOT assume a prior recommendation was acted upon.`;

    // Calendar backstop inputs for the cash call (see app/lib/deployment-window.ts).
    const cashWindow = deploymentWindow(todayIso);
    // Deployment log: once this month's installment is fully logged, no cash
    // call is made until the 1st. Read-only vs pm:deployments.
    const cashState = monthState(await loadDeployments(), todayIso);
    const cashDone = cashState.status === "full" && BRIEF_PROMPT_NO_CASH !== BRIEF_PROMPT;
    const cashLine = cashDone || cashState.status === "half" ? `${deploymentStateLine(cashState)}${cashDone ? "" : `\n${deploymentWindowLine(cashWindow)}`}` : deploymentWindowLine(cashWindow);

    const textContent = `Generate the morning brief for today.

TODAY'S DATE: ${todayLong} (${todayIso}). This is the authoritative date for this brief. Do NOT present macro events older than 30 days before this date as recent moves or current drivers, even if they appear in attached screenshots or you remember them from training data. Every "recent move" you cite must come from the numerical data below.${priorBriefContext}

Here are the current market indicators:

Composite Signal: ${marketData.compositeSignal}
Conviction: ${marketData.conviction}

CONSOLIDATED REGIME (authoritative — the single label the whole app uses): ${consolidatedRegime}
Forward-macro drivers (evidence, not a competing label): ${classification.signals.length > 0 ? classification.signals.join("; ") : "mixed / no dominant signal"}
IMPORTANT: Set marketRegime to "${consolidatedRegime}" exactly — it is overridden server-side to this value regardless. Put any disagreement in regimeVerdict (concurs / cautions / diverges) and bottomLine, NOT in the label.${forwardBlock}${regimeBlock}${transitionBlock}${catalystBlock}

Volatility Structure:
- VIX Term Structure: ${marketData.termStructure}

Contrarian Indicators (ALL interpreted INVERSELY — oversold/fearful = BULLISH, overbought/greedy = BEARISH):
- S&P Oscillator: ${
      forwardData?.spOscillator?.value ?? marketData.spOscillator
    }${trendBlurb(forwardData?.spOscillator)} — negative = oversold = BULLISH, positive = overbought = BEARISH
- Put/Call Ratio (Total): ${
      forwardData?.putCallRatio?.value ?? marketData.putCall
    }${trendBlurb(forwardData?.putCallRatio)} — >1.0 = excessive fear = BULLISH, <0.7 = complacency = BEARISH
- Fear & Greed Index: ${
      forwardData?.fearGreed?.value ?? marketData.fearGreed
    }/100${trendBlurb(forwardData?.fearGreed)} — <25 = extreme fear = BULLISH, >75 = extreme greed = BEARISH
- AAII Bull-Bear Spread: ${
      forwardData?.aaiiBullBear?.value ?? marketData.aaiiBullBear
    }%${trendBlurb(forwardData?.aaiiBullBear)} — <-20 = excessive bearishness = BULLISH, >+30 = excessive bullishness = BEARISH

IMPORTANT — interpret trajectory: a value at an extreme that is REVERSING (e.g. F&G at 22 but rising) is much weaker as a contrarian signal than the same value still moving deeper into the extreme. Characterize each level as elevated / subdued / extreme against the REFERENCE RANGES below. They are supplied by the app — do not substitute ranges from memory, and do not rank against the few months of locally cached data:
- VIX: quiet markets 12-20, stress 30+${hedgingCosts.ctx?.volAnchor?.vix ? ` (today ${hedgingCosts.ctx.volAnchor.vix.level} = ${hedgingCosts.ctx.volAnchor.vix.percentile}th percentile of ~${hedgingCosts.ctx.volAnchor.vix.years}y of history)` : ""}
- AAII Bull-Bear spread: beyond ±25 is historically extreme
- CBOE total put/call: normal 0.7-1.2; above 1.2 marks fear washouts
- CNN Fear & Greed: below 25 extreme fear, above 75 extreme greed

${hedgingCosts.text ? `\n${hedgingCosts.text}\n\nWhen writing hedgingAnalysis, cite at least one specific 5–10% OTM premium from the table above (e.g. "the 3-month 7% OTM SPY put costs X% of spot") AND its premium percentile from the percentile-context lines (e.g. "18th percentile of the trailing 6 months — historically cheap"). The percentile is the authoritative cheap/rich measure; the WoW/MoM trend is its direction. Anchor every "tail puts are cheap/expensive" claim to those computed figures — never generalize from VIX alone, and never assert a decile the data doesn't show. Default strike framing is 5–10% OTM; only quote ATM premiums when explicitly recommending an ATM hedge (rare exception case).${hedgeChecklistBlock}` : `\nLIVE SPY HEDGING COSTS: UNAVAILABLE THIS RUN (CBOE fetch failed). For hedgingAnalysis: state plainly that live premium data was unavailable, do NOT fabricate or estimate any premium figure, percentile, or "cheap/expensive" claim, and do NOT recommend ADD on cost grounds — without prices the cheap-insurance path cannot be evaluated. Restrict the read to the regime/VIX/breadth picture, and set hedgingCall per the ACTIVE HEDGE POSITIONS rule below (HOLD only if a real position exists, otherwise SKIP with "re-check when premium data returns").${hedgeChecklistBlock}`}
${hedgeStateBlock}

${cashLine}

Live Sector ETF Performance (from Yahoo Finance — use this for sector rotation analysis):
${sectorPerf.text}
${(() => {
  // Build strategist notes block from the rolling 30-day Redis history.
  // Today's full note is labeled "TODAY"; prior days are labeled by date
  // so Claude can track how a strategist's view evolves across the past
  // month (e.g. Newton flags a key support level for multiple consecutive
  // sessions, or Lee shifts from cautious to outright bullish over a
  // longer window). 30-day window surfaces both short-term repetition
  // and longer-arc shifts.
  const formatEntries = (
    entries: { date: string; text: string }[],
    name: string,
    title: string,
    todayTiming?: string
  ): string | null => {
    if (entries.length === 0) return null;
    const today = easternToday();
    const lines = entries.map((e) => {
      const label = e.date === today ? (todayTiming ? `TODAY · ${todayTiming}` : "TODAY") : e.date;
      return `[${label}] ${e.text}`;
    });
    return `--- ${name} (${title}) — trailing ${entries.length} day${entries.length > 1 ? "s" : ""} ---\n${lines.join("\n\n")}`;
  };
  // Manual "information horizon" tag the PM set on TODAY's note (see
  // MarketData.strategistNotes.*Timing). Surfaced inline on the TODAY line so
  // the model knows whether the read has seen the overnight move.
  const sn = (marketData as {
    strategistNotes?: {
      newton?: string; newtonDate?: string;
      lee?: string; leeDate?: string;
      newtonTiming?: "prior-close" | "pre-market";
      leeTiming?: "prior-close" | "pre-market";
    };
  }).strategistNotes;
  const timingLabel = (t?: "prior-close" | "pre-market"): string | undefined =>
    t === "prior-close" ? "as of prior close (has NOT seen the overnight / pre-market move)"
      : t === "pre-market" ? "pre-market today (already digests the overnight tape)"
        : undefined;
  // Overlay TODAY's note straight from the request body so it's guaranteed in
  // the brief even if the async history append (fired by /api/kv/market on
  // save) hasn't landed yet — the Redis history still supplies prior days.
  // The body text always wins for its own date (it's the freshest copy).
  const todayIso2 = easternToday();
  const withTodayNote = (
    hist: { date: string; text: string }[],
    todayText?: string,
    todayDate?: string,
  ): { date: string; text: string }[] => {
    const t = (todayText ?? "").trim();
    if (!t) return hist;
    const d = todayDate || todayIso2;
    const idx = hist.findIndex((e) => e.date === d);
    if (idx >= 0) {
      if (hist[idx].text === t) return hist;
      const copy = hist.slice();
      copy[idx] = { date: d, text: t };
      return copy;
    }
    return [...hist, { date: d, text: t }];
  };
  const blocks: string[] = [];
  // Shape for the prompt only — pm:strategist-history keeps the full text.
  // Drops the publishers' standing appendices (Core Ideas ticker lists, macro
  // data tables) and tapers notes older than the recent window. See
  // app/lib/strategist-note-prompt.ts for why each reduction exists.
  const newtonShaped = shapeNotesForPrompt(withTodayNote(strategistHistory.newton, sn?.newton, sn?.newtonDate));
  const leeShaped = shapeNotesForPrompt(withTodayNote(strategistHistory.lee, sn?.lee, sn?.leeDate));
  const savedChars = newtonShaped.removedChars + leeShaped.removedChars;
  if (savedChars > 0) {
    console.log(
      `[Brief] strategist notes shaped for prompt: -${savedChars.toLocaleString()} chars ` +
      `(~${Math.round(savedChars / 4).toLocaleString()} tokens), ` +
      `${newtonShaped.taperedCount + leeShaped.taperedCount} older note(s) tapered`,
    );
  }
  const nb = formatEntries(
    newtonShaped.entries,
    "Mark Newton",
    "Fundstrat Technical Strategy",
    timingLabel(sn?.newtonTiming)
  );
  const lb = formatEntries(
    leeShaped.entries,
    "Tom Lee",
    "Fundstrat Head of Research",
    timingLabel(sn?.leeTiming)
  );
  if (nb) blocks.push(nb);
  if (lb) blocks.push(lb);
  if (blocks.length === 0) return "";
  return `

STRATEGIST NOTES — The PM follows these Fundstrat strategists. Notes below contain the trailing 30 days where available. Note: Tom Lee primarily communicates via video, so his written notes will often be absent — that is normal, not an error. When Lee notes ARE present, treat them like Newton's. When they are absent, rely on his Focus Areas (in the FUNDSTRAT RESEARCH CONTEXT section) as background context instead.

Note shaping: the most recent ${FULL_TEXT_SESSIONS} sessions appear in full. Older notes are shortened to their opening (title + key takeaways) and marked "[…note truncated…]" — that is a display choice, NOT the strategist writing less. Each publisher's standing appendices (Core Ideas ticker lists, macro data tables) are removed from every note: the ticker lists live in the Research tab, and dated economic events belong to the CATALYST CALENDAR block, which remains the ONLY source for catalystWatch.

Key instructions:
1. Track THEMES ACROSS DAYS — if a strategist keeps mentioning the same level, catalyst, or risk multiple sessions over the 30-day window, that consistency matters more than a one-off mention. Call it out (e.g. "Newton has flagged 5,200 support across eight sessions in the last month"). Persistent themes carry more weight than recent ones in isolation. Also watch for STANCE EVOLUTION over the longer window — a gradual shift from cautious to constructive over 3 weeks is a meaningful signal that's invisible in a 2-week view.
2. Note SHIFTS in stance — if a strategist changes their view from one day to the next, that transition is significant.
3. Items mentioned one day but NOT the next may still be relevant — do not discard them just because the latest note omits them. Use judgment.
4. PAY ATTENTION TO DATES — if the most recent note is labeled with a past date (not TODAY), it means no report was issued since then. Treat it as still-relevant context but note the age when citing it (e.g. "Newton's most recent note from April 10 flagged…").
5. Attribute insights by name (e.g. "Newton's technical work flags…").
6. Do NOT regurgitate full text — distill the 2-3 most actionable points and weave them into compositeAnalysis, contrarianAnalysis, the three horizon views, hedgingAnalysis, etc. (flowsAnalysis was retired; if a strategist piece flags a flow extreme, fold it into contrarianAnalysis.)
7. If a strategist's view conflicts with the quantitative data, note the tension explicitly.
8. INFORMATION HORIZON — a TODAY line may carry a timing tag ("as of prior close" or "pre-market today"). A "prior close" note does NOT yet reflect any overnight / pre-market move. On a MATERIAL overnight gap (large S&P futures move, a significant overnight headline), down-weight a "prior close" read for the tactical and cash-deployment calls — its technical levels predate the gap — and lean on the fresher "pre-market" read; say so in the reason. When two strategists conflict and one is "pre-market" while the other is "prior close", prefer the newer horizon. On a quiet/gapless morning the tag doesn't matter — treat the notes normally. Untagged notes: no timing assumption.

${blocks.join("\n\n")}`;
})()}

${(() => {
  // ── Fundstrat research context ──
  // Pull in Newton's uptick list, sector views, and Lee's focus areas
  // from the Research tab. The uptick tickers are listed so Claude can
  // cross-reference them with Newton's daily report — if a stock Newton
  // mentions today also appears on his uptick list, it's a double signal.
  const blocks: string[] = [];

  // Newton uptick tickers
  const uptickTickers = (research.newtonUpticks ?? []).map((u) => u.ticker);
  if (uptickTickers.length > 0) {
    blocks.push(
      `Newton's Active Uptick List (${uptickTickers.length} names): ${uptickTickers.join(", ")}\n` +
      `IMPORTANT: When Newton mentions any of these tickers in his daily report above, flag it explicitly — a stock on the uptick list that is also called out in the daily note is a DOUBLE technical signal and should be highlighted in compositeAnalysis or forwardActions.`
    );
  }

  // Newton sector views
  const sectorViews = research.newtonSectors ?? [];
  const ow = sectorViews.filter((s) => s.view === "overweight").map((s) => s.sector);
  const uw = sectorViews.filter((s) => s.view === "underweight").map((s) => s.sector);
  if (ow.length > 0 || uw.length > 0) {
    const parts: string[] = [];
    if (ow.length > 0) parts.push(`Overweight: ${ow.join(", ")}`);
    if (uw.length > 0) parts.push(`Underweight: ${uw.join(", ")}`);
    blocks.push(`Newton's Sector Views: ${parts.join(" | ")}\nUse these to inform sectorRotation analysis — if today's sector ETF performance aligns with Newton's OW/UW views, reinforce the signal; if it contradicts, note the tension.`);
  }

  // Lee sector views — same format as Newton's
  const leeSectorViews = research.leeSectors ?? [];
  const leeOw = leeSectorViews.filter((s) => s.view === "overweight").map((s) => s.sector);
  const leeUw = leeSectorViews.filter((s) => s.view === "underweight").map((s) => s.sector);
  if (leeOw.length > 0 || leeUw.length > 0) {
    const parts: string[] = [];
    if (leeOw.length > 0) parts.push(`Overweight: ${leeOw.join(", ")}`);
    if (leeUw.length > 0) parts.push(`Underweight: ${leeUw.join(", ")}`);
    blocks.push(`Lee's Sector Views: ${parts.join(" | ")}\nUse these alongside Newton's sector views to inform sectorRotation analysis — when both strategists agree on a sector tilt, it's a stronger signal. When they diverge, note the tension.`);
  }

  // Lee focus areas — background context the PM wants Claude to internalize.
  // These don't need to be explicitly mentioned every day, but should inform
  // the analysis when they naturally intersect with today's data.
  const leeAreas = (research.leeFocusAreas ?? []).map((a) => a.label);
  if (leeAreas.length > 0) {
    blocks.push(
      `Tom Lee's Current Focus Areas (background context): ${leeAreas.join(", ")}\n` +
      `These are the themes Lee is currently emphasizing. You do NOT need to mention these every day — only surface them when they naturally intersect with today's data or sector performance. They serve as background lens, not a checklist. Lee rarely publishes written notes, so these focus areas are often the primary signal of his current view.`
    );
  }

  if (blocks.length === 0) return "";
  return `

FUNDSTRAT RESEARCH CONTEXT (from the PM's Research tab — these persist across days and only change when the PM updates them):
${blocks.join("\n\n")}`;
})()}

Current Portfolio Holdings: ${holdingsSummary}${portfolioPositioning}`;

    // JPM Flows section was retired in 2026-05 — flows are inherently
    // backward-looking and contrarianAnalysis already covers
    // sentiment/positioning extremes. The S&P oscillator screenshot
    // path stays since it does feed contrarianAnalysis.
    const allAtts: AttachmentInput[] = attachments || [];
    const oscAtts = allAtts.filter((a) => a.section === "spOscillator");
    const newtonTechAtts = allAtts.filter((a) => a.section === "newtonTechnical");
    const strategistReportAtts = allAtts.filter((a) => a.section === "strategistReports");

    let oscContext = "";
    let newtonTechContext = "";
    let strategistReportsContext = "";

    if (oscAtts.length > 0) {
      const oscHash = hashAttachments(oscAtts);
      const cached = await getCachedOscillatorAnalysis(oscHash);
      if (cached) {
        oscContext = `\n\n--- S&P Oscillator Chart Observations (from attached screenshot, unchanged since last analysis) ---\n${cached}`;
        console.log("Using cached oscillator chart analysis (images unchanged)");
      } else {
        console.log("New oscillator chart detected — running vision analysis...");
        const summary = await analyzeOscillatorScreenshot(oscAtts);
        if (summary && summary.trim().length > 0) {
          await saveCachedOscillatorAnalysis(oscHash, summary.trim());
          oscContext = `\n\n--- S&P Oscillator Chart Observations (freshly analyzed from screenshot) ---\n${summary.trim()}`;
        }
        // Soft-fail: if vision returns nothing, we just skip the context block
        // rather than failing the whole brief — the textual oscillator value
        // and Redis history are still in the prompt.
      }
    }

    // Newton Technical Presentation (monthly/quarterly PDF deck). Hash-gated
    // so Anthropic tokens are only spent when the PM uploads a new copy.
    // Soft prompt-only decay: we tell Claude how old the deck is and instruct
    // it to weight conclusions less heavily as the document ages.
    if (newtonTechAtts.length > 0) {
      const newtonHash = hashAttachments(newtonTechAtts);
      const cached = await getCachedNewtonTechnical(newtonHash);
      let summary: string | null = null;
      let analyzedAtIso: string | null = null;
      if (cached) {
        summary = cached.summary;
        analyzedAtIso = cached.analyzedAt;
        console.log("Using cached Newton Technical analysis (PDF unchanged)");
      } else {
        console.log("New Newton Technical PDF detected — running vision analysis...");
        const fresh = await analyzeNewtonTechnical(newtonTechAtts);
        if (fresh && fresh.trim().length > 0) {
          await saveCachedNewtonTechnical(newtonHash, fresh.trim());
          summary = fresh.trim();
          analyzedAtIso = new Date().toISOString();
        }
      }
      if (summary && analyzedAtIso) {
        const ageDays = Math.max(
          0,
          Math.floor((Date.now() - new Date(analyzedAtIso).getTime()) / (24 * 60 * 60 * 1000))
        );
        // Decay guidance: <14d = fresh, 14-45d = mid, >45d = stale.
        const decayNote =
          ageDays <= 14
            ? "This presentation is fresh — treat its technical setup, levels, and sector calls as current."
            : ageDays <= 45
            ? `This presentation is ${ageDays} days old — directional bias and medium-term setup likely still valid, but treat specific price levels and short-term timing calls as dated. Cross-check against current quantitative data before relying.`
            : `This presentation is ${ageDays} days old — STALE. Use ONLY for high-level directional context (cycle view, structural themes). Do not cite specific price levels or near-term timing calls; they are likely obsolete. Defer to the live oscillator, sentiment, and breadth data for current positioning.`;
        newtonTechContext = `\n\n--- Mark Newton Technical Presentation (analyzed ${ageDays} day(s) ago) ---\n${decayNote}\n\n${summary}`;
      }
    }

    // Generic analyst/strategist reports dropbox. Identical hash-gated +
    // age-decay handling as the Newton deck — parse once, reuse the cached
    // summary across briefs until the file set changes.
    if (strategistReportAtts.length > 0) {
      const srHash = hashAttachments(strategistReportAtts);
      const cached = await getCachedStrategistReports(srHash);
      let summary: string | null = null;
      let analyzedAtIso: string | null = null;
      if (cached) {
        summary = cached.summary;
        analyzedAtIso = cached.analyzedAt;
        console.log("Using cached strategist-reports analysis (files unchanged)");
      } else {
        console.log("New strategist report(s) detected — running vision analysis...");
        const fresh = await analyzeStrategistReports(strategistReportAtts);
        if (fresh && fresh.trim().length > 0) {
          await saveCachedStrategistReports(srHash, fresh.trim());
          summary = fresh.trim();
          analyzedAtIso = new Date().toISOString();
        }
      }
      if (summary && analyzedAtIso) {
        const ageDays = Math.max(
          0,
          Math.floor((Date.now() - new Date(analyzedAtIso).getTime()) / (24 * 60 * 60 * 1000))
        );
        const decayNote =
          ageDays <= 14
            ? "These reports are fresh — treat their views, levels, and calls as current."
            : ageDays <= 45
            ? `These reports are ${ageDays} days old — directional theses likely still valid, but treat specific levels and short-term timing calls as dated. Cross-check against current data.`
            : `These reports are ${ageDays} days old — STALE. Use ONLY for high-level directional/thematic context. Do not cite specific levels or near-term calls; defer to live data for current positioning.`;
        strategistReportsContext = `\n\n--- Analyst / Strategist Reports (analyzed ${ageDays} day(s) ago) ---\n${decayNote}\n\n${summary}`;
      }
    }

    // Append screenshot context BEFORE the main text so it doesn't get
    // recency-bias advantage over the quantitative data. The textContent
    // already ends with portfolio holdings — screenshots are supplementary.
    const contentBlocks: Anthropic.Messages.ContentBlockParam[] = [
      { type: "text", text: oscContext + newtonTechContext + strategistReportsContext + "\n\n" + textContent },
    ];

    // Adaptive thinking ON (bounded — see callBriefModel): the brief reconciles
    // conflicting sources into ~25 fields that must agree with each other
    // (hedgingCall ↔ hedgingAnalysis ↔ checklist, topActionsDetail ↔
    // topActionsToday). If that run can't deliver JSON inside its budget, the
    // brief is regenerated once with thinking off rather than failing the day.
    type BriefJson = {
      hedgingCall?: { action?: string; reason?: string; strike?: unknown; tenor?: unknown };
      [key: string]: unknown;
    };
    const systemPrompt = cashDone ? BRIEF_PROMPT_NO_CASH : BRIEF_PROMPT;
    const secondsIn = () => ((Date.now() - routeStartedAt) / 1000).toFixed(0);
    const logCall = (label: string, message: Anthropic.Message) =>
      console.log(
        `[Brief] ${label} call: stop=${message.stop_reason} output_tokens=${message.usage.output_tokens} ` +
          `input_tokens=${message.usage.input_tokens} cache_read=${message.usage.cache_read_input_tokens ?? 0} ` +
          `at ${secondsIn()}s`,
      );

    // Tolerant parse (app/lib/json-repair). The previous repair only closed
    // unbalanced brackets, which fixes a TRUNCATED response but re-threw on
    // the more common failure: an unescaped quote inside prose ("the "higher
    // for longer" stance"), reported as `Expected ',' or '}' after property
    // value`. parseModelJson tries a plain JSON.parse first, so a well-formed
    // response takes exactly the path it always did.
    let parseResult: ModelJsonResult<BriefJson>;
    let primaryFailure: string | null = null;
    try {
      const message = await callBriefModel(
        { content: contentBlocks, system: systemPrompt, thinking: true, maxTokens: BRIEF_MAX_TOKENS_THINKING },
        routeStartedAt + BRIEF_PRIMARY_DEADLINE_MS,
      );
      logCall("thinking", message);
      if (message.stop_reason === "max_tokens") {
        console.warn("[Brief] thinking run hit max_tokens — JSON may be truncated or missing");
      }
      parseResult = parseModelJson<BriefJson>(briefText(message));
      if (!parseResult.ok) {
        primaryFailure = `${parseResult.error} (stop_reason ${message.stop_reason})`;
      }
    } catch (e) {
      // Only OUR deadline abort is retried here. Anything else (credit
      // exhaustion, a 400 from a bad attachment, auth) would fail the same way
      // again and is reported by the outer catch exactly as before.
      if (!(e instanceof Anthropic.APIUserAbortError)) throw e;
      primaryFailure = `cut off at the ${BRIEF_PRIMARY_DEADLINE_MS / 1000}s deadline`;
      parseResult = { ok: false, error: primaryFailure };
    }

    if (!parseResult.ok) {
      const primaryReason = primaryFailure ?? parseResult.error;
      console.warn(
        `[Brief] thinking run produced no usable JSON (${primaryReason}) — ` +
          `retrying once with thinking off at ${secondsIn()}s`,
      );
      const message = await callBriefModel(
        { content: contentBlocks, system: systemPrompt, thinking: false, maxTokens: BRIEF_MAX_TOKENS_FALLBACK },
        routeStartedAt + BRIEF_FALLBACK_DEADLINE_MS,
      ).catch((e) => {
        if (e instanceof Anthropic.APIUserAbortError) {
          throw new Error(
            `the brief could not be generated within the ${BRIEF_FALLBACK_DEADLINE_MS / 1000}s budget ` +
              `(thinking run: ${primaryReason}; retry without thinking was cut off too)`,
          );
        }
        throw e;
      });
      logCall("fallback (thinking off)", message);
      if (message.stop_reason === "max_tokens") {
        console.warn("[Brief] fallback response hit max_tokens — JSON may be truncated");
      }
      parseResult = parseModelJson<BriefJson>(briefText(message));
      if (!parseResult.ok) {
        // Log the failing region — the raw response is otherwise lost, and this
        // error is only reproducible by regenerating.
        console.error(
          "[Brief] JSON parse failed on the fallback run too:",
          parseResult.error,
          parseResult.excerpt ? `\n…${parseResult.excerpt}…` : ""
        );
        return NextResponse.json(
          { error: `Failed to parse brief response: ${parseResult.error}` },
          { status: 500 }
        );
      }
    }
    progress.mark("narrative");
    progress.finish();
    if (parseResult.repaired) console.log("[Brief] repaired malformed JSON from the model");
    const parsed = parseResult.value;

    // A full brief generation succeeded → the API key has credit. Clear any
    // prior "credits exhausted" flag (transition-only write, e.g. after the
    // PM swapped in a fresh key).
    void markAnthropicHealthy();

    // Deterministic backstop for the HOLD guardrail: HOLD means "keep the
    // existing protection unchanged" — with NO active hedge on the books there
    // is nothing to hold, so relabel to SKIP (both mean "don't change hedge
    // exposure this brief"; if the model wanted protection it would have said
    // ADD). Primary enforcement is the prompt; this catches the rare miss.
    if (parsed?.hedgingCall?.action === "HOLD" && activeHedges.length === 0) {
      const orig = parsed.hedgingCall.reason ? ` (was: ${parsed.hedgingCall.reason})` : "";
      parsed.hedgingCall = {
        ...parsed.hedgingCall,
        action: "SKIP",
        strike: undefined,
        tenor: undefined,
        reason: `No hedge on the books to hold — staying unhedged this session.${orig}`,
      };
      console.log("[Brief] hedgingCall HOLD→SKIP: no active hedge position on record");
    }

    // Policy backstop: no ADD unless the sentiment window is OPEN (never
    // hedge into fear). Same gate the checklist showed the model.
    if (parsed?.hedgingCall && hedgeChecklist.sentimentGate) {
      const r = enforceHedgeSentiment(parsed.hedgingCall, hedgeChecklist.sentimentGate);
      if (r.changed) {
        parsed.hedgingCall = r.call;
        console.log("[Brief] hedgingCall ADD→SKIP: sentiment window", hedgeChecklist.sentimentGate.window);
      }
    }

    // ── Computed cash score (SHADOW) — same inputs, same weights, added up by
    // the app so the number is reproducible. Returned beside the model's score
    // for comparison; the live action still follows the model until the two
    // have been compared over real briefs. See app/lib/cash-score.ts.
    const bo = (marketData as { breadthOverride?: { above50?: number; broadAbove50?: number; newLows?: number; upVolume?: number; downVolume?: number } }).breadthOverride;
    const upVol = typeof bo?.upVolume === "number" && typeof bo?.downVolume === "number" && bo.upVolume + bo.downVolume > 0 ? (bo.upVolume / (bo.upVolume + bo.downVolume)) * 100 : null;
    const numOrNull = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
    const cashScoreComputed = cashDone ? null : computeCashScore(
      {
        oscillator: numOrNull(forwardData?.spOscillator?.value ?? marketData.spOscillator),
        sp500Above50: numOrNull(forwardData?.breadth50Wk?.value ?? bo?.above50),
        broadAbove50: numOrNull(bo?.broadAbove50),
        newLows: numOrNull(bo?.newLows),
        upVolumePct: upVol,
        vix: fwdVix,
        vixWeekPct: vixWeekPctObj.value,
        fearGreed: numOrNull(forwardData?.fearGreed?.value ?? marketData.fearGreed),
        aaiiBullBear: numOrNull(forwardData?.aaiiBullBear?.value ?? marketData.aaiiBullBear),
        spx5dPct: numOrNull(forwardData?.spxWeek?.value),
      },
      (parsed?.cashDeploymentCall as { newtonState?: unknown } | undefined)?.newtonState,
    );
    if (cashScoreComputed?.score != null) {
      const modelScore = (parsed?.cashDeploymentCall as { score?: number } | undefined)?.score;
      console.log(`[Brief] cash score — model ${modelScore ?? "?"} vs computed ${cashScoreComputed.score} (${cashScoreComputed.action}); Newton state ${cashScoreComputed.newton?.state} = ${NEWTON_STATES[cashScoreComputed.newton!.state].points}`);
    }

    // Which number drives the live call: CASH_SCORE_LIVE_SOURCE in cash-score.ts.
    // "model" (today) keeps the model's score; "computed" swaps in the app's.
    // Applied BEFORE the window backstop so the backstop governs either way.
    if (CASH_SCORE_LIVE_SOURCE === "computed" && !cashDone && cashScoreComputed?.score != null && cashScoreComputed.action && parsed?.cashDeploymentCall) {
      const call = parsed.cashDeploymentCall as { action?: string; score?: number; window?: string };
      const modelSaid = { action: call.action, score: call.score };
      (parsed as Record<string, unknown>).cashDeploymentCall = {
        ...call,
        score: cashScoreComputed.score,
        action: cashScoreComputed.action,
        ...(call.action !== cashScoreComputed.action ? { window: cashScoreComputed.action === "DEPLOY" ? "Deploy now" : cashScoreComputed.action === "DEPLOY_PARTIAL" ? "Deploy half now" : "Re-check next session" } : {}),
        modelSaid,
      };
    }

    // Calendar backstop on the cash call (mirrors the HOLD→SKIP guard): the
    // prompt states the rule, this enforces it. The model's score is kept.
    if (cashDone) {
      // Installment already in: drop any call the model produced anyway.
      delete (parsed as Record<string, unknown>).cashDeploymentCall;
    } else {
      const guarded = applyWindowBackstop(parsed?.cashDeploymentCall as { action?: string; reason?: string } | undefined, cashWindow);
      if (guarded.changedFrom && guarded.call) {
        (parsed as Record<string, unknown>).cashDeploymentCall = guarded.call;
        console.log(`[Brief] cashDeploymentCall ${guarded.changedFrom}→${guarded.call.action}: ${cashWindow.tradingDaysLeft} trading day(s) left in the window`);
      }
    }

    const now = new Date();
    // The regime label is AUTHORITATIVE from the consolidated composite — the
    // brief never sets its own. We ignore whatever Claude returned for
    // marketRegime (its disagreement lives in regimeVerdict) and stamp the one
    // consolidated label, so the brief always matches the chip and dashboard.
    const finalRegime = consolidatedRegime;

    // Score + drivers shown next to the regime pill must match the SAME source
    // as the label. When the consolidated composite is available, derive a
    // signed net (risk-on minus risk-off votes) and its signal breakdown from
    // it; only fall back to the forward classifier when the composite is cold.
    let regimeScore = classification.score;
    let regimeSignals = classification.signals;
    if (marketRegime?.composite?.signals?.length) {
      const sig = marketRegime.composite.signals;
      const on = sig.filter((s) => s.direction === "risk-on").length;
      const off = sig.filter((s) => s.direction === "risk-off").length;
      regimeScore = on - off;
      regimeSignals = sig
        .filter((s) => s.direction !== "neutral")
        .map((s) => `${s.name} (${s.detail})`);
    }

    return NextResponse.json({
      // Header date + cache key both in US-Eastern (the trading day), so an
      // evening regeneration never shows or caches under tomorrow's date.
      date: easternLongDate(now),
      dateISO: easternToday(now),
      generatedAt: now.toISOString(),
      marketData,
      regimeScore,
      regimeSignals,
      forwardLooking: forwardData,
      ...parsed,
      marketRegime: finalRegime,
      // Structured live sector performance for the UI tile grid (not AI-generated).
      sectorPerformance: sectorPerf.sectors,
      // Structured forward event calendar (Phase 01) — the UI renders the
      // event strip from this deterministically; catalystWatch (in ...parsed)
      // is the model's interpretation of it. Null when the build failed.
      catalystCalendar,
      // Regime-transition gauge (Phase 02) — leaning + tells for the chip.
      // Null when no regime snapshot was cached.
      regimeTransition,
      // Structured hedge-entry checklist — the SAME evidence the model was
      // shown (single source in computeHedgeChecklist), so the Hedging tile
      // can render the receipts behind the ADD/HOLD/SKIP call.
      hedgeChecklist,
      // Full structured data basis (live premium table, WoW/MoM trend,
      // percentile buckets, VVIX) — the tile's expandable no-black-box panel.
      // Null when the CBOE fetch failed this run.
      hedgingDetail: hedgingCosts.detail,
      // Active hedge positions at generation time — lets the tile show the
      // ground-truth protection status the HOLD/ADD/SKIP call was based on.
      activeHedges,
      // Deployment-window state behind the cash call's calendar backstop.
      cashWindow,
      // This month's logged deployments (drives the tile's "deployed" state).
      cashDeployment: cashState,
      // App-computed cash score, in shadow beside the model's (app/lib/cash-score.ts).
      cashScoreComputed,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Morning brief API error:", message, error);
    // Flag credit/billing exhaustion so the nav surfaces it (the Brief is a
    // daily-run path, so this catches a depleted balance promptly).
    if (isCreditError(error)) await recordAnthropicCreditError(`Brief: ${message}`);
    // The Anthropic SDK / Node web APIs surface malformed base64 as
    // "The string did not match the expected pattern." — translate that
    // into something actionable so the user knows to check attachments.
    const userMessage = /did not match the expected pattern/i.test(message)
      ? "One of the attached screenshots has a malformed image payload. Remove recently added screenshots (Equity Flows / Newton) and re-upload, then try again."
      : `Failed to generate morning brief: ${message}`;
    return NextResponse.json(
      { error: userMessage },
      { status: 500 }
    );
  }
}
