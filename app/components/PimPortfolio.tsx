"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { bucketTests, bucketOf, holdingBucket, modelBucketLookup } from "@/app/lib/sleeve-targets";
import { tickerMatch } from "@/app/lib/rebalance";
import { ZERO_SCORES as ALL_ZERO_SCORES } from "@/app/lib/types";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import type {
  PimModelGroup,
  PimProfileType,
  PimProfileWeights,
  PimPortfolioPositions,
  PimPosition,
  PimTransaction,
  PimPortfolioState,
  PimHolding,
  PimModelGroupState,
  PimAssetClass,
  PimModelData,
} from "@/app/lib/pim-types";
import type { Stock, InstrumentType, ScoreKey } from "@/app/lib/types";
import { displayTicker } from "@/app/lib/ticker";

// Every category at 0 — one shared literal (types.ts) so a new category can't break this file.
const ZERO_SCORES = ALL_ZERO_SCORES;
import { useStocks } from "@/app/lib/StockContext";
import { CollapsibleSection } from "@/app/components/CollapsibleSection";
import { SkeletonTable } from "@/app/components/Skeleton";
import { AppIcon } from "@/app/components/AppIcon";
import { EmptyState } from "@/app/components/EmptyState";
import { Explain } from "@/app/components/Explain";
import { StatStrip } from "@/app/components/StatStrip";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { isMarketOpenOrAfterET } from "@/app/lib/market-hours";
import { apportionColumn, fmtPct2, sameAtDisplay } from "@/app/lib/display-weights";
import { planTrade } from "@/app/lib/trade-plan";
import { checkSwitches, isBlankSwitch, pricesAfterSwitches, normalizeBuyTicker, switchReachesGroup, type SwitchDraft, type SwitchKind } from "@/app/lib/rebalance-switch";
import {
  carriedRebalancePrice, checkQueue, checkTicket, coreBookIntake, shiftTargetsToCore, spreadProceeds, defaultBuyCurrency, filledSells, isBlankTicket, isFundCode, moveWeightToBuy, sameName,
  sellPct, symbolCurrency, verifySaved, type TicketSell, type TradeTicket,
} from "@/app/lib/trade-ticket";
import { etDay, stampBooks } from "@/app/lib/fund-price-confirm";
import { FundPricesToConfirm } from "./FundPricesToConfirm";
import { allowedBackdates, backdateLabel, prevWeekday as prevTradingDay } from "@/app/lib/rebalance-backdate";
import { getTodayET } from "@/app/lib/market-hours";
import { renderPositioningPng, type PositioningSnapshot } from "@/app/lib/positioning-image";

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** One leg as the executor takes it: at most one name sold, at most one
 *  bought. A Buy / Sell ticket (app/lib/trade-ticket.ts) becomes one of these
 *  per name sold; a switch inside a rebalance is always one. */
type QueuedTrade = {
  id: string;
  sellSymbol: string;
  sellPrice: string;
  sellPercent: string;
  buyTicker: string;
  buyPrice: string;
  buyName: string;
  /** Model group ids this trade does NOT apply to. Defaults to the auto-rule
   *  exclusion (No US Situs when the buy is US-listed/USD); user-overridable
   *  via the checkboxes in the buy ticket. An unticked model is left
   *  COMPLETELY untouched — no sell, no buy, no position change, no
   *  transaction row. (The old semantics executed the sell leg there and
   *  redistributed the freed weight, skewing sleeves the PM had opted out
   *  of.) */
  excludedGroupIds: string[];
  /** Which model sleeve the bought security belongs to. Defaults from the
   *  sold holding's class (switches) or a name heuristic (pure buys); shown
   *  as an explicit selector in the buy ticket so a bond fund can never be
   *  silently filed under equity. The executor REQUIRES buy class === sold
   *  class on a switch — a cross-class switch is an asset-mix change, which
   *  profile allocations own, not weightInClass. */
  buyAssetClass: PimAssetClass;
  /** Trading currency of the bought name when it is KNOWN; when absent the
   *  executor works it out from the symbol (symbolCurrency). */
  buyCurrency?: "CAD" | "USD";
  /** The three below are set for a FUND or ETF bought with a sale's proceeds.
   *  buyBucket: the bought fund takes the sold fund's bucket (Core stays
   *  Core, Managed Alpha stays Managed Alpha), on the model holding and, when
   *  its stock record has none, as that record's designation.
   *  buyInstrumentType: stock / ETF / mutual fund as already looked up, so a
   *  failed name lookup at execution cannot file a fund as a stock.
   *  replaceOnly: the bought name only REPLACES the sold name where it is
   *  held; it is not added (at a zero weight) to models that never held it. */
  buyBucket?: "core" | "thematic";
  /** Managed Alpha sold into a fund the models hold as Core: the name joins as
   *  Core, the bucket targets shift, and the Alpha / Managed Alpha books spread
   *  the proceeds over what they still hold instead of buying a Core name. */
  intoCore?: boolean;
  /** A fund bought at the latest price; corrected once the day's is published. */
  buyPriceEstimated?: boolean;
  buyInstrumentType?: InstrumentType;
  replaceOnly?: boolean;
};
const blankSell = (): TicketSell => ({ symbol: "", price: "", percent: "100" });
function newTrade(): TradeTicket {
  return { id: generateId(), sells: [blankSell()], buyTicker: "", buyPrice: "" };
}

/** Default sleeve for a bought security, from its name/ticker. Mirrors the
 *  keyword set in StockContext.detectAssetClass. Only a DEFAULT — the buy
 *  ticket shows the result as an editable selector. */
function guessAssetClass(name: string, ticker: string): PimAssetClass {
  const s = `${name || ""} ${ticker || ""}`.toLowerCase();
  if (/bond|fixed income|aggregate|treasur/.test(s)) return "fixedIncome";
  if (/premium yield|premium incom|covered call|option income|option writing|alternative|hedge/.test(s)) return "alternative";
  return "equity";
}

/** Redistribute weight freed inside a NON-EQUITY sleeve to that sleeve's
 *  remaining holdings, proportional to their current weights. Equity has the
 *  Core-absorbs-residual rule (rebalanceStockWeights); fixed income and
 *  alternatives have no Core sleeve, so the sleeve must rebalance itself or
 *  the class sum breaks and the trade guard aborts.
 *
 *  `holdings` is the FULL group holdings list with the sold holding already
 *  trimmed/removed. Returns the adjusted list, or null when no sibling in the
 *  sleeve can absorb the weight (sole-holding sleeve) — callers must treat
 *  null as "cannot be expressed in the model" and either warn or abort. */
function redistributeWithinClass(
  holdings: PimHolding[],
  assetClass: PimAssetClass,
  excludeSymbol: string,
  freed: number,
): PimHolding[] | null {
  if (freed <= 0) return holdings;
  const siblings = holdings.filter(
    (h) => h.assetClass === assetClass && !symbolEq(h.symbol, excludeSymbol) && h.weightInClass > 0,
  );
  const siblingTotal = siblings.reduce((s, h) => s + h.weightInClass, 0);
  if (siblings.length === 0 || siblingTotal <= 0) return null;
  return holdings.map((h) =>
    siblings.includes(h)
      ? { ...h, weightInClass: h.weightInClass + freed * (h.weightInClass / siblingTotal) }
      : h,
  );
}

/** US-situs detection for the No-US-Situs tax mandate. A security is US-situs
 *  (and therefore ineligible for the No US Situs model) when it is US-listed:
 *  priced in USD with no Canadian listing suffix (.TO/-T/.NE/.U) and not a
 *  FUNDSERV mutual-fund code. Canadian USD ETFs (.U) and FUNDSERV funds are
 *  NOT US-situs. Used to seed the auto-exclusion in the buy ticket. */
function isUsSitusTicker(ticker: string, currency?: string): boolean {
  const t = (ticker || "").trim().toUpperCase();
  if (!t) return false;
  // Canadian listing suffixes → never US-situs
  if (/\.TO$/.test(t) || /-T$/.test(t) || /\.NE$/.test(t) || /\.U$/.test(t)) return false;
  // FUNDSERV codes (Canadian mutual funds) → never US-situs
  if (isFundservCode(t)) return false;
  // Anything left that is USD-denominated is US-listed → US-situs.
  // If currency is unknown, treat a plain (suffix-less, non-FUNDSERV) symbol
  // as US-listed since that's the dominant case for bare tickers here.
  return currency ? currency.toUpperCase() === "USD" : true;
}

const NO_US_SITUS_GROUP_ID = "no-us-situs";

/** Symbol comparison tolerant of the -T / .TO Canadian listing variants, which
 *  are NOT normalized at the storage layer (see CLAUDE.md). */
const symbolEq = (a: string, b: string): boolean => {
  const n = (x: string) => (x || "").toUpperCase().replace(/-T$/, ".TO");
  return n(a) === n(b);
};

/** True when a symbol trades in US dollars (rule: symbolCurrency). `models`
 *  supplies the currency of a mutual fund code, which carries no suffix. */
const tickerIsUsd = (sym: string, models?: PimModelData): boolean => symbolCurrency(sym, models) === "USD";

/**
 * Abort-guard shared by both model-write paths (full switch and partial sell).
 *
 * Every touched group's per-asset-class weightInClass must still sum to ~100%.
 * Both paths preserve the invariant by construction, so this should never
 * fire — but if it ever did, persisting would corrupt model weights, so the
 * trade aborts and persists NOTHING.
 *
 * Compared against the PRE-trade sums, not against 100% in the absolute. The
 * absolute check once turned a pre-existing problem into a permanent block on
 * all trading: a switch was aborted because an untouched fixed-income sleeve
 * in another group already summed to 150%, which the trade neither caused nor
 * could fix. The guard exists to stop a trade CORRUPTING weights, so it asks
 * whether this trade made things worse — a sleeve already broken and no worse
 * for the trade is reported, not blocked.
 *
 * Returns an error string to abort with, or null when it is safe to persist.
 */
function assertClassSumsSafe(
  beforeGroups: PimModelGroup[],
  afterGroups: PimModelGroup[],
  affectedGroupIds: Set<string>,
): string | null {
  const ASSET_CLASSES: PimHolding["assetClass"][] = ["equity", "fixedIncome", "alternative"];
  const TOL = 0.005;
  const classSum = (holdings: PimHolding[], ac: PimHolding["assetClass"]) => {
    const inClass = holdings.filter((h) => h.assetClass === ac);
    return inClass.length === 0 ? null : inClass.reduce((s, h) => s + h.weightInClass, 0);
  };
  const preExisting: string[] = [];
  for (const g of afterGroups) {
    if (!affectedGroupIds.has(g.id)) continue;
    const before = beforeGroups.find((x) => x.id === g.id);
    for (const ac of ASSET_CLASSES) {
      const after = classSum(g.holdings, ac);
      if (after == null) continue;
      const beforeSum = before ? (classSum(before.holdings, ac) ?? 1) : 1;
      const wasOff = Math.abs(beforeSum - 1) > TOL;
      if (Math.abs(after - 1) <= TOL) continue;
      if (!wasOff) {
        return `Aborted: this trade would leave ${g.name} ${ac} at ${(after * 100).toFixed(2)}% (expected 100%). No model changes persisted.`;
      }
      if (Math.abs(after - 1) > Math.abs(beforeSum - 1) + 1e-9) {
        return `Aborted: ${g.name} ${ac} was already at ${(beforeSum * 100).toFixed(2)}% and this trade would push it to ${(after * 100).toFixed(2)}%. No model changes persisted.`;
      }
      preExisting.push(`${g.name} ${ac} ${(after * 100).toFixed(2)}%`);
    }
  }
  if (preExisting.length > 0) {
    // Not fatal to this trade, but it must not pass unnoticed — the sleeve is
    // genuinely wrong and needs repairing.
    console.warn(
      "[buy/sell] pre-existing model weight problems, untouched by this trade:",
      preExisting.join("; "),
    );
  }
  return null;
}

/**
 * Post-write reconciliation: does the book agree with the model?
 *
 * Run after every executed trade against the state that was just persisted.
 * The recurring failure in this feature is not a bad number, it is a SILENT
 * divergence between pm:pim-models and pm:pim-positions — a position with no
 * model holding (invisible on Positioning, which iterates model holdings) or
 * a model holding with no units (contributes nothing to performance). Both
 * have shipped to production undetected more than once. Neither is allowed to
 * pass quietly again.
 *
 * Only groups that actually carry position records are checked; the models
 * that aren't position-tracked would otherwise report every holding as
 * unitless.
 */
function reconcileModelsVsPositions(
  models: PimModelData,
  positions: PimPortfolioPositions[],
  tickerEq: (a: string, b: string) => boolean,
): string[] {
  const problems: string[] = [];
  const trackedGroupIds = new Set(positions.map((p) => p.groupId));

  for (const pp of positions) {
    const group = models.groups.find((g) => g.id === pp.groupId);
    if (!group) continue;
    for (const pos of pp.positions) {
      if (pos.units <= 0) continue;
      if (!group.holdings.some((h) => tickerEq(h.symbol, pos.symbol))) {
        problems.push(
          `${pos.symbol}: ${pos.units.toFixed(2)} units in ${group.name}/${pp.profile} but it is NOT a holding in that model — it will not appear on Positioning.`,
        );
      }
    }
  }

  for (const group of models.groups) {
    if (!trackedGroupIds.has(group.id)) continue;
    for (const h of group.holdings) {
      if (h.weightInClass <= 0) continue;
      const anyUnits = positions.some(
        (pp) => pp.groupId === group.id && pp.positions.some((p) => tickerEq(p.symbol, h.symbol) && p.units > 0),
      );
      if (!anyUnits) {
        problems.push(
          `${h.symbol}: ${group.name} targets ${(h.weightInClass * 100).toFixed(2)}% of class but holds 0 units — it contributes nothing to performance.`,
        );
      }
    }
  }
  return problems;
}

/** Compact "Xm ago" / "Xh ago" relative-time formatter for tile freshness
 *  labels. Falls back to a full date+time string past 24 hours so the
 *  number doesn't grow unwieldy. Returns "" on invalid input so callers
 *  can gate rendering on truthy. */
function formatRelTimeShort(iso: string | undefined | null): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const diffMs = Date.now() - t;
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(t).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  });
}

function isFundservCode(ticker: string): boolean {
  return /^[A-Z]{2,4}\d{2,5}$/i.test(ticker);
}

function symbolToTicker(symbol: string): string {
  if (symbol.endsWith("-T")) return symbol.replace(/-T$/, ".TO");
  return symbol;
}

const PROFILE_LABELS: Record<PimProfileType, string> = {
  conservative: "Conservative",
  balanced: "Balanced",
  growth: "Growth",
  allEquity: "All-Equity",
  alpha: "Alpha",
  core: "Core",
  thematic: "Managed Alpha",
  stocks: "Stocks",
};

// ── Workspace control vocabulary (see design-pro/BUILD-BRIEF.md) ──
const BTN_SECONDARY = "inline-flex h-9 items-center gap-1.5 rounded-control border border-line bg-surface px-3.5 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_PRIMARY = "inline-flex h-9 items-center gap-1.5 rounded-control bg-accent px-3.5 text-[13.5px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";
const BTN_ICON = "grid h-9 w-9 place-items-center rounded-control border border-line bg-surface text-ink-2 hover:bg-surface-hover";
const INPUT = "h-9 rounded-control border border-line bg-surface px-3 text-[13.5px] text-ink outline-none focus:border-accent-border";
const MENU_ITEM = "flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] text-ink-2 hover:bg-surface-hover hover:text-ink disabled:opacity-50";

/** Display threshold for "outside tolerance" (0.5pp of portfolio weight):
 *  colours the drift bar/figure warn and feeds the footer count. Render-only —
 *  no rebalance or trade path reads it. */
const DRIFT_TOLERANCE = 0.005;

/** One row of the rebalance preview (previous-close basis). */
type RebalanceRow = {
  symbol: string;
  currency: "CAD" | "USD";
  isMF: boolean;
  action: "BUY" | "SELL" | "HOLD";
  modelPct: number;
  pcCurrentPct: number;
  pcDrift: number;
  units: number;
  targetUnits: number;
  deltaUnits: number;
  deltaValueCad: number;
  pcPrice: number;
  costCad: number;
};

/** "C$1,284,410" — whole dollars for meta text. */
/** "1,284,410" — whole dollars for table cells (currency lives in the header). */
function fmtN0(v: number): string {
  return Math.round(v).toLocaleString("en-CA");
}

/** Centre-ticked drift bar: fill grows right for overweight, left for under.
 *  `drift` is in percentage points; `scalePp` fills half the track. */
function DriftBar({ drift, scalePp, warn }: { drift: number | null; scalePp: number; warn: boolean }) {
  const w = drift == null ? 0 : Math.min(50, (Math.abs(drift) / scalePp) * 50);
  return (
    // Fluid rather than a hard 120px: a fixed width set the column's minimum
    // and pushed the whole table sideways in the narrow two-up column.
    <div className="relative h-1.5 w-full min-w-[64px] max-w-[120px] rounded-[3px] bg-surface-2">
      <span className="absolute -top-0.5 left-1/2 h-2.5 w-px bg-ink-faint" aria-hidden />
      {drift != null && w > 0 && (
        <i
          className={`absolute top-0 block h-1.5 rounded-[3px] ${warn ? "bg-warn" : "bg-ink-3"}`}
          style={drift > 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }}
        />
      )}
    </div>
  );
}

type ClassWeights = { equity: number; fixedIncome: number; alternatives: number; cash: number };

/** Categorical palette for the asset-class donut. Deliberately NOT the
 *  semantic pos/neg/warn tokens (those mean sign and tolerance elsewhere on
 *  this page) — these are muted hues drawn from the same family as
 *  `sectorColors.ts`, which covers GICS sectors and so has no asset-class
 *  entries to reuse. Applied inline as hex so the SVG stays independent of
 *  the Tailwind token layer, exactly as the sector palette does. */
const CLASS_HEX: Record<"equity" | "fixedIncome" | "alternatives" | "cash", string> = {
  equity: "#5a8fd0",       // muted blue
  fixedIncome: "#55aaaa",  // muted teal
  alternatives: "#a578c4", // muted purple
  cash: "#9aa3b0",         // neutral slate
};

/** Allocation panel — a live asset-class donut beside the target-vs-live rows.
 *  Both halves read the SAME apportioned figures (2dp contract shared with the
 *  holdings tables), so the slice labels, the Live column and the per-holding
 *  columns can never disagree by a rounding step. Pure render: the weights are
 *  handed in, nothing here computes or persists allocation. */
function AllocationPanel({ live, target, stacked = false }: { live: ClassWeights; target: ClassWeights; /** In the side rail: the chart above the rows, never beside them. */ stacked?: boolean }) {
  const rows = ([
    { key: "equity", label: "Equity" },
    { key: "fixedIncome", label: "Fixed income" },
    { key: "alternatives", label: "Alternatives" },
    { key: "cash", label: "Cash" },
  ] as const)
    .map((c) => ({ ...c, liveW: live[c.key] ?? 0, targetW: target[c.key] ?? 0 }))
    .filter((s) => s.liveW > 0.0001 || s.targetW > 0.0001);
  const liveTotal = rows.reduce((acc, s) => acc + s.liveW, 0);
  // Render live weights once prices are in; before that fall back to target
  // so the panel isn't blank.
  const usingLive = liveTotal > 0.0001;

  if (rows.length === 0) {
    return (
      <section className="panel animate-panel-in">
        <div className="panel-h">
          <span className="t-mark bg-hub-portfolio" aria-hidden />
          <span className="t">Allocation</span>
        </div>
        <div className="px-3.5 py-3 text-[12px] text-ink-3">No allocation data for this model.</div>
      </section>
    );
  }

  const dLive = apportionColumn(rows.map((r) => r.liveW), 1);
  const dTgt = apportionColumn(rows.map((r) => r.targetW), 1);
  // The donut shows what is actually held once prices are in; before that it
  // shows the target, and the caption says which.
  const slices = rows
    .map((s, i) => ({
      key: s.key,
      label: s.label,
      hex: CLASS_HEX[s.key],
      value: (usingLive ? dLive.values[i] : dTgt.values[i]) ?? 0,
    }))
    .filter((s) => s.value > 0.00005);
  const sliceTotal = slices.reduce((acc, s) => acc + s.value, 0);
  // Largest slice, for the donut's centre label. `slices` is non-empty whenever
  // `rows` is (apportionColumn sums to 1), but stay defensive rather than
  // indexing blind.
  const dominant = slices.length > 0
    ? slices.reduce((best, s) => (s.value > best.value ? s : best), slices[0])
    : null;

  // Donut geometry. Stroke-dasharray on concentric circles rather than path
  // arcs: no trigonometry, no seams, and a single slice at 100% draws as a
  // clean ring instead of a degenerate arc.
  const R = 54;
  const CIRC = 2 * Math.PI * R;
  const GAP = slices.length > 1 ? 2 : 0; // user units of hairline between slices
  let offset = 0;
  const arcs = slices.map((s) => {
    const frac = sliceTotal > 0 ? s.value / sliceTotal : 0;
    const full = frac * CIRC;
    // Only trim for the separator when the slice is comfortably longer than it,
    // so a 0.4% sleeve still draws instead of vanishing into the gap.
    const len = full > GAP * 2 ? full - GAP : full;
    const arc = { ...s, len, dashOffset: -offset };
    offset += full;
    return arc;
  });

  return (
    <section className="panel animate-panel-in">
      <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
        <span className="t-mark bg-hub-portfolio" aria-hidden />
        <span className="t">Allocation</span>
        <span className="m min-w-0 break-words">{usingLive ? "live mix · target vs live" : "target · awaiting prices"}</span>
      </div>
      {/* Chart + legend on the left, the target/live/drift rows on the right.
          Both columns are min-w-0 so a long class name wraps rather than
          pushing its neighbour; nothing here can scroll sideways. */}
      <div className={`grid grid-cols-1 items-start gap-x-6 gap-y-4 px-3.5 pb-3.5 pt-3 ${stacked ? "" : "lg:grid-cols-[minmax(0,auto)_minmax(0,1fr)]"}`}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-3">
          <svg
            viewBox="0 0 140 140"
            className="h-[140px] w-[140px] shrink-0"
            role="img"
            aria-label={`Asset allocation: ${slices.map((s) => `${s.label} ${fmtPct2(s.value)}`).join(", ")}`}
          >
            <circle cx="70" cy="70" r={R} fill="none" stroke="var(--color-surface-2)" strokeWidth="20" />
            <g transform="rotate(-90 70 70)">
              {arcs.map((a) => (
                <circle
                  key={a.key}
                  cx="70"
                  cy="70"
                  r={R}
                  fill="none"
                  stroke={a.hex}
                  strokeWidth="20"
                  strokeDasharray={`${a.len} ${Math.max(0, CIRC - a.len)}`}
                  strokeDashoffset={a.dashOffset}
                />
              ))}
            </g>
            {/* Centre = the class the book is actually in, so the headline
                answer is readable without tracing a slice to the legend. */}
            {dominant && (
              <>
                <text x="70" y="66" textAnchor="middle" className="fill-[var(--color-ink-3)] text-[10px]">
                  {dominant.label}
                </text>
                <text x="70" y="82" textAnchor="middle" className="fill-[var(--color-ink)] font-mono text-[13px] font-medium">
                  {fmtPct2(dominant.value)}
                </text>
              </>
            )}
          </svg>
          {/* Legend = the slice labels. Every slice carries its class name and
              percentage with the matching swatch. */}
          <ul className="stagger flex min-w-0 flex-col gap-1.5">
            {slices.map((s, i) => (
              <li
                key={s.key}
                style={{ "--i": Math.min(i + 1, 8) } as React.CSSProperties}
                className="flex min-w-0 items-baseline gap-2 text-[12.5px]"
              >
                <span
                  aria-hidden
                  className="mt-[3px] h-2.5 w-2.5 shrink-0 self-start rounded-[2px]"
                  style={{ background: s.hex }}
                />
                <span className="min-w-0 break-words text-ink-2">{s.label}</span>
                <span className="ml-auto shrink-0 pl-2 font-mono font-medium text-ink">{fmtPct2(s.value)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="stagger grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,64px)_minmax(0,64px)_minmax(0,68px)] items-center gap-x-3 gap-y-2 text-[12.5px]">
          <span className="text-[11px] text-ink-3">Asset class</span>
          <span className="text-right text-[11px] text-ink-3">Target</span>
          <span className="text-right text-[11px] text-ink-3">Live</span>
          <span className="text-right text-[11px] text-ink-3">Drift</span>
          {rows.map((s, i) => {
            const liveV = dLive.values[i] ?? 0;
            const tgtV = dTgt.values[i] ?? 0;
            const drift = liveV - tgtV;
            const flat = sameAtDisplay(liveV, tgtV);
            const barW = (usingLive ? liveV : tgtV) * 100;
            const st = { "--i": Math.min(i + 1, 8) } as React.CSSProperties;
            return (
              <React.Fragment key={s.key}>
                <span style={st} className="flex min-w-0 flex-col gap-1">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span aria-hidden className="mt-[3px] h-2.5 w-2.5 shrink-0 self-start rounded-[2px]" style={{ background: CLASS_HEX[s.key] }} />
                    <span className="min-w-0 break-words text-ink-2">{s.label}</span>
                  </span>
                  <span className="h-1 min-w-0 overflow-hidden rounded-[2px] bg-surface-2">
                    <i className="block h-full" style={{ width: `${Math.max(0, Math.min(100, barW))}%`, background: CLASS_HEX[s.key] }} />
                  </span>
                </span>
                <span style={st} className="text-right font-mono text-ink-3">{fmtPct2(tgtV)}</span>
                <span style={st} className="text-right font-mono text-ink">{usingLive ? fmtPct2(liveV) : "—"}</span>
                <span style={st} className={`text-right font-mono ${!usingLive || flat ? "text-ink-3" : drift > 0 ? "text-pos" : "text-neg"}`}>
                  {!usingLive || flat ? "—" : `${drift > 0 ? "+" : ""}${fmtPct2(drift)}`}
                </span>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function pct(v: number): string {
  return fmtPct2(v);
}

function fmtCurrency(v: number): string {
  return v.toLocaleString("en-CA", { style: "currency", currency: "CAD", minimumFractionDigits: 2 });
}


function fmtGainLoss(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

type SortField = "symbol" | "name" | "units" | "price" | "value" | "acb" | "modelPct" | "currentPct" | "drift" | "gainLoss";
type SortDir = "asc" | "desc";

/** Sort-direction chevron for the holdings table header. Defined at module
 *  scope (not inside the component) so it isn't re-created every render —
 *  takes the active sortField/sortDir as props. */
function SortIcon({ field, sortField, sortDir }: { field: SortField; sortField: SortField; sortDir: SortDir }) {
  if (sortField !== field) return <AppIcon name="sortAsc" size={11} className="text-ink-faint" />;
  return <AppIcon name={sortDir === "asc" ? "sortAsc" : "sortDesc"} size={11} className="text-ink-2" />;
}

const POS_CLASS_LABELS: Record<PimAssetClass, string> = {
  fixedIncome: "Fixed Income",
  equity: "Equities",
  alternative: "Alternatives",
};

/** Same header colours as the Models tab so the two pages read as one system. */
const POS_CLASS_COLORS: Record<PimAssetClass, { header: string; border: string }> = {
  fixedIncome: { header: "bg-accent-soft text-accent", border: "border-l-accent" },
  equity: { header: "bg-pos-soft text-pos", border: "border-l-pos" },
  alternative: { header: "bg-warn-soft text-warn", border: "border-l-warn" },
};

type HoldingRow = {
  symbol: string;
  name: string;
  currency: "CAD" | "USD";
  assetClass: PimAssetClass;
  units: number;
  price: number;        // market price in instrument currency
  priceCad: number;     // market price converted to CAD
  costBasis: number;    // cost per unit in CAD (user inputs in CAD)
  costBasisCad: number; // same as costBasis (no FX conversion needed)
  value: number;        // market value in instrument currency
  valueCad: number;     // market value in CAD (for weight calculation)
  costValue: number;    // total cost in instrument currency
  costValueCad: number; // total cost in CAD (ACB)
  modelPct: number;
  currentPct: number;
  driftPct: number;
  gainLoss: number;
  /** True when Gain % is from the SIA transaction log; false = this book's own cost. */
  gainFromSia?: boolean;
  action: "BUY" | "SELL" | "HOLD";
  /** Units are held but the group's model has no holding for this symbol.
   *  Such a row has no model target and would not exist at all before the
   *  orphan pass was added — it was simply invisible. */
  isOrphan?: boolean;
};

type Props = {
  groups: PimModelGroup[];
};

export function PimPortfolio({ groups }: Props) {
  const { uiPrefs, setUiPref, stocks, pimPortfolioState, updatePimPortfolioState, reloadPimPortfolioState, getGroupState, addStock, scoredStocks, pimModels, updatePimModels, moveBucket, rebalanceStockWeights, updateStockFields, reloadPimModels, loading } = useStocks();

  const selectedGroupId = "pim";
  // Version (profile) is shared via the URL (?version=) so the header selector
  // in PortfolioTabs drives the Positioning tab too. Falls back to allEquity.
  const searchParams = useSearchParams();
  const urlVersion = searchParams.get("version");
  const [selectedProfile, setSelectedProfile] = useState<PimProfileType>(
    (urlVersion as PimProfileType) || "allEquity",
  );
  useEffect(() => {
    if (urlVersion && urlVersion !== selectedProfile) {
      setSelectedProfile(urlVersion as PimProfileType);
    }
  }, [urlVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const [positions, setPositions] = useState<PimPortfolioPositions[]>([]);
  // Refs that mirror the live state for use inside the Buy / Sell
  // multi-trade loop. React's setState is async — back-to-back trades
  // inside one Execute All click otherwise read stale closure values
  // and clobber each other's writes. These refs are updated
  // SYNCHRONOUSLY alongside each setState call so the next trade in
  // the queue sees the post-previous-trade state.
  const pimModelsRef = useRef(pimModels);
  const positionsRef = useRef<PimPortfolioPositions[]>([]);
  const pimPortfolioStateRef = useRef(pimPortfolioState);
  useEffect(() => { pimModelsRef.current = pimModels; }, [pimModels]);
  useEffect(() => { positionsRef.current = positions; }, [positions]);
  useEffect(() => { pimPortfolioStateRef.current = pimPortfolioState; }, [pimPortfolioState]);
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  // Tracks when the most recent price fetch completed so the Positioning
  // summary tiles can surface a "Prices · Xm ago" indicator. Pure UI
  // signal — not persisted, not used for any math.
  const [pricesFetchedAt, setPricesFetchedAt] = useState<string | null>(null);
  const [prevCloses, setPrevCloses] = useState<Record<string, number>>({});
  const [usdCadRate, setUsdCadRate] = useState<number>(1.0);
  const [prevCloseUsdCad, setPrevCloseUsdCad] = useState<number>(1.0);
  const [pricesLoading, setPricesLoading] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editPositions, setEditPositions] = useState<PimPosition[]>([]);
  // Weights-only Positioning: edit mode takes each name's LIVE weight (% of
  // the book) — the engine's notional units are derived on save.
  const [editWeights, setEditWeights] = useState<Record<string, string>>({});
  const editWeightsStart = useRef<Record<string, string>>({});
  const [editError, setEditError] = useState("");
  const [saving, setSaving] = useState(false);

  // Rebalance & Buy/Sell state
  const [showRebalance, setShowRebalance] = useState(false);
  const [showSwitch, setShowSwitch] = useState(false);
  // Rebalance prices are shared across profiles (cross-model price sharing)
  const [rebalancePrices, setRebalancePrices] = useState<Record<string, string>>({});
  /** Symbols the latest staged-model apply removed from the PIM model
   *  (pm:model-drafts history[0].exits.pim). Rebalance sells EXACTLY these to
   *  zero when still held — any other position the model lacks stays an
   *  untraded orphan, as before. Empty when no apply happened in 45 days. */
  const [stagedExits, setStagedExits] = useState<string[]>([]);
  useEffect(() => {
    fetch("/api/kv/model-drafts", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        const last = Array.isArray(j?.history) ? j.history[0] : null;
        const fresh = last?.appliedAt && Date.now() - Date.parse(last.appliedAt) < 45 * 86_400_000;
        const exits = fresh && Array.isArray(last?.exits?.[selectedGroupId]) ? (last.exits[selectedGroupId] as string[]) : [];
        setStagedExits(exits);
      })
      .catch(() => {});
  }, [pimModels.revision, selectedGroupId]);
  /** Tickers bought in the last executed batch that still owe a thesis
   *  (cleared when dismissed; the Dashboard banner keeps following them). */
  const [thesisOwed, setThesisOwed] = useState<string[]>([]);

  // ── Buy / Sell trade queue ───────────────────────────────────────
  // The Buy / Sell panel supports queueing multiple (sell, buy) pairs
  // and executing them together. Each row is an independent trade:
  //
  //   - sellSymbol="" + buyTicker set     → buy only (cash deployment)
  //   - sellSymbol set + buyTicker=""     → sell only (raise cash)
  //   - sellSymbol set + buyTicker set    → switch (sell + buy paired)
  //
  // sellPercent defaults to "100" — full position liquidation, which
  // routes through the original atomic-swap logic in pim-models. A
  // value <100 is a partial sell: only pm:pim-positions is touched
  // (reduce sold units by X%, increase bought units proportionally),
  // pm:pim-models stays as-is, and the sold ticker remains in Portfolio.
  const [trades, setTrades] = useState<TradeTicket[]>(() => [newTrade()]);
  // ── Switches queued INSIDE a rebalance ────────────────────────────
  // Sell one name in full and buy another as part of the rebalance. On
  // Execute the switches run first (same executor as Buy / Sell), then the
  // rebalance sizes every name, the new one included. Rules are checked
  // before anything is written (app/lib/rebalance-switch.ts).
  const [rebSwitches, setRebSwitches] = useState<SwitchDraft[]>([]);
  const [rebBusy, setRebBusy] = useState(false);
  const [rebMsg, setRebMsg] = useState("");
  /** What a look-up found for a buy ticker that has no stock record (an ETF or
   *  fund typed in). Keyed by the normalized ticker. Display + pre-flight
   *  only; nothing here is saved. */
  const [buyLookup, setBuyLookup] = useState<Record<string, { found: boolean; name: string; instrumentType: InstrumentType; currency?: "CAD" | "USD" }>>({});
  /** Set once the switches have been written; the rebalance then runs from
   *  the NEXT render, whose closures hold the post-switch models, positions
   *  and trade log (never a stale copy). */
  const [afterSwitch, setAfterSwitch] = useState<null | { id: string; scope: "active" | "all"; prices: Record<string, string>; warnings: string[] }>(null);
  const afterSwitchRan = useRef("");
  /** Sizing price (previous close, else live, else the fill) for names bought
   *  by a switch in this run, in case the page's own prices have not caught
   *  up with the new name yet. Empty outside such a run. */
  const switchPxRef = useRef<Record<string, number>>({});
  // ── Rebalance recorded as of an earlier day ───────────────────────
  // "" = today (everything as before). A date = one of the last 5 trading
  // days: units are sized on the close BEFORE that day, trades are dated that
  // day, and recorded performance is cut over at that day's close by
  // /api/rebalance-backdate (rules: app/lib/rebalance-backdate.ts).
  const [rebDate, setRebDate] = useState("");
  const [rebDateCheck, setRebDateCheck] = useState<null | { asOf: string; loading: boolean; problems: string[] }>(null);
  /** Set for the duration of one back-dated run; read by the rebalance and
   *  the switch executor for that day's prices, rates and timestamp. */
  const backdateRef = useRef<null | {
    asOf: string; iso: string; stamp: number; allGroups: boolean; expect: string[];
    sizing: Record<string, number>; asOfClose: Record<string, number>; fxSizing: number; fxAsOf: number;
  }>(null);
  const [executingTrades, setExecutingTrades] = useState(false);
  /** Names bought so far in the current run (Buy / Sell queue or rebalance
   *  switches), so a second sale funding the same buy never adds it twice. */
  const boughtThisRunRef = useRef<Map<string, Stock>>(new Map());
  /** Price paid for each name bought in this run, until the page has a live one. */
  const boughtPxRef = useRef<Map<string, number>>(new Map());
  /** What the last Buy / Sell run did, shown until dismissed. */
  const [tradeResult, setTradeResult] = useState<null | { ok: boolean; lines: string[] }>(null);
  const [tradeExecProgress, setTradeExecProgress] = useState("");

  // Pending trades settlement
  const [showSettlement, setShowSettlement] = useState(false);
  const [settlementPrices, setSettlementPrices] = useState<Record<string, string>>({});
  const [settlementLoading, setSettlementLoading] = useState(false);
  const [settling, setSettling] = useState(false);

  const sortField = (uiPrefs["portfolioSort"] as SortField) || "value";
  const sortDir = (uiPrefs["portfolioSortDir"] as SortDir) || "desc";
  const setSortField = (f: SortField) => setUiPref("portfolioSort", f);
  const setSortDir = (d: SortDir) => setUiPref("portfolioSortDir", d);

  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) || groups[0],
    [groups, selectedGroupId]
  );

  // Core test (the Alpha model excludes Core): the bucket recorded on the
  // model holding first, else the pm:stocks designation. Set-like so every
  // existing `coreSymbols.has(ticker)` call keeps working.
  const coreSymbols = useMemo(() => {
    const t = bucketTests(stocks, pimModels);
    return { has: (ticker: string) => t.isCore(ticker) };
  }, [stocks, pimModels]);
  // Thematic test — the Thematic book (Nov 2026) holds only the Thematic funds.
  const thematicSymbols = useMemo(() => {
    const t = bucketTests(stocks, pimModels);
    return { has: (ticker: string) => t.isThematic(ticker) };
  }, [stocks, pimModels]);
  // Alpha = everything outside Core: the stocks AND the Thematic funds (Oct
  // 2026, PM's call) — same rule as the Alpha performance series.
  const notAlpha = useCallback((symbol: string) => coreSymbols.has(symbolToTicker(symbol)), [coreSymbols]);
  // Stocks book (Nov 2026): the individual stocks alone — no Core ETFs, no
  // Thematic funds.
  const isStockSym = useCallback(
    (symbol: string) => !coreSymbols.has(symbolToTicker(symbol)) && !thematicSymbols.has(symbolToTicker(symbol)),
    [coreSymbols, thematicSymbols],
  );
  const hasStocksBook = positions.some((p) => p.groupId === "pim" && p.profile === "stocks");

  const availableProfiles = useMemo<PimProfileType[]>(() => {
    if (!selectedGroup) return [];
    const base = (["conservative", "balanced", "growth", "allEquity"] as PimProfileType[]).filter(
      (p) => selectedGroup.profiles[p]
    );
    // Alpha + Core are firm-wide standalone models — PIM group only.
    if (selectedGroup.id === "pim") {
      const hasEquity = selectedGroup.holdings.some((h) => h.assetClass === "equity");
      if (hasEquity) {
        base.push("alpha");
        base.push("core");
        // Thematic book (Nov 2026): the Thematic funds alone, so the existing
        // pim|thematic series can run on units like Core and Alpha do.
        if (selectedGroup.holdings.some((h) => h.assetClass === "equity" && h.weightInClass > 0 && thematicSymbols.has(symbolToTicker(h.symbol)))) {
          base.push("thematic");
        }
        // Stocks book (Nov 2026) — shown once it exists. It is created by the
        // one-time /api/admin/seed-stocks-book (history + units copied from the
        // Alpha book), never built here, so its record starts with the history.
        if (hasStocksBook) base.push("stocks");
      }
    }
    return base;
  }, [selectedGroup, thematicSymbols, hasStocksBook]);

  const activeProfile = availableProfiles.includes(selectedProfile)
    ? selectedProfile
    : availableProfiles[0] || "allEquity";

  // Gain % comes from the SIA transaction log (the team's reference for cost),
  // not from this book's own cost figures: the book's cost was reset whenever a
  // position was rebuilt or resized here, so it understated long-held names
  // (Alphabet read +11% against SIA's +115%). READ-ONLY (/api/since-purchase).
  // The sleeve books are slices of the All-Equity account, so they use its log.
  const siaMandate = ["growth", "balanced", "conservative"].includes(activeProfile as string) ? (activeProfile as string) : "allEquity";
  const [siaGain, setSiaGain] = useState<{ mandate: string; label: string; through: string | null; rows: { symbol: string; returnPct: number | null }[] } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/since-purchase?mandate=${encodeURIComponent(siaMandate)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { onFile?: boolean; ownLog?: boolean; bookLabel?: string; through?: string; rows?: { symbol: string; returnPct: number | null }[] } | null) => {
        if (!alive) return;
        // Only a log that belongs to THIS mandate is used; another mandate's cost is not ours.
        setSiaGain(d?.onFile && d.ownLog !== false && Array.isArray(d.rows) ? { mandate: siaMandate, label: d.bookLabel ?? siaMandate, through: d.through ?? null, rows: d.rows } : null);
      })
      .catch(() => alive && setSiaGain(null));
    return () => {
      alive = false;
    };
  }, [siaMandate]);
  const siaGainRows = siaGain && siaGain.mandate === siaMandate ? siaGain.rows : null;

  // Keyboard navigation: ← / → cycle through available profiles
  // (balanced ↔ growth ↔ allEquity ↔ alpha). Mirrors the PimModel
  // shortcut so the two screens behave identically. PimPortfolio is
  // hardcoded to the PIM group (line 95), so up/down for group nav
  // doesn't apply here.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
      // Shift + ← / → is reserved for switching Portfolio segments (PortfolioTabs);
      // plain ← / → toggle the profile here.
      if (e.shiftKey) return;
      if (availableProfiles.length <= 1) return;
      const idx = availableProfiles.indexOf(activeProfile);
      const nextIdx = e.key === "ArrowRight"
        ? (idx + 1) % availableProfiles.length
        : (idx - 1 + availableProfiles.length) % availableProfiles.length;
      setSelectedProfile(availableProfiles[nextIdx]);
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [availableProfiles, activeProfile]);

  // Alpha + Core profiles = virtual 100% equity; otherwise use stored
  // profile weights. Both are equity-only standalone models.
  const ALPHA_WEIGHTS = { cash: 0, fixedIncome: 0, equity: 1, alternatives: 0 };
  const CORE_WEIGHTS = { cash: 0, fixedIncome: 0, equity: 1, alternatives: 0 };
  const profileWeights = activeProfile === "alpha" || activeProfile === "thematic" || activeProfile === "stocks"
    ? ALPHA_WEIGHTS
    : activeProfile === "core"
    ? CORE_WEIGHTS
    : selectedGroup?.profiles[activeProfile];

  // Reference PIM group for canonical individual stock weights
  const pimGroup = useMemo(() => groups.find((g) => g.id === "pim"), [groups]);

  const effectiveGroup = useMemo(() => {
    if (!selectedGroup) return selectedGroup;

    // Alpha: equity-only, EXCLUDE Core ETFs and Thematic funds, re-normalize
    if (activeProfile === "alpha") {
      const alphaHoldings = selectedGroup.holdings.filter(
        (h) => h.assetClass === "equity" && !notAlpha(h.symbol)
      );
      const totalWeight = alphaHoldings.reduce((s, h) => s + h.weightInClass, 0);
      const normalized = totalWeight > 0
        ? alphaHoldings.map((h) => ({ ...h, weightInClass: h.weightInClass / totalWeight }))
        : alphaHoldings;
      return { ...selectedGroup, holdings: normalized };
    }

    // Stocks: equity-only, ONLY the individual stocks, re-normalized to 100%.
    if (activeProfile === "stocks") {
      const stHoldings = selectedGroup.holdings.filter((h) => h.assetClass === "equity" && isStockSym(h.symbol));
      const totalWeight = stHoldings.reduce((s, h) => s + h.weightInClass, 0);
      const normalized = totalWeight > 0
        ? stHoldings.map((h) => ({ ...h, weightInClass: h.weightInClass / totalWeight }))
        : stHoldings;
      return { ...selectedGroup, holdings: normalized };
    }

    // Thematic: equity-only, ONLY the Thematic funds, re-normalized to 100%.
    if (activeProfile === "thematic") {
      const thHoldings = selectedGroup.holdings.filter(
        (h) => h.assetClass === "equity" && thematicSymbols.has(symbolToTicker(h.symbol))
      );
      const totalWeight = thHoldings.reduce((s, h) => s + h.weightInClass, 0);
      const normalized = totalWeight > 0
        ? thHoldings.map((h) => ({ ...h, weightInClass: h.weightInClass / totalWeight }))
        : thHoldings;
      return { ...selectedGroup, holdings: normalized };
    }

    // Core: equity-only, ONLY core ETFs (inverse of alpha filter),
    // re-normalize proportionally to sum to 100%. Mirror of Alpha.
    if (activeProfile === "core") {
      const coreHoldings = selectedGroup.holdings.filter(
        (h) => h.assetClass === "equity" && coreSymbols.has(symbolToTicker(h.symbol))
      );
      const totalWeight = coreHoldings.reduce((s, h) => s + h.weightInClass, 0);
      const normalized = totalWeight > 0
        ? coreHoldings.map((h) => ({ ...h, weightInClass: h.weightInClass / totalWeight }))
        : coreHoldings;
      return { ...selectedGroup, holdings: normalized };
    }

    // Non-PIM groups: keep individual stock weights from PIM, excess to core ETFs by currency.
    // Legacy only: since the three-bucket model (sleeveTargets) every model's
    // own weights are set by Stage changes (currency splits, substitutes, the
    // CGF equity cap) and are authoritative — overriding them with PIM's would
    // show the wrong targets.
    if (selectedGroup.id !== "pim" && pimGroup && !pimModels.sleeveTargets) {
      const pimWeightMap = new Map<string, number>();
      for (const h of pimGroup.holdings) {
        if (h.assetClass === "equity") pimWeightMap.set(h.symbol, h.weightInClass);
      }

      const groupSymbols = new Set(selectedGroup.holdings.map((h) => h.symbol));
      let cadMissing = 0;
      let usdMissing = 0;
      for (const h of pimGroup.holdings) {
        if (h.assetClass === "equity" && !groupSymbols.has(h.symbol)) {
          if (h.currency === "USD") usdMissing += h.weightInClass;
          else cadMissing += h.weightInClass;
        }
      }

      if (cadMissing > 0 || usdMissing > 0) {
        const coreCad: string[] = [];
        const coreUsd: string[] = [];
        let coreCadTotal = 0;
        let coreUsdTotal = 0;
        for (const h of selectedGroup.holdings) {
          if (h.assetClass === "equity" && coreSymbols.has(symbolToTicker(h.symbol))) {
            const pimW = pimWeightMap.get(h.symbol) || h.weightInClass;
            if (h.currency === "USD") { coreUsd.push(h.symbol); coreUsdTotal += pimW; }
            else { coreCad.push(h.symbol); coreCadTotal += pimW; }
          }
        }

        const adjusted = selectedGroup.holdings.map((h) => {
          if (h.assetClass !== "equity") return h;
          const pimW = pimWeightMap.get(h.symbol);
          if (!coreSymbols.has(symbolToTicker(h.symbol))) {
            return pimW != null ? { ...h, weightInClass: pimW } : h;
          }
          const basePimW = pimW || h.weightInClass;
          const isUsd = h.currency === "USD";
          const missing = isUsd ? usdMissing : cadMissing;
          const bucketTotal = isUsd ? coreUsdTotal : coreCadTotal;
          const share = bucketTotal > 0 ? (basePimW / bucketTotal) * missing : 0;
          return { ...h, weightInClass: basePimW + share };
        });

        return { ...selectedGroup, holdings: adjusted };
      }
    }

    return selectedGroup;
  }, [selectedGroup, activeProfile, coreSymbols, thematicSymbols, notAlpha, isStockSym, pimGroup, pimModels.sleeveTargets]);

  // Load positions from KV — on mount, and again whenever the PM comes BACK to
  // this tab after being away. Every save here writes whole books, so a tab
  // still holding yesterday's units (left open across a staged rebalance, a
  // trade on another device, or the nightly job) would write them back over
  // the newer ones on its next trade. Re-reading on return keeps the copy
  // current before anything can be saved from it.
  //   - skipped while an edit / rebalance / settlement is open or saving;
  //   - a re-read is DISCARDED if this tab changed positions while it was in
  //     flight, so it can never replace a trade that just happened here.
  const positionsBusyRef = useRef(false); // kept in step further down, once every flag exists
  const positionsEpochRef = useRef(0);
  useEffect(() => { positionsEpochRef.current += 1; }, [positions]);
  useEffect(() => {
    let alive = true;
    let awaySince: number | null = null;
    async function load(initial: boolean) {
      if (!initial && positionsBusyRef.current) return;
      const epoch = positionsEpochRef.current;
      try {
        const res = await fetch("/api/kv/pim-positions", { cache: "no-store" });
        if (!res.ok || !alive) return;
        const data = await res.json();
        const fresh: PimPortfolioPositions[] = data.portfolios || [];
        if (initial) { setPositions(fresh); return; }
        if (positionsBusyRef.current || epoch !== positionsEpochRef.current) return;
        if (JSON.stringify(fresh) === JSON.stringify(positionsRef.current)) return;
        positionsRef.current = fresh;
        setPositions(fresh);
      } catch { /* ignore */ }
    }
    load(true);
    const AWAY_MS = 60_000;
    const onAway = () => { if (awaySince === null) awaySince = Date.now(); };
    const onBack = () => {
      const since = awaySince;
      awaySince = null;
      if (since !== null && Date.now() - since >= AWAY_MS) void load(false);
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? onAway() : onBack());
    window.addEventListener("blur", onAway);
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      window.removeEventListener("blur", onAway);
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Every symbol Positioning prices for this group: the model's holdings plus
  // anything a book of the group still holds.
  const priceSymbols = useMemo(() => {
    const out = new Set((selectedGroup?.holdings ?? []).map((h) => h.symbol));
    for (const pp of positions) {
      if (pp.groupId !== selectedGroupId) continue;
      for (const p of pp.positions) if (p.units > 0) out.add(p.symbol);
    }
    return [...out].sort();
  }, [selectedGroup, positions, selectedGroupId]);
  const priceSymbolsKey = priceSymbols.join("|");

  // Fetch live prices: use StockContext prices first (from Scoring page), then fetch remaining
  // Only the newest request may set prices: the list of names changes while the
  // page loads (and after a trade), and an older, slower answer for the previous
  // list used to land last and blank the names it did not cover.
  const priceRequestRef = useRef(0);
  const fetchPrices = useCallback(async () => {
    if (!selectedGroup) return;
    const request = ++priceRequestRef.current;
    setPricesLoading(true);

    const mapped: Record<string, number> = {};
    const needsFetch: string[] = [];

    // First: pull prices from StockContext (already fetched on Scoring page)
    for (const h of selectedGroup.holdings) {
      const ticker = h.symbol.endsWith("-T") ? h.symbol.replace("-T", ".TO") : h.symbol;
      const stock = stocks.find(
        (s) => s.ticker === ticker || s.ticker === h.symbol || s.ticker.replace("-T", ".TO") === ticker
      );
      if (stock?.price != null && stock.price > 0) {
        mapped[h.symbol] = stock.price;
      } else {
        needsFetch.push(h.symbol);
      }
    }

    // Fetch every model holding AND every symbol a book of this group still
    // holds (a position the model no longer carries still needs a price, or
    // its value reads as "—" / −100%).
    const allSymbols = priceSymbols;
    const prevCloseMapped: Record<string, number> = {};
    try {
      // FUNDSERV codes (FID5982-T) go to /api/prices BARE so it routes them
      // to the NAV source — "FID5982.TO" is not a Yahoo listing.
      const toPriceTicker = (s: string) => {
        if (/^[A-Z]{2,4}\d{2,5}(-T)?$/i.test(s)) return s.replace(/-T$/i, "");
        if (s.endsWith("-T")) return s.replace("-T", ".TO");
        if (s.endsWith(".U")) return s.replace(".U", "-U.TO");
        return s;
      };
      const tickers = allSymbols.map(toPriceTicker);
      const res = await fetch("/api/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers }),
      });
      if (res.ok) {
        const data = await res.json();
        for (const h of allSymbols) {
          const yahoo = toPriceTicker(h);
          // Always use fresh prices from API (override StockContext cache)
          const freshPrice = data.prices?.[yahoo] ?? data.prices?.[h];
          if (freshPrice != null) mapped[h] = freshPrice;
          // Capture previous close
          const pc = data.previousCloses?.[yahoo] ?? data.previousCloses?.[h];
          if (pc != null) prevCloseMapped[h] = pc;
        }
      }
    } catch { /* ignore */ }
    if (request !== priceRequestRef.current) return;

    setLivePrices(mapped);
    setPrevCloses(prevCloseMapped);
    setPricesFetchedAt(new Date().toISOString());

    // Fetch USD/CAD rate (live + previous close for rebalance math)
    try {
      const fxRes = await fetch("/api/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers: ["USDCAD=X"] }),
      });
      if (fxRes.ok) {
        const fxData = await fxRes.json();
        const rate = fxData.prices?.["USDCAD=X"];
        if (rate && rate > 0) setUsdCadRate(rate);
        const pcFx = fxData.previousCloses?.["USDCAD=X"];
        if (pcFx && pcFx > 0) setPrevCloseUsdCad(pcFx);
        else if (rate && rate > 0) setPrevCloseUsdCad(rate); // fallback
      }
    } catch { /* ignore */ }

    setPricesLoading(false);
  }, [selectedGroup, stocks, priceSymbols]);

  // fetchPrices flips a loading flag synchronously then resolves async — the
  // standard "refetch when the group changes" pattern, not a cascading-render
  // bug. Disable both exhaustive-deps and set-state-in-effect here.
  // Also refetch when the SET of symbols changes: on a hard reload the first
  // run sees the seed fallback model (StockContext hydrates pm:pim-models a
  // moment later) and no positions yet, so names only in the live model / the
  // books never got a price until the tab was re-opened.
  useEffect(() => { fetchPrices(); }, [selectedGroupId, priceSymbolsKey]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

  // Get positions for current group + profile
  const currentPositions = useMemo(() => {
    return positions.find(
      (p) => p.groupId === selectedGroupId && p.profile === activeProfile
    );
  }, [positions, selectedGroupId, activeProfile]);

  const positionMap = useMemo(() => {
    const map = new Map<string, PimPosition>();
    if (currentPositions) {
      for (const p of currentPositions.positions) {
        map.set(p.symbol, p);
      }
    }
    return map;
  }, [currentPositions]);

  // Shared costBasis across all profiles in this group
  const sharedCostBasisMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of positions) {
      if (p.groupId !== selectedGroupId) continue;
      for (const pos of p.positions) {
        if (pos.costBasis > 0 && !map.has(pos.symbol)) {
          map.set(pos.symbol, pos.costBasis);
        }
      }
    }
    return map;
  }, [positions, selectedGroupId]);

  // Compute holding rows
  const holdingRows = useMemo<HoldingRow[]>(() => {
    if (!effectiveGroup || !profileWeights) return [];

    const rows: HoldingRow[] = [];

    // First pass: compute values (all in CAD for weight calculation)
    const rawRows = effectiveGroup.holdings.map((h) => {
      let assetAlloc = 0;
      if (h.assetClass === "fixedIncome") assetAlloc = profileWeights.fixedIncome;
      else if (h.assetClass === "equity") assetAlloc = profileWeights.equity;
      else if (h.assetClass === "alternative") assetAlloc = profileWeights.alternatives;

      const modelPct = h.weightInClass * assetAlloc;
      const pos = positionMap.get(h.symbol);
      const units = pos?.units || 0;
      // ACB shared across profiles: use position's costBasis, fallback to any profile in group
      const costBasis = pos?.costBasis || sharedCostBasisMap.get(h.symbol) || 0;
      const price = livePrices[h.symbol] || 0; // in instrument currency
      const fxRate = h.currency === "USD" ? usdCadRate : 1;
      const priceCad = price * fxRate;
      const costBasisCad = costBasis; // already entered in CAD by user
      const value = units * price; // in instrument currency
      const valueCad = units * priceCad; // in CAD
      const costValue = units * costBasis; // in CAD (input is CAD)
      const costValueCad = units * costBasisCad; // ACB in CAD

      return { h, modelPct, units, costBasis, costBasisCad, price, priceCad, value, valueCad, costValue, costValueCad, fxRate };
    });

    // ── Orphan positions: units held with NO holding in the group's model.
    // The rows above are built by walking MODEL holdings, so a position the
    // model does not know about cannot render at all — and its value is
    // missing from the denominator every other weight is divided by, quietly
    // overstating all of them. That is exactly how a partial switch hid an
    // entire position. Matched against the UNFILTERED group holdings, since
    // effectiveGroup is profile-filtered and would call every Core ETF an
    // orphan on the Alpha profile.
    const modelSymbols = selectedGroup?.holdings ?? [];
    const orphanRaw = (currentPositions?.positions ?? [])
      .filter((p) => p.units > 0 && !modelSymbols.some((h) => symbolEq(h.symbol, p.symbol)))
      .map((p) => {
        const price = livePrices[p.symbol] || 0;
        const currency: "CAD" | "USD" = tickerIsUsd(p.symbol, pimModels) ? "USD" : "CAD";
        const fxRate = currency === "USD" ? usdCadRate : 1;
        const priceCad = price * fxRate;
        return {
          h: {
            symbol: p.symbol,
            name: p.symbol,
            currency,
            assetClass: "equity" as PimAssetClass,
            weightInClass: 0,
          },
          modelPct: 0,
          units: p.units,
          costBasis: p.costBasis,
          costBasisCad: p.costBasis,
          price,
          priceCad,
          value: p.units * price,
          valueCad: p.units * priceCad,
          costValue: p.units * p.costBasis,
          costValueCad: p.units * p.costBasis,
          fxRate,
          isOrphan: true,
        };
      });

    // Total CAD value = cash + every holding's CAD value, INCLUDING orphans —
    // they are real money and belong in the denominator.
    const totalValueCad = (currentPositions?.cashBalance || 0)
      + rawRows.reduce((sum, r) => sum + r.valueCad, 0)
      + orphanRaw.reduce((sum, r) => sum + r.valueCad, 0);

    // Filter out holdings with 0% model weight for this profile, but never
    // drop an orphan — being weightless is the whole point of showing it.
    const activeRows = [...rawRows.filter((r) => r.modelPct > 0), ...orphanRaw];

    // Second pass: compute current weights (based on CAD values) and actions
    for (const r of activeRows) {
      const currentPct = totalValueCad > 0 ? r.valueCad / totalValueCad : 0;
      const driftPct = currentPct - r.modelPct;
      const bookGain = r.costValueCad > 0 ? ((r.valueCad - r.costValueCad) / r.costValueCad) * 100 : 0;
      const fromSia = siaGainRows?.find((x) => tickerMatch(x.symbol, r.h.symbol))?.returnPct;
      const gainLoss = typeof fromSia === "number" ? fromSia : bookGain;

      let action: "BUY" | "SELL" | "HOLD" = "HOLD";
      if (Math.abs(driftPct) > 0.0001) {
        action = driftPct < 0 ? "BUY" : "SELL";
      }

      rows.push({
        symbol: r.h.symbol,
        name: r.h.name,
        currency: r.h.currency,
        units: r.units,
        price: r.price,
        priceCad: r.priceCad,
        costBasis: r.costBasis,
        costBasisCad: r.costBasisCad,
        value: r.value,
        valueCad: r.valueCad,
        costValue: r.costValue,
        costValueCad: r.costValueCad,
        assetClass: r.h.assetClass,
        modelPct: r.modelPct,
        currentPct,
        driftPct,
        gainLoss,
        gainFromSia: typeof fromSia === "number",
        action,
        isOrphan: "isOrphan" in r ? true : undefined,
      });
    }

    return rows;
  }, [effectiveGroup, selectedGroup, profileWeights, livePrices, positionMap, currentPositions, usdCadRate, sharedCostBasisMap, siaGainRows]);

  // Sort
  const sortedRows = useMemo(() => {
    return [...holdingRows].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "symbol": cmp = a.symbol.localeCompare(b.symbol); break;
        case "name": cmp = a.name.localeCompare(b.name); break;
        case "units": cmp = a.units - b.units; break;
        case "price": cmp = a.price - b.price; break;
        case "value": cmp = a.valueCad - b.valueCad; break;
        case "acb": cmp = a.costValueCad - b.costValueCad; break;
        case "modelPct": cmp = a.modelPct - b.modelPct; break;
        case "currentPct": cmp = a.currentPct - b.currentPct; break;
        case "drift": cmp = a.driftPct - b.driftPct; break;
        case "gainLoss": cmp = a.gainLoss - b.gainLoss; break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [holdingRows, sortField, sortDir]);

  /**
   * 2dp display weights for the positions table.
   *
   * These get typed into the modelling software, so each column is apportioned
   * rather than rounded cell-by-cell: every figure is exactly two decimals and
   * the column still sums to its own rounded total, instead of drifting a few
   * hundredths away from it across thirty-odd rows.
   *
   * No forced total here (unlike the model tables, which tie to a known class
   * allocation): this table is sortable and its rows are whatever is on screen,
   * so each column ties to the rounded sum of exactly those rows.
   */
  const dPos = useMemo(() => {
    const out: Record<string, { target: Map<string, number | null>; current: Map<string, number | null> }> = {};
    for (const cls of ["fixedIncome", "equity", "alternative"] as PimAssetClass[]) {
      const rows = sortedRows.filter((r) => r.assetClass === cls);
      const t = apportionColumn(rows.map((r) => r.modelPct));
      const c = apportionColumn(rows.map((r) => (r.units > 0 ? r.currentPct : null)));
      out[cls] = {
        target: new Map(rows.map((r, i) => [r.symbol, t.values[i]])),
        current: new Map(rows.map((r, i) => [r.symbol, c.values[i]])),
      };
    }
    return out;
  }, [sortedRows]);

  // ── Seed a profile's positions from another profile's market value ──────
  // A newly-created profile (Conservative) has target weights but no units, so
  // it books no return at all. Its book is not a different portfolio, just a
  // different asset mix over the same money — so the sibling profile's total
  // market value is the right size to build it at.
  const [seedFrom, setSeedFrom] = useState<PimProfileType>("balanced");
  // "live" (default, Nov 2026): inside each asset class, the names take the
  // sibling book's CURRENT weights (Positioning drift since the last
  // rebalance); a name the sibling doesn't hold takes its model share.
  // "model": the model target weights, as before.
  const [seedBasis, setSeedBasis] = useState<"live" | "model">("live");
  const [seeding, setSeeding] = useState(false);

  /** Total CAD market value of a profile's book, cash included. */
  const profileMarketValue = useCallback(
    (prof: PimProfileType) => {
      const entry = positions.find((p) => p.groupId === selectedGroupId && p.profile === prof);
      if (!entry) return 0;
      let total = entry.cashBalance || 0;
      for (const pos of entry.positions) {
        const h = effectiveGroup?.holdings.find(
          (x) => symbolToTicker(x.symbol) === symbolToTicker(pos.symbol),
        );
        const px = livePrices[pos.symbol] || 0;
        total += pos.units * px * (h?.currency === "USD" ? usdCadRate : 1);
      }
      return total;
    },
    [positions, selectedGroupId, effectiveGroup, livePrices, usdCadRate],
  );

  /**
   * Units the ACTIVE profile would hold if built at `totalValue`.
   * units = (totalValue x targetWeight) / priceCad, where targetWeight is
   * weightInClass x this profile's own allocation for that asset class.
   * Cost basis is seeded at today's price, so the profile starts flat rather
   * than inheriting a gain it never earned.
   */
  const seedPlan = useMemo(() => {
    if (!effectiveGroup || !profileWeights) return { rows: [], totalValue: 0, cash: 0, missingPrices: [] as string[] };
    const totalValue = profileMarketValue(seedFrom);
    const missingPrices: string[] = [];
    // Share of each holding INSIDE its asset class: model, or the sibling's live mix.
    const classShare = new Map<string, number>();
    {
      const sib = positions.find((p) => p.groupId === selectedGroupId && p.profile === seedFrom);
      const liveCad = (h: { symbol: string; currency: string }) => {
        const pos = sib?.positions.find((p) => symbolToTicker(p.symbol) === symbolToTicker(h.symbol));
        const px = livePrices[h.symbol] || 0;
        return pos && pos.units > 0 && px > 0 ? pos.units * px * (h.currency === "USD" ? usdCadRate : 1) : 0;
      };
      for (const ac of ["equity", "fixedIncome", "alternative"]) {
        const inClass = effectiveGroup.holdings.filter((h) => h.assetClass === ac && h.weightInClass > 0);
        const modelTot = inClass.reduce((t, h) => t + h.weightInClass, 0);
        if (modelTot <= 0) continue;
        const held = seedBasis === "live" ? inClass.filter((h) => liveCad(h) > 0) : [];
        const heldValue = held.reduce((t, h) => t + liveCad(h), 0);
        const missingModel = inClass.filter((h) => !held.includes(h)).reduce((t, h) => t + h.weightInClass / modelTot, 0);
        for (const h of inClass) {
          classShare.set(h.symbol, held.includes(h) && heldValue > 0
            ? (liveCad(h) / heldValue) * (1 - missingModel)
            : h.weightInClass / modelTot);
        }
      }
    }
    const rows = effectiveGroup.holdings
      .map((h) => {
        const alloc =
          h.assetClass === "equity" ? profileWeights.equity
          : h.assetClass === "fixedIncome" ? profileWeights.fixedIncome
          : profileWeights.alternatives;
        const classTot = effectiveGroup.holdings.filter((x) => x.assetClass === h.assetClass).reduce((t, x) => t + x.weightInClass, 0);
        const targetWeight = (classShare.get(h.symbol) ?? 0) * classTot * alloc;
        if (targetWeight <= 0) return null;
        const px = livePrices[h.symbol] || 0;
        const priceCad = px * (h.currency === "USD" ? usdCadRate : 1);
        if (priceCad <= 0) { missingPrices.push(h.symbol); return null; }
        const targetValueCad = totalValue * targetWeight;
        return {
          symbol: h.symbol, name: h.name, currency: h.currency,
          targetWeight, targetValueCad, priceCad,
          units: targetValueCad / priceCad,
        };
      })
      .filter(Boolean) as { symbol: string; name: string; currency: "CAD" | "USD"; targetWeight: number; targetValueCad: number; priceCad: number; units: number }[];
    return { rows, totalValue, cash: totalValue * (profileWeights.cash || 0), missingPrices };
  }, [effectiveGroup, profileWeights, seedFrom, seedBasis, positions, selectedGroupId, profileMarketValue, livePrices, usdCadRate]);

  const applySeed = useCallback(async () => {
    if (seedPlan.rows.length === 0) return;
    setSeeding(true);
    try {
      const others = positions.filter((p) => !(p.groupId === selectedGroupId && p.profile === activeProfile));
      const next = [
        ...others,
        {
          groupId: selectedGroupId,
          profile: activeProfile,
          positions: seedPlan.rows.map((r) => ({
            symbol: r.symbol,
            units: parseFloat(r.units.toFixed(4)),
            costBasis: parseFloat(r.priceCad.toFixed(4)),
          })),
          cashBalance: parseFloat(seedPlan.cash.toFixed(2)),
          lastUpdated: new Date().toISOString(),
        },
      ];
      setPositions(next);
      positionsRef.current = next;
      await fetch("/api/kv/pim-positions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ portfolios: next }),
      });
    } finally {
      setSeeding(false);
    }
  }, [seedPlan, positions, selectedGroupId, activeProfile]);

  // ── Add the model names a book is MISSING (Nov 2026) ─────────────────────
  // A book with units for some names but none for others (the Alpha book
  // held the stocks but never the Thematic funds) books no return on the
  // missing ones. Each missing name is added at its model weight of the
  // ENLARGED book — total = current value ÷ (1 − missing weight) — so every
  // existing position keeps its exact units and cost basis, and the new ones
  // start flat at today's price. Shown as a plan first; writes real positions.
  const [filling, setFilling] = useState(false);
  // Feeds the "re-read positions on return" guard above.
  useEffect(() => {
    positionsBusyRef.current = editMode || saving || showRebalance || showSettlement || settling || seeding || filling || rebBusy;
  }, [editMode, saving, showRebalance, showSettlement, settling, seeding, filling, rebBusy]);
  const fillPlan = useMemo(() => {
    const empty = { rows: [] as { symbol: string; name: string; targetWeight: number; priceCad: number; units: number }[], missingPrices: [] as string[], currentValue: 0, newTotal: 0, missingWeight: 0 };
    if (!effectiveGroup || !profileWeights) return empty;
    const entry = positions.find((p) => p.groupId === selectedGroupId && p.profile === activeProfile);
    if (!entry || !entry.positions.some((p) => p.units > 0)) return empty;
    const held = new Set(entry.positions.filter((p) => p.units > 0).map((p) => symbolToTicker(p.symbol)));
    const missingPrices: string[] = [];
    const cands = effectiveGroup.holdings
      .map((h) => {
        const alloc = h.assetClass === "equity" ? profileWeights.equity : h.assetClass === "fixedIncome" ? profileWeights.fixedIncome : profileWeights.alternatives;
        const targetWeight = h.weightInClass * alloc;
        if (targetWeight <= 0 || held.has(symbolToTicker(h.symbol))) return null;
        const px = livePrices[h.symbol] || 0;
        const priceCad = px * (h.currency === "USD" ? usdCadRate : 1);
        if (priceCad <= 0) { missingPrices.push(h.symbol); return null; }
        return { symbol: h.symbol, name: h.name, targetWeight, priceCad };
      })
      .filter(Boolean) as { symbol: string; name: string; targetWeight: number; priceCad: number }[];
    const missingWeight = cands.reduce((t, r) => t + r.targetWeight, 0);
    const currentValue = profileMarketValue(activeProfile);
    if (!cands.length || currentValue <= 0 || missingWeight >= 0.95) return { ...empty, missingPrices };
    const newTotal = currentValue / (1 - missingWeight);
    return { rows: cands.map((r) => ({ ...r, units: (newTotal * r.targetWeight) / r.priceCad })), missingPrices, currentValue, newTotal, missingWeight };
  }, [effectiveGroup, profileWeights, positions, selectedGroupId, activeProfile, livePrices, usdCadRate, profileMarketValue]);

  const applyFill = useCallback(async () => {
    if (fillPlan.rows.length === 0) return;
    if (!window.confirm(`Add ${fillPlan.rows.length} position(s) to ${PROFILE_LABELS[activeProfile]} at their model weights? Existing positions keep their exact units; the new ones start at today's price.`)) return;
    setFilling(true);
    try {
      const base = positionsRef.current.length ? positionsRef.current : positions;
      const next = base.map((p) => {
        if (!(p.groupId === selectedGroupId && p.profile === activeProfile)) return p;
        const kept = p.positions.filter((x) => !fillPlan.rows.some((r) => symbolToTicker(r.symbol) === symbolToTicker(x.symbol)));
        return {
          ...p,
          positions: [...kept, ...fillPlan.rows.map((r) => ({ symbol: r.symbol, units: parseFloat(r.units.toFixed(4)), costBasis: parseFloat(r.priceCad.toFixed(4)) }))],
          lastUpdated: new Date().toISOString(),
        };
      });
      setPositions(next);
      positionsRef.current = next;
      await fetch("/api/kv/pim-positions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ portfolios: next }),
      });
    } finally {
      setFilling(false);
    }
  }, [fillPlan, positions, selectedGroupId, activeProfile]);

  /** Positions grouped the way the Models tab groups them, so the two pages
   *  read as one system rather than two different views of the same book. */
  const positionsByClass = useMemo(() => {
    const out: Record<PimAssetClass, HoldingRow[]> = { fixedIncome: [], equity: [], alternative: [] };
    for (const r of sortedRows) out[r.assetClass].push(r);
    return out;
  }, [sortedRows]);

  // Summary (all in CAD)
  const totalValueCadSummary = useMemo(() => {
    const holdingsValue = holdingRows.reduce((s, r) => s + r.valueCad, 0);
    return holdingsValue + (currentPositions?.cashBalance || 0);
  }, [holdingRows, currentPositions]);

  const totalCostCad = useMemo(() => {
    return holdingRows.reduce((s, r) => s + r.costValueCad, 0);
  }, [holdingRows]);

  // Live (drifted) asset-allocation vs target, for the active profile.
  // Aggregates each holding's live currentPct by asset class; cash is its
  // own slice (cashBalance / total). The live weights are real market
  // weights and drift from target as prices move. Returns fractions (0-1).
  const allocationBreakdown = useMemo(() => {
    if (!profileWeights || !effectiveGroup) return null;
    const classBySymbol = new Map(effectiveGroup.holdings.map((h) => [h.symbol, h.assetClass]));
    let equity = 0, fixedIncome = 0, alternatives = 0;
    for (const r of holdingRows) {
      const cls = classBySymbol.get(r.symbol);
      if (cls === "equity") equity += r.currentPct;
      else if (cls === "fixedIncome") fixedIncome += r.currentPct;
      else if (cls === "alternative") alternatives += r.currentPct;
    }
    const cash = totalValueCadSummary > 0
      ? (currentPositions?.cashBalance || 0) / totalValueCadSummary
      : 0;
    return {
      live: { equity, fixedIncome, alternatives, cash },
      target: {
        equity: profileWeights.equity ?? 0,
        fixedIncome: profileWeights.fixedIncome ?? 0,
        alternatives: profileWeights.alternatives ?? 0,
        cash: profileWeights.cash ?? 0,
      },
    };
  }, [holdingRows, effectiveGroup, profileWeights, currentPositions, totalValueCadSummary]);

  // Total portfolio value using PREVIOUS CLOSE prices (for rebalance math).
  // Rebalance quantities should match the trading desk which runs off prior close.
  const prevCloseTotalCad = useMemo(() => {
    if (!effectiveGroup || !profileWeights) return 0;
    let total = currentPositions?.cashBalance || 0;
    for (const h of effectiveGroup.holdings) {
      let alloc = 0;
      if (h.assetClass === "fixedIncome") alloc = profileWeights.fixedIncome;
      else if (h.assetClass === "equity") alloc = profileWeights.equity;
      else if (h.assetClass === "alternative") alloc = profileWeights.alternatives;
      if (h.weightInClass * alloc <= 0) continue;
      const pos = positionMap.get(h.symbol);
      const units = pos?.units || 0;
      const pc = prevCloses[h.symbol] || livePrices[h.symbol] || 0;
      const fxRate = h.currency === "USD" ? prevCloseUsdCad : 1;
      total += units * pc * fxRate;
    }
    // Positions a staged apply removed are sold by this rebalance, so their
    // proceeds belong in the total the targets are sized from.
    for (const p of currentPositions?.positions ?? []) {
      if (p.units <= 0 || !stagedExits.some((x) => symbolEq(x, p.symbol))) continue;
      if (selectedGroup?.holdings.some((h) => symbolEq(h.symbol, p.symbol))) continue;
      const pc = prevCloses[p.symbol] || livePrices[p.symbol] || 0;
      total += p.units * pc * (tickerIsUsd(p.symbol, pimModels) ? prevCloseUsdCad : 1);
    }
    return total;
  }, [effectiveGroup, selectedGroup, profileWeights, prevCloses, livePrices, positionMap, currentPositions, prevCloseUsdCad, stagedExits]);

  const cashBalance = currentPositions?.cashBalance || 0;
  const cashPct = totalValueCadSummary > 0 ? cashBalance / totalValueCadSummary : 0;

  // Live blended MER across the positioning view. Uses the SAME priority
  // chain the Client Report audit page uses (Dashboard manual override →
  // Dashboard auto-fetch), with suffix-tolerant matching for -T / .TO
  // variants so model holdings stored as `FID5982` still match a
  // Dashboard entry at `FID5982-T`. A 0 from any source is treated as
  // "no credible MER" since funds/ETFs essentially never have a 0% fee.
  // Cash weight is treated as fully covered at 0% — it dilutes the
  // blended identically to a direct stock, which is correct for a PM's
  // all-in fee view. Recomputes whenever positions or prices change,
  // so the tile reflects live portfolio drift in real time.
  const blendedMerTile = useMemo(() => {
    const canon = (t: string): string => {
      const up = t.toUpperCase().trim();
      if (up.endsWith(".TO")) return up.slice(0, -3);
      if (up.endsWith("-T")) return up.slice(0, -2);
      return up;
    };
    const dashByCanon = new Map<string, (typeof stocks)[number]>();
    for (const s of stocks) dashByCanon.set(canon(s.ticker), s);
    const validEr = (v: number | null | undefined) =>
      typeof v === "number" && Number.isFinite(v) && v > 0;

    // Denominator includes cash + every holding row (whether or not we
    // can price its MER). Cash always lands in the "covered at 0%" pool.
    if (totalValueCadSummary <= 0) {
      return { blended: null as number | null, coveragePct: 0 };
    }
    let weightedSum = 0; // Σ (weightPct × MER%)
    let coveredWeightPct = 0;
    let totalWeightPct = 0;
    for (const r of holdingRows) {
      const weightPct = (r.valueCad / totalValueCadSummary) * 100;
      if (weightPct <= 0) continue;
      totalWeightPct += weightPct;
      const dash = dashByCanon.get(canon(r.symbol));
      const manual = dash?.manualExpenseRatio;
      const auto = dash?.fundData?.expenseRatio;
      const isStock =
        !dash || !dash.instrumentType || dash.instrumentType === "stock";
      if (validEr(manual)) {
        weightedSum += weightPct * (manual as number);
        coveredWeightPct += weightPct;
      } else if (validEr(auto)) {
        weightedSum += weightPct * (auto as number);
        coveredWeightPct += weightPct;
      } else if (isStock) {
        // Direct equity (or unknown ticker that isn't a Dashboard fund)
        // contributes 0% with full coverage.
        coveredWeightPct += weightPct;
      }
      // else: Dashboard fund with no credible MER on file → uncovered.
    }
    // Cash slice: treat as covered at 0%.
    const cashWeightPct = (cashBalance / totalValueCadSummary) * 100;
    if (cashWeightPct > 0) {
      totalWeightPct += cashWeightPct;
      coveredWeightPct += cashWeightPct;
    }
    const blended =
      coveredWeightPct > 0 ? weightedSum / coveredWeightPct : null;
    const coveragePct =
      totalWeightPct > 0 ? (coveredWeightPct / totalWeightPct) * 100 : 0;
    return { blended, coveragePct };
  }, [holdingRows, totalValueCadSummary, cashBalance, stocks]);

  // Per-symbol "fund missing its MER" check for the positioning table's
  // warning badge. A holding flags ⚠ when it's a fund/ETF (FUNDSERV code,
  // or instrumentType etf/mutual-fund on its Dashboard stock) AND has no
  // credible MER (neither a manual override nor a valid auto-fetched
  // expense ratio > 0). Individual stocks never flag — they have no MER.
  // Mirrors the canon/validEr logic in the blended-MER tile so the two
  // always agree on what counts as a missing MER.
  const fundMissingMer = useCallback((symbol: string): boolean => {
    const canon = (t: string): string => {
      const up = t.toUpperCase().trim();
      if (up.endsWith(".TO")) return up.slice(0, -3);
      if (up.endsWith("-T")) return up.slice(0, -2);
      return up;
    };
    const target = canon(symbol);
    const stock = stocks.find((s) => canon(s.ticker) === target);
    const isFund =
      isFundservCode(symbol) ||
      stock?.instrumentType === "etf" ||
      stock?.instrumentType === "mutual-fund";
    if (!isFund) return false;
    const validEr = (v: number | null | undefined) =>
      typeof v === "number" && Number.isFinite(v) && v > 0;
    return !(validEr(stock?.manualExpenseRatio) || validEr(stock?.fundData?.expenseRatio));
  }, [stocks]);

  // Today's return: weighted sum of each holding's daily % change (prev close → current price).
  // USD holdings use yesterday's USDCAD for the prev side and today's USDCAD
  // for the curr side so that FX translation gain/loss is reflected in the
  // CAD return — matching the methodology used by /api/update-daily-value
  // (the Appendix ledger). Using the same rate on both sides cancels FX out
  // entirely and makes this tile disagree with the Appendix by the amount
  // of the day's USDCAD move scaled by the portfolio's USD weight.
  const todayReturn = useMemo(() => {
    // Pre-market data is unreliable: Yahoo's regularMarketPrice still
    // reports yesterday's close before 9:30 AM ET, so the computed return
    // would actually be yesterday's return mislabeled as today's.
    if (!isMarketOpenOrAfterET()) return null;
    if (holdingRows.length === 0) return null;
    let prevTotalCad = 0;
    let currTotalCad = 0;
    for (const r of holdingRows) {
      const pc = prevCloses[r.symbol];
      if (pc == null || pc <= 0 || r.units <= 0) continue;
      const prevFx = r.currency === "USD" ? prevCloseUsdCad : 1;
      const currFx = r.currency === "USD" ? usdCadRate : 1;
      prevTotalCad += r.units * pc * prevFx;
      currTotalCad += r.units * r.price * currFx;
    }
    if (prevTotalCad <= 0) return null;
    return ((currTotalCad - prevTotalCad) / prevTotalCad) * 100;
  }, [holdingRows, prevCloses, usdCadRate, prevCloseUsdCad]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDir(field === "symbol" || field === "name" ? "asc" : "desc");
    }
  };

  // Edit mode: enter positions
  const startEdit = () => {
    const existing = currentPositions?.positions || [];
    // Build shared costBasis from ALL profiles in this group (ACB is cross-profile)
    const sharedCostBasis = new Map<string, number>();
    for (const p of positions) {
      if (p.groupId !== selectedGroupId) continue;
      for (const pos of p.positions) {
        if (pos.costBasis > 0 && !sharedCostBasis.has(pos.symbol)) {
          sharedCostBasis.set(pos.symbol, pos.costBasis);
        }
      }
    }
    const allSymbols = selectedGroup?.holdings.map((h) => h.symbol) || [];
    const editPos = allSymbols.map((sym) => {
      const ex = existing.find((p) => p.symbol === sym);
      return {
        symbol: sym,
        units: ex?.units || 0,
        costBasis: ex?.costBasis || sharedCostBasis.get(sym) || 0,
      };
    });
    setEditPositions(editPos);
    const total = holdingRows.reduce((t, r) => t + r.valueCad, 0) + (currentPositions?.cashBalance || 0);
    const startW = Object.fromEntries(holdingRows.filter((r) => r.valueCad > 0 && total > 0).map((r) => [r.symbol, ((r.valueCad / total) * 100).toFixed(2)]));
    editWeightsStart.current = startW;
    setEditWeights(startW);
    setEditError("");
    setEditMode(true);
  };

  const savePositions = async () => {
    // Weights → the engine's notional units. The book keeps its current
    // value (a fresh book starts at a notional C$1,000,000 — only ratios
    // matter for returns), each name gets weight × value ÷ live CAD price,
    // and whatever the weights leave unallocated is cash. Returns are then
    // exactly the weighted, price-drifted returns of these weights.
    const weights = Object.entries(editWeights)
      .map(([symbol, v]) => ({ symbol, w: parseFloat(v) / 100 }))
      .filter((x) => Number.isFinite(x.w) && x.w > 0);
    const sumW = weights.reduce((a, x) => a + x.w, 0);
    if (sumW > 1.00005) { setEditError(`Weights add to ${(sumW * 100).toFixed(2)}% — they can't exceed 100%.`); return; }
    const rowOf = (sym: string) => holdingRows.find((r) => r.symbol === sym);
    const unpriced = weights.filter((x) => !((rowOf(x.symbol)?.priceCad ?? 0) > 0)).map((x) => displayTicker(x.symbol));
    if (unpriced.length) { setEditError(`No live price for ${unpriced.join(", ")} — refresh prices and try again.`); return; }
    setEditError("");
    setSaving(true);
    const bookValue = totalValueCadSummary > 0 ? totalValueCadSummary : 1_000_000;
    const updated: PimPortfolioPositions = {
      groupId: selectedGroupId,
      profile: activeProfile,
      positions: editPositions
        .map((p) => {
          // A weight left as shown keeps its exact holding (no 2dp rounding drift).
          if (editWeights[p.symbol] !== undefined && editWeights[p.symbol] === editWeightsStart.current[p.symbol]) return p;
          const w = weights.find((x) => x.symbol === p.symbol)?.w ?? 0;
          const priceCad = rowOf(p.symbol)?.priceCad ?? 0;
          return { ...p, units: w > 0 && priceCad > 0 ? parseFloat(((w * bookValue) / priceCad).toFixed(6)) : 0 };
        })
        .filter((p) => p.units > 0),
      cashBalance: 0,
      lastUpdated: new Date().toISOString(),
    };
    // Cash = whatever the positions don't hold (exact, so untouched names and
    // re-weighted ones add up to the book's value).
    const invested = updated.positions.reduce((a, p) => a + p.units * (rowOf(p.symbol)?.priceCad ?? 0), 0);
    updated.cashBalance = parseFloat(Math.max(0, bookValue - invested).toFixed(2));

    // Build costBasis map from saved positions (ACB is shared across profiles)
    const costBasisMap = new Map<string, number>();
    for (const p of updated.positions) {
      if (p.costBasis > 0) costBasisMap.set(p.symbol, p.costBasis);
    }

    // Merge with existing portfolios, syncing costBasis across profiles in same group
    const other = positions.filter(
      (p) => !(p.groupId === selectedGroupId && p.profile === activeProfile)
    );
    // Propagate costBasis to other profiles in the same group
    const synced = other.map((p) => {
      if (p.groupId !== selectedGroupId) return p;
      const syncedPositions = p.positions.map((pos) => {
        const newCost = costBasisMap.get(pos.symbol);
        return newCost != null ? { ...pos, costBasis: newCost } : pos;
      });
      return { ...p, positions: syncedPositions };
    });
    const all = [...synced, updated];
    setPositions(all);

    try {
      await fetch("/api/kv/pim-positions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ portfolios: all }),
      });
    } catch { /* ignore */ }

    setEditMode(false);
    setSaving(false);
  };

  const hasPositions = holdingRows.some((r) => r.units > 0);

  // ── Rebalance & Buy/Sell logic ──
  const groupState = getGroupState(selectedGroupId);

  /** Sell candidates for the Buy / Sell panel. Built from the RAW selected
   *  group (not effectiveGroup) and NOT scaled by the active profile's asset
   *  allocation — scaling hid every fixed-income / alternative holding
   *  whenever the viewed profile allocated 0% to its sleeve (All-Equity,
   *  Alpha, Core), so JBND could never be sold from those tabs even though a
   *  sell executes firm-wide. Unioned with the group's actual positions so a
   *  book/model divergence (units with no model target) stays sellable. */
  const sellCandidates = useMemo(() => {
    if (!selectedGroup) return [];
    const out: { symbol: string; name: string; assetClass: PimAssetClass }[] = [];
    for (const h of selectedGroup.holdings) {
      if (h.weightInClass > 0) out.push({ symbol: h.symbol, name: h.name, assetClass: h.assetClass });
    }
    for (const pp of positions) {
      if (pp.groupId !== selectedGroupId) continue;
      for (const p of pp.positions) {
        if (p.units > 0 && !out.some((c) => symbolEq(c.symbol, p.symbol))) {
          out.push({ symbol: p.symbol, name: p.symbol, assetClass: "equity" });
        }
      }
    }
    return out;
  }, [selectedGroup, positions, selectedGroupId]);

  // Execute rebalance for a specific profile. Two-phase: stocks/ETFs settle
  // immediately; mutual funds (FUNDSERV codes) become "pending" trades that
  // settle the next morning when NAV is known.
  const executeRebalanceForProfile = useCallback(async (
    profile: PimProfileType,
    priceOverrides: Record<string, string>,
  ) => {
    if (!selectedGroup) return { transactions: [] as PimTransaction[], positionUpdates: [] as PimPosition[] };

    // Resolve profile weights
    // Alpha, Core and Thematic are equity-only sleeve books (Nov 2026: Core and
    // Thematic were skipped here before — no profile weights — so a rebalance
    // never reached them).
    const pWeights = profile === "alpha" || profile === "core" || profile === "thematic" || profile === "stocks"
      ? { cash: 0, fixedIncome: 0, equity: 1, alternatives: 0 }
      : selectedGroup.profiles[profile];
    if (!pWeights) return { transactions: [] as PimTransaction[], positionUpdates: [] as PimPosition[] };

    // Get profile positions
    const profPortfolio = positions.find(
      (p) => p.groupId === selectedGroupId && p.profile === profile
    );
    const profPositionMap = new Map<string, PimPosition>();
    for (const pos of profPortfolio?.positions || []) {
      profPositionMap.set(pos.symbol, pos);
    }

    // Build effective group for this profile (alpha / core / thematic filtering)
    let profGroup = selectedGroup;
    if (profile === "alpha" || profile === "core" || profile === "thematic" || profile === "stocks") {
      const inBook = (sym: string) =>
        profile === "core" ? coreSymbols.has(symbolToTicker(sym))
        : profile === "thematic" ? thematicSymbols.has(symbolToTicker(sym))
        : profile === "stocks" ? isStockSym(sym)
        : !notAlpha(sym);
      const alphaHoldings = selectedGroup.holdings.filter(
        (h) => h.assetClass === "equity" && inBook(h.symbol)
      );
      const totalW = alphaHoldings.reduce((s, h) => s + h.weightInClass, 0);
      profGroup = {
        ...selectedGroup,
        holdings: totalW > 0 ? alphaHoldings.map((h) => ({ ...h, weightInClass: h.weightInClass / totalW })) : alphaHoldings,
      };
    }

    // Compute total value for this profile using PREVIOUS CLOSE prices.
    // Rebalance quantities must match the trading desk which runs off prior close.
    const bd = backdateRef.current;
    const sizingFx = bd ? bd.fxSizing : prevCloseUsdCad;
    const txnIso = bd ? bd.iso : new Date().toISOString();
    let totalValCad = profPortfolio?.cashBalance || 0;
    const holdingInfo: { symbol: string; modelPct: number; units: number; priceCad: number; currency: "CAD" | "USD"; costBasis: number }[] = [];
    for (const h of profGroup.holdings) {
      let alloc = 0;
      if (h.assetClass === "fixedIncome") alloc = pWeights.fixedIncome;
      else if (h.assetClass === "equity") alloc = pWeights.equity;
      else if (h.assetClass === "alternative") alloc = pWeights.alternatives;
      const modelPct = h.weightInClass * alloc;
      if (modelPct <= 0) continue;

      const pos = profPositionMap.get(h.symbol);
      const units = pos?.units || 0;
      const costBasis = pos?.costBasis || sharedCostBasisMap.get(h.symbol) || 0;
      // Use previous close for rebalance math; fall back to live if unavailable.
      // Back-dated: the close BEFORE the chosen day, never today's prices.
      const price = bd
        ? (bd.sizing[h.symbol] || switchPxRef.current[h.symbol] || 0)
        : (prevCloses[h.symbol] || switchPxRef.current[h.symbol] || livePrices[h.symbol] || 0);
      const fxRate = h.currency === "USD" ? sizingFx : 1;
      const priceCad = price * fxRate;
      totalValCad += units * priceCad;
      holdingInfo.push({ symbol: h.symbol, modelPct, units, priceCad, currency: h.currency, costBasis });
    }
    // Names the latest staged apply removed from the model: target 0, so the
    // loop below sells them out (MF → pending dollar sell). Matched against the
    // UNFILTERED group so a Core ETF is never mistaken for an exit on Alpha.
    for (const pos of profPortfolio?.positions || []) {
      if (pos.units <= 0 || !stagedExits.some((x) => symbolEq(x, pos.symbol))) continue;
      if (selectedGroup.holdings.some((h) => symbolEq(h.symbol, pos.symbol))) continue;
      const usd = tickerIsUsd(pos.symbol, pimModels);
      const price = bd ? (bd.sizing[pos.symbol] || 0) : (prevCloses[pos.symbol] || livePrices[pos.symbol] || 0);
      const priceCad = price * (usd ? sizingFx : 1);
      totalValCad += pos.units * priceCad;
      holdingInfo.push({ symbol: pos.symbol, modelPct: 0, units: pos.units, priceCad, currency: usd ? "USD" : "CAD", costBasis: pos.costBasis || sharedCostBasisMap.get(pos.symbol) || 0 });
    }

    const transactions: PimTransaction[] = [];
    const updatedPositionMap = new Map<string, { units: number; costBasis: number }>();
    for (const hi of holdingInfo) {
      const pos = profPositionMap.get(hi.symbol);
      updatedPositionMap.set(hi.symbol, {
        units: pos?.units || 0,
        costBasis: pos?.costBasis || sharedCostBasisMap.get(hi.symbol) || 0,
      });
    }

    for (const hi of holdingInfo) {
      const execPriceStr = priceOverrides[hi.symbol];
      let execPrice = parseFloat(execPriceStr);
      // Back-dated: that day's NAV is already known, so a mutual fund settles
      // at it now instead of waiting as a pending trade.
      const navThatDay = bd && isFundservCode(hi.symbol) ? bd.asOfClose[hi.symbol] || 0 : 0;
      if (navThatDay > 0 && !(execPrice > 0)) execPrice = navThatDay;
      const isMutualFund = isFundservCode(hi.symbol) && !(navThatDay > 0);

      // Mutual funds: we don't need an exec price — we record dollar amount
      // Stocks/ETFs: need an exec price
      if (!isMutualFund && (!execPrice || isNaN(execPrice))) continue;

      const targetValueCad = totalValCad * hi.modelPct;
      const deltaValueCad = targetValueCad - (hi.units * hi.priceCad);

      if (!isMutualFund) {
        // Stocks/ETFs: settle immediately
        // A name with a target but NO sizing price cannot be sized: the old
        // arithmetic read that as "target 0 units" and sold the whole
        // position. Leave it untraded instead.
        if (!(hi.priceCad > 0) && hi.modelPct > 0) continue;
        const targetUnits = hi.priceCad > 0 ? targetValueCad / hi.priceCad : 0;
        const deltaUnits = targetUnits - hi.units;
        if (Math.abs(deltaUnits) < 0.001) continue; // skip only rounding noise

        const direction = deltaUnits > 0 ? "buy" as const : "sell" as const;
        const fxRate = hi.currency === "USD" ? (bd ? bd.fxAsOf : usdCadRate) : 1;
        const execPriceCad = execPrice * fxRate;

        const pos = updatedPositionMap.get(hi.symbol)!;
        const oldUnits = pos.units;
        const oldCostBasis = pos.costBasis;
        const newUnits = oldUnits + deltaUnits;

        let newCostBasis = oldCostBasis;
        if (direction === "buy" && newUnits > 0) {
          newCostBasis = (oldUnits * oldCostBasis + Math.abs(deltaUnits) * execPriceCad) / newUnits;
        }

        updatedPositionMap.set(hi.symbol, { units: Math.max(0, newUnits), costBasis: parseFloat(newCostBasis.toFixed(4)) });

        transactions.push({
          id: generateId(),
          date: txnIso,
          groupId: selectedGroupId,
          type: "rebalance",
          symbol: hi.symbol,
          direction,
          price: execPrice,
          targetWeight: hi.modelPct,
          status: "settled",
          profile,
          ...(navThatDay > 0 && bd ? { notes: `NAV ${bd.asOf}`, settledAt: txnIso } : {}),
        });
      } else {
        // Mutual funds: pending — record dollar amount, settle when NAV is known
        if (Math.abs(deltaValueCad) < 0.01) continue; // skip only rounding noise
        const direction = deltaValueCad > 0 ? "buy" as const : "sell" as const;

        transactions.push({
          id: generateId(),
          date: txnIso,
          groupId: selectedGroupId,
          type: "rebalance",
          symbol: hi.symbol,
          direction,
          price: 0, // unknown until settlement
          targetWeight: hi.modelPct,
          status: "pending",
          targetAmount: parseFloat(Math.abs(deltaValueCad).toFixed(2)),
          profile,
        });
      }
    }

    // Build updated position list (only for settled trades)
    const newPositions: PimPosition[] = [];
    for (const [symbol, data] of updatedPositionMap) {
      newPositions.push({ symbol, units: parseFloat(data.units.toFixed(4)), costBasis: data.costBasis });
    }

    return { transactions, positionUpdates: newPositions };
  }, [selectedGroup, positions, selectedGroupId, prevCloses, livePrices, usdCadRate, prevCloseUsdCad, sharedCostBasisMap, coreSymbols, thematicSymbols, notAlpha, isStockSym, stagedExits]);

  // Compute pending trades across all profiles
  const pendingTrades = useMemo(() => {
    return groupState.transactions.filter((t) => t.status === "pending");
  }, [groupState.transactions]);

  const handleExecuteRebalance = useCallback(async (pricesArg?: Record<string, string>): Promise<number> => {
    if (!selectedGroup || !profileWeights) return 0;
    const execPrices = pricesArg ?? rebalancePrices;

    // Execute for active profile
    const { transactions, positionUpdates } = await executeRebalanceForProfile(activeProfile, execPrices);
    if (transactions.length === 0) return 0;

    const newPrices: Record<string, number> = { ...(groupState.lastRebalance?.prices || {}) };
    for (const t of transactions) {
      if (t.price > 0) newPrices[t.symbol] = t.price;
    }

    // Merge positions
    const existingPositions = currentPositions?.positions || [];
    const rebalancedSymbols = new Set(positionUpdates.map((p) => p.symbol));
    const keptPositions = existingPositions.filter((p) => !rebalancedSymbols.has(p.symbol));
    const mergedPositions = [...keptPositions, ...positionUpdates];

    const updatedPortfolio: PimPortfolioPositions = {
      groupId: selectedGroupId,
      profile: activeProfile,
      positions: mergedPositions,
      cashBalance: currentPositions?.cashBalance || 0,
      lastUpdated: new Date().toISOString(),
    };
    const otherPortfolios = positions.filter(
      (p) => !(p.groupId === selectedGroupId && p.profile === activeProfile)
    );
    // Sync costBasis across profiles
    const costBasisMap = new Map<string, number>();
    for (const p of positionUpdates) {
      if (p.costBasis > 0) costBasisMap.set(p.symbol, p.costBasis);
    }
    const synced = otherPortfolios.map((p) => {
      if (p.groupId !== selectedGroupId) return p;
      const syncedPos = p.positions.map((pos) => {
        const newCost = costBasisMap.get(pos.symbol);
        return newCost != null ? { ...pos, costBasis: newCost } : pos;
      });
      return { ...p, positions: syncedPos };
    });
    const allPositions = [...synced, updatedPortfolio];
    setPositions(allPositions);

    try {
      await fetch("/api/kv/pim-positions", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(backdateRef.current ? { "x-trade-date": backdateRef.current.asOf } : {}) },
        body: JSON.stringify({ portfolios: allPositions }),
      });
    } catch { /* ignore */ }

    // Update portfolio state
    const updatedState: PimPortfolioState = {
      ...pimPortfolioState,
      groupStates: [
        ...pimPortfolioState.groupStates.filter((gs) => gs.groupId !== selectedGroupId),
        {
          ...groupState,
          lastRebalance: { date: backdateRef.current?.iso ?? new Date().toISOString(), prices: newPrices },
          transactions: [...groupState.transactions, ...transactions],
        },
      ],
      lastUpdated: new Date().toISOString(),
    };
    updatePimPortfolioState(updatedState);
    setShowRebalance(false);
    // Don't clear rebalancePrices — they're shared across profiles for cross-model use
    fetchPrices();
    return transactions.length;
  }, [sortedRows, rebalancePrices, totalValueCadSummary, usdCadRate, positionMap, sharedCostBasisMap,
      positions, currentPositions, activeProfile, selectedGroup, profileWeights,
      pimPortfolioState, selectedGroupId, groupState, updatePimPortfolioState, fetchPrices,
      executeRebalanceForProfile]);

  // Execute rebalance across ALL profiles at once (cross-model price sharing)
  const handleExecuteAllProfiles = useCallback(async (pricesArg?: Record<string, string>): Promise<number> => {
    if (!selectedGroup) return 0;
    const execPrices = pricesArg ?? rebalancePrices;

    let allNewTransactions: PimTransaction[] = [];
    let allPositionsList = [...positions];
    const newPrices: Record<string, number> = { ...(groupState.lastRebalance?.prices || {}) };

    for (const profile of availableProfiles) {
      const { transactions, positionUpdates } = await executeRebalanceForProfile(profile, execPrices);
      if (transactions.length === 0) continue;

      for (const t of transactions) {
        if (t.price > 0) newPrices[t.symbol] = t.price;
      }
      allNewTransactions = [...allNewTransactions, ...transactions];

      // Get existing portfolio for this profile
      const existingPortfolio = allPositionsList.find(
        (p) => p.groupId === selectedGroupId && p.profile === profile
      );
      const existingPos = existingPortfolio?.positions || [];
      const updatedSymbols = new Set(positionUpdates.map((p) => p.symbol));
      const keptPos = existingPos.filter((p) => !updatedSymbols.has(p.symbol));
      const mergedPos = [...keptPos, ...positionUpdates];

      const updatedPortfolio: PimPortfolioPositions = {
        groupId: selectedGroupId,
        profile,
        positions: mergedPos,
        cashBalance: existingPortfolio?.cashBalance || 0,
        lastUpdated: new Date().toISOString(),
      };

      allPositionsList = [
        ...allPositionsList.filter((p) => !(p.groupId === selectedGroupId && p.profile === profile)),
        updatedPortfolio,
      ];
    }

    // Sync costBasis across all profiles
    const costBasisMap = new Map<string, number>();
    for (const p of allPositionsList) {
      if (p.groupId !== selectedGroupId) continue;
      for (const pos of p.positions) {
        if (pos.costBasis > 0 && !costBasisMap.has(pos.symbol)) {
          costBasisMap.set(pos.symbol, pos.costBasis);
        }
      }
    }
    allPositionsList = allPositionsList.map((p) => {
      if (p.groupId !== selectedGroupId) return p;
      return {
        ...p,
        positions: p.positions.map((pos) => {
          const synced = costBasisMap.get(pos.symbol);
          return synced != null ? { ...pos, costBasis: synced } : pos;
        }),
      };
    });

    setPositions(allPositionsList);
    try {
      await fetch("/api/kv/pim-positions", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(backdateRef.current ? { "x-trade-date": backdateRef.current.asOf } : {}) },
        body: JSON.stringify({ portfolios: allPositionsList }),
      });
    } catch { /* ignore */ }

    const updatedState: PimPortfolioState = {
      ...pimPortfolioState,
      groupStates: [
        ...pimPortfolioState.groupStates.filter((gs) => gs.groupId !== selectedGroupId),
        {
          ...groupState,
          lastRebalance: { date: backdateRef.current?.iso ?? new Date().toISOString(), prices: newPrices },
          transactions: [...groupState.transactions, ...allNewTransactions],
        },
      ],
      lastUpdated: new Date().toISOString(),
    };
    updatePimPortfolioState(updatedState);
    setShowRebalance(false);
    setRebalancePrices({});
    fetchPrices();
    return allNewTransactions.length;
  }, [selectedGroup, availableProfiles, rebalancePrices, positions, pimPortfolioState,
      selectedGroupId, groupState, updatePimPortfolioState, fetchPrices, executeRebalanceForProfile]);

  // Fetch NAV prices for pending mutual fund trades using the same /api/prices
  // route that the rest of the app uses for live fund pricing (Barchart EOD).
  const handleFetchSettlementPrices = useCallback(async () => {
    const fundSymbols = [...new Set(pendingTrades.map((t) => t.symbol))];
    if (fundSymbols.length === 0) return;

    setSettlementLoading(true);
    try {
      const res = await fetch("/api/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers: fundSymbols }),
      });
      if (res.ok) {
        const data = await res.json();
        const prices: Record<string, string> = {};
        for (const sym of fundSymbols) {
          const price = data.prices?.[sym];
          if (price != null && price > 0) {
            prices[sym] = price.toFixed(4);
          }
        }
        setSettlementPrices((prev) => ({ ...prev, ...prices }));
      }
    } catch { /* ignore */ }
    setSettlementLoading(false);
  }, [pendingTrades]);

  // Open settlement panel and auto-fetch prices
  const handleOpenSettlement = useCallback(() => {
    setShowSettlement(true);
    handleFetchSettlementPrices();
  }, [handleFetchSettlementPrices]);

  // Settle pending mutual fund trades: calculate units from targetAmount / NAV
  const handleSettlePending = useCallback(async () => {
    if (pendingTrades.length === 0) return;
    setSettling(true);

    let updatedPositionsList = [...positions];
    const settledTransactions: PimTransaction[] = [];
    const now = new Date().toISOString();

    for (const trade of pendingTrades) {
      const navStr = settlementPrices[trade.symbol];
      const nav = parseFloat(navStr);
      if (!nav || isNaN(nav) || nav <= 0) continue;

      const profile = trade.profile || activeProfile;
      const targetAmount = trade.targetAmount || 0;
      if (targetAmount <= 0) continue;

      const units = targetAmount / nav;

      // Find the portfolio for this profile
      const portfolioIdx = updatedPositionsList.findIndex(
        (p) => p.groupId === selectedGroupId && p.profile === profile
      );
      if (portfolioIdx === -1) continue;

      const portfolio = updatedPositionsList[portfolioIdx];
      const existingPos = portfolio.positions.find((p) => p.symbol === trade.symbol);
      const oldUnits = existingPos?.units || 0;
      const oldCostBasis = existingPos?.costBasis || sharedCostBasisMap.get(trade.symbol) || 0;

      let newUnits: number;
      let newCostBasis: number;

      if (trade.direction === "buy") {
        newUnits = oldUnits + units;
        newCostBasis = newUnits > 0
          ? (oldUnits * oldCostBasis + units * nav) / newUnits
          : nav;
      } else {
        newUnits = Math.max(0, oldUnits - units);
        newCostBasis = oldCostBasis; // ACB per unit stays same on sell
      }

      // Update position in portfolio
      const updatedPos = portfolio.positions.map((p) =>
        p.symbol === trade.symbol
          ? { ...p, units: parseFloat(newUnits.toFixed(4)), costBasis: parseFloat(newCostBasis.toFixed(4)) }
          : p
      );
      // If position didn't exist, add it
      if (!existingPos) {
        updatedPos.push({
          symbol: trade.symbol,
          units: parseFloat(units.toFixed(4)),
          costBasis: parseFloat(nav.toFixed(4)),
        });
      }

      updatedPositionsList[portfolioIdx] = {
        ...portfolio,
        positions: updatedPos,
        lastUpdated: now,
      };

      // Mark transaction as settled
      settledTransactions.push({
        ...trade,
        status: "settled",
        price: nav,
        settledAt: now,
      });
    }

    // Sync costBasis across profiles
    const costBasisMap = new Map<string, number>();
    for (const p of updatedPositionsList) {
      if (p.groupId !== selectedGroupId) continue;
      for (const pos of p.positions) {
        if (pos.costBasis > 0 && !costBasisMap.has(pos.symbol)) {
          costBasisMap.set(pos.symbol, pos.costBasis);
        }
      }
    }
    updatedPositionsList = updatedPositionsList.map((p) => {
      if (p.groupId !== selectedGroupId) return p;
      return {
        ...p,
        positions: p.positions.map((pos) => {
          const synced = costBasisMap.get(pos.symbol);
          return synced != null ? { ...pos, costBasis: synced } : pos;
        }),
      };
    });

    setPositions(updatedPositionsList);
    try {
      await fetch("/api/kv/pim-positions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ portfolios: updatedPositionsList }),
      });
    } catch { /* ignore */ }

    // Update transactions: replace pending with settled
    const settledIds = new Set(settledTransactions.map((t) => t.id));
    const updatedTransactions = [
      ...groupState.transactions.filter((t) => !settledIds.has(t.id)),
      ...settledTransactions,
    ];

    const updatedState: PimPortfolioState = {
      ...pimPortfolioState,
      groupStates: [
        ...pimPortfolioState.groupStates.filter((gs) => gs.groupId !== selectedGroupId),
        { ...groupState, transactions: updatedTransactions },
      ],
      lastUpdated: now,
    };
    updatePimPortfolioState(updatedState);
    setShowSettlement(false);
    setSettlementPrices({});
    setSettling(false);
    fetchPrices();
  }, [pendingTrades, settlementPrices, positions, activeProfile, selectedGroupId,
      sharedCostBasisMap, groupState, pimPortfolioState, updatePimPortfolioState, fetchPrices]);

  // handleResolveBuyTicker (free-text ticker name lookup) was removed
  // when the Buy input switched to a Watchlist-only dropdown — the name
  // is now read directly from the picked Stock instead of being
  // resolved via /api/company-name on blur.

  /**
   * Execute a single trade from the Buy / Sell queue.
   *
   * Three shapes a trade can take:
   *   - Buy-only:     sellSymbol="", buyTicker set      → deploy cash
   *   - Sell-only:    sellSymbol set,  buyTicker=""     → raise cash
   *   - Switch:       both set                          → sell then buy
   *
   * Partial sell (sellPercent < 100):
   *   - pm:pim-positions: reduce sold units by X%, route proceeds into
   *     the bought position. Per-unit cost basis on the residual sold
   *     position is preserved.
   *   - pm:stocks: sold STAYS in Portfolio (not demoted to Watchlist).
   *   - pm:pim-models: NOT touched — target model weights are a
   *     separate concern from realized positions.
   *
   * Full sell (sellPercent === 100, the default):
   *   - All of the above plus the original atomic pim-models swap and
   *     Portfolio → Watchlist demotion for the sold ticker.
   *
   * Returns { ok, error } so the multi-trade caller can surface per-row
   * results.
   */
  const executeTrade = useCallback(async (trade: QueuedTrade): Promise<{ ok: boolean; error?: string; warning?: string }> => {
    // A switch run inside a rebalance recorded as of an earlier day: that
    // day's USD/CAD rate and timestamp. Otherwise today's, exactly as before.
    const tradeFx = backdateRef.current ? backdateRef.current.fxAsOf : usdCadRate;
    const txnIso = backdateRef.current ? backdateRef.current.iso : new Date().toISOString();
    const sellPrice = trade.sellSymbol ? parseFloat(trade.sellPrice) : 0;
    const buyPrice = trade.buyTicker ? parseFloat(trade.buyPrice) : 0;
    const buyTicker = trade.buyTicker.trim().toUpperCase();
    const sellPercentRaw = parseFloat(trade.sellPercent);
    const sellPercent = Number.isFinite(sellPercentRaw)
      ? Math.max(1, Math.min(100, sellPercentRaw))
      : 100;
    const isPartialSell = !!trade.sellSymbol && sellPercent < 100;
    /** A switch owns its own pm:pim-models write; helpers must not race it. */
    const isSwitch = !!trade.sellSymbol && !!buyTicker;
    const sellOnly = !!trade.sellSymbol && !buyTicker;
    const buyOnly = !trade.sellSymbol && !!buyTicker;

    // Validation per trade.
    if (!buyTicker && !trade.sellSymbol) {
      return { ok: false, error: "Empty trade — pick a sell, a buy, or both" };
    }
    if (buyTicker && !buyPrice) {
      return { ok: false, error: `${buyTicker}: buy price required` };
    }
    if (trade.sellSymbol && !sellPrice) {
      return { ok: false, error: `${trade.sellSymbol}: sell price required` };
    }

    // Local ticker-matcher (mirrors the one in StockContext).
    const tickerEq = (a: string, b: string) =>
      a === b || a.replace("-T", ".TO") === b.replace("-T", ".TO");

    /** Model group ids this trade does NOT apply to — the unticked models in
     *  the ticket, plus the No-US-Situs auto-rule. An excluded model is left
     *  completely untouched: no sell, no buy, no position change, no
     *  transaction row. Applies to a sale on its own as well. */
    const excludedSet = new Set(trade.excludedGroupIds || []);

    /** Groups where the model got the bought holding but the book got no
     *  shares, because there was no sold position there to fund it. */
    const unitlessBuyGroups: string[] = [];
    /** Core / Managed Alpha / Stocks books that could not be re-sized after the
     *  trade because a holding has no price. */
    const unsizedSleeveBooks: string[] = [];
    /** Set when a partial trim could not move the model target, because the
     *  sold name is an equal-weighted individual stock. */
    let partialTrimNotApplied = false;
    /** Groups where a non-equity trim could not move the model target because
     *  the sold name is its sleeve's only holding — the freed weight has
     *  nowhere inside the sleeve to go. Position still trims. */
    const soleSleeveGroups: string[] = [];
    /** Buy-only: profiles where the name carries no model target, so no
     *  units could be sized. */
    const buyOnlyNoTargetGroups: string[] = [];

    // ── Capture PRE-mutation pim-models snapshot for the atomic swap.
    // A single Execute Switch action is treated as ONE firm-wide position
    // change: the bought ticker replaces the sold ticker in EVERY group
    // that currently holds the sold ticker, inheriting each group's own
    // weightInClass and rebalance-price drift. Groups that already hold
    // the bought ticker are skipped (to avoid double-holding) and surfaced
    // to the user. Groups without the sold ticker are untouched.
    // Read from refs so back-to-back trades in Execute All see the
    // post-previous-trade state. Reading from `pimModels` directly
    // would close over the pre-loop snapshot for every iteration.
    const originalPim = pimModelsRef.current;
    /** Trading currency of the bought name, and of any other symbol. */
    const buyCcy: "CAD" | "USD" = trade.buyCurrency ?? symbolCurrency(buyTicker, originalPim);
    const isUsd = (sym: string): boolean =>
      buyTicker && tickerEq(sym, buyTicker) ? buyCcy === "USD" : tickerIsUsd(sym, originalPim);
    const nowIso = new Date().toISOString();

    /** Sleeve of the bought security (explicit from the buy ticket). */
    const buyAC: PimAssetClass = trade.buyAssetClass || "equity";
    /** Sleeve of the sold holding, from the first model that holds it. */
    const soldClass: PimAssetClass | undefined = trade.sellSymbol
      ? originalPim.groups
          .flatMap((g) => g.holdings)
          .find((h) => tickerEq(h.symbol, trade.sellSymbol))?.assetClass
      : undefined;

    // A switch must stay inside one sleeve. Selling JBND (fixed income) to
    // buy an equity name — or vice versa — moves weight BETWEEN asset
    // classes, and weightInClass cannot express that: each sleeve must still
    // sum to 100% of itself, with the mix owned by the profile allocations.
    // The old behaviour silently filed the buy under the sold name's class,
    // which kept the sums valid but put the security in the wrong bucket.
    if (trade.sellSymbol && buyTicker && soldClass && buyAC !== soldClass) {
      const label = (ac: PimAssetClass) =>
        ac === "fixedIncome" ? "fixed income" : ac === "alternative" ? "alternatives" : "equity";
      return {
        ok: false,
        error: `${displayTicker(trade.sellSymbol)} is ${label(soldClass)} but ${buyTicker} is marked ${label(buyAC)} — a cross-class switch changes the asset mix, which profile allocations own. Pick a same-class replacement (or fix the Bucket selector), or do a sell-only and adjust the mix separately.`,
      };
    }

    /** C$ price for sizing the sleeve books: the trade's own, else the live one. */
    const bookPriceCad = (sym: string): number => {
      const px = trade.sellSymbol && tickerEq(sym, trade.sellSymbol) ? sellPrice
        : buyTicker && tickerEq(sym, buyTicker) ? buyPrice
        : livePrices[sym] || boughtPxRef.current.get(sym) || 0;
      return px * (isUsd(sym) ? tradeFx : 1);
    };
    if (trade.intoCore) {
      const unpriced = new Set(positionsRef.current
        .filter((pp) => !excludedSet.has(pp.groupId) && (pp.profile === "alpha" || pp.profile === "thematic" || pp.profile === "core"))
        .flatMap((pp) => pp.positions.filter((x) => x.units > 0 && !(bookPriceCad(x.symbol) > 0)).map((x) => displayTicker(x.symbol))));
      if (unpriced.size > 0) return { ok: false, error: `no price yet for ${[...unpriced].join(", ")}. Press Refresh, wait for prices, then try again.` };
    }
    /** Bucket targets after this trade (unchanged unless weight moved to Core). */
    const targetsAfter = (): Pick<PimModelData, "sleeveTargets"> => {
      const pimSold = trade.intoCore ? modelPlan.find((x) => x.groupId === "pim")?.soldHolding : undefined;
      return originalPim.sleeveTargets && pimSold
        ? { sleeveTargets: shiftTargetsToCore(originalPim.sleeveTargets, pimSold.weightInClass * (sellPercent / 100)) }
        : {};
    };

    type SwapPlan = {
      groupId: string;
      groupName: string;
      soldHolding: PimHolding;
    };
    const swapPlan: SwapPlan[] = [];
    const skippedDueToBoughtPresent: string[] = [];
    if (trade.sellSymbol) {
      for (const g of originalPim.groups) {
        // Unticked models are left COMPLETELY untouched — neither leg
        // executes there. The old semantics ("cannot buy here, but the sell
        // still applies") sold JBND out of excluded models with no buy to
        // absorb the weight, skewing the sleeve (15.4/12.6 instead of 14/14)
        // and trimming positions the PM had explicitly opted out of.
        if (excludedSet.has(g.id)) continue;
        const sold = g.holdings.find((h) => tickerEq(h.symbol, trade.sellSymbol));
        if (!sold) continue;
        // Bought name already here in the same sleeve: the sold weight is ADDED
        // to it (the second of two sales funding one buy lands here). Only a
        // different sleeve is refused.
        const already = buyTicker ? g.holdings.find((h) => tickerEq(h.symbol, buyTicker)) : undefined;
        if (already && already.assetClass !== sold.assetClass) {
          skippedDueToBoughtPresent.push(g.name);
          continue;
        }
        swapPlan.push({ groupId: g.id, groupName: g.name, soldHolding: sold });
      }
    }

    // Every group holding the sold ticker. A partial sell trims the target
    // everywhere the trade applies.
    // Excluded groups are skipped for the same reason as swapPlan: unticked
    // means the model is not part of this trade at all.
    const trimPlan: SwapPlan[] = [];
    if (trade.sellSymbol) {
      for (const g of originalPim.groups) {
        if (excludedSet.has(g.id)) continue;
        const sold = g.holdings.find((h) => tickerEq(h.symbol, trade.sellSymbol));
        if (sold) trimPlan.push({ groupId: g.id, groupName: g.name, soldHolding: sold });
      }
    }

    /** The plan that drives model writes + transaction-tape grouping. */
    const modelPlan = isPartialSell ? trimPlan : swapPlan;

    // Eligible models that do NOT hold the sold name still need the BUY.
    // Ticking a model means "this model should own the bought name"; whether
    // it happened to hold the name being sold is a separate question. Only
    // groups holding the sold ticker used to be touched, so a switch funded
    // from GRNJ silently skipped KPMG — which never held GRNJ — and LITE
    // never reached it even though KPMG was ticked. The residual rule funds
    // the addition from that model's own Core ETFs.
    const buyOnlyAddGroups: string[] = [];
    if (buyTicker && !trade.replaceOnly) {
      for (const g of originalPim.groups) {
        if (excludedSet.has(g.id)) continue;
        if (modelPlan.some((p) => p.groupId === g.id)) continue;
        if (g.holdings.some((h) => tickerEq(h.symbol, buyTicker))) continue;
        buyOnlyAddGroups.push(g.id);
      }
    }
    const buyOnlyAddSet = new Set(buyOnlyAddGroups);

    const affectedGroupIds = new Set([
      ...modelPlan.map((p) => p.groupId),
      ...buyOnlyAddGroups,
    ]);

    // ── Resolve buy-side metadata up front so the atomic swap and the
    // addStock call share the same name / instrumentType / sector.
    // Only relevant when there IS a buy side — sell-only trades skip
    // this whole block.
    // ── Per-model eligibility for the bought ticker.
    // `trade.excludedGroupIds` is the set of model groups the user (or the
    // No-US-Situs auto-rule) has marked the buy INELIGIBLE for. Build the
    // full eligibility map so it can be persisted on pm:stocks (stock-page
    // display + future ops) and consulted by addToPimModels on pure buys.
    const eligibilityMap: Record<string, boolean> = {};
    for (const g of originalPim.groups) {
      eligibilityMap[g.id] = !excludedSet.has(g.id);
    }

    let buyName = trade.buyName || buyTicker;
    let buyInstrumentType: InstrumentType = trade.buyInstrumentType ?? "stock";
    let buySector = "";
    /** The buy-side Stock, passed to rebalanceStockWeights as `extraStock`.
     *  That function classifies holdings off the `stocks` context array, which
     *  has NOT re-rendered with a stock added moments earlier in this same
     *  function — without this the fresh name falls through to the legacy
     *  lookup, is treated as a residual-absorbing Core ETF, and silently
     *  inflates. `extraStock` exists precisely for this race. */
    let buyStockForRebalance: Stock | undefined;
    if (buyTicker) {
      // Important distinction:
      //   - existingStock — stock exists in ANY bucket (Portfolio OR Watchlist).
      //   - isOnWatchlist — stock exists but bucket === "Watchlist" today.
      // The Buy/Sell flow needs to promote a held-on-Watchlist name to
      // Portfolio so the Dashboard + stock pages reflect that it's now owned.
      // Previous version checked `scoredStocks.some(...)` and called the
      // result `existsInPortfolio`, but scoredStocks includes BOTH buckets —
      // so buying a Watchlist name silently left the bucket unchanged while
      // pim-models / positions were updated correctly. That mismatch is what
      // left AVGO + ORCL stuck on the Watchlist after the last trade.
      const existingStock = stocks.find((s) => tickerEq(s.ticker, buyTicker));
      const isOnWatchlist = existingStock?.bucket === "Watchlist";
      // Bought by an earlier leg of THIS run. `stocks` has not caught up yet,
      // so adding it (or flipping its bucket) again would duplicate or undo it.
      const boughtEarlier = boughtThisRunRef.current.get(buyTicker);
      try {
        const res = await fetch(`/api/company-name?tickers=${encodeURIComponent(buyTicker)}`);
        if (res.ok) {
          const data = await res.json();
          if (data.names?.[buyTicker]) buyName = data.names[buyTicker];
          if (data.sectors?.[buyTicker]) buySector = data.sectors[buyTicker];
          // A type already looked up by the caller wins: this lookup answers
          // "stock" when it finds nothing.
          if (data.types?.[buyTicker] && !trade.buyInstrumentType) buyInstrumentType = data.types[buyTicker] as InstrumentType;
        }
      } catch { /* fallback to defaults */ }

      if (boughtEarlier) {
        buyStockForRebalance = boughtEarlier;
      } else if (!existingStock) {
        const stock: Stock = {
          ticker: buyTicker,
          name: buyName,
          instrumentType: buyInstrumentType,
          bucket: "Portfolio",
          sector: buyInstrumentType === "etf" || buyInstrumentType === "mutual-fund" ? "" : buySector,
          beta: 1.0,
          weights: { portfolio: 0 },
          scores: { ...ZERO_SCORES },
          notes: "",
          ...(trade.buyBucket ? { designation: trade.buyBucket } : {}),
          ...(excludedSet.size > 0 ? { modelEligibility: eligibilityMap } : {}),
          ...(trade.buyCurrency ? { currency: trade.buyCurrency } : {}),
        };
        // isSwitch: the atomic swap below computes and writes the final
        // model state. Letting addStock persist its own version first is what
        // diluted every stock and left the sold holding in place.
        buyStockForRebalance = stock;
        addStock(stock, { skipPimModels: isSwitch, assetClass: buyAC });
      } else {
        buyStockForRebalance = existingStock;
        // A fund taking over another fund's bucket: record it on a stock
        // record that has no designation yet (never overwrite one).
        if (trade.buyBucket && !existingStock.designation) {
          buyStockForRebalance = { ...existingStock, designation: trade.buyBucket };
          updateStockFields(buyTicker, { designation: trade.buyBucket });
        }
        // Persist any user-set eligibility BEFORE the bucket flip so the
        // addToPimModels triggered by moveBucket (Watchlist → Portfolio)
        // respects the choice. (For switches the atomic swap below
        // overrides pim-models membership anyway, but eligibility still
        // needs to land on the stock for stock-page consistency.)
        if (excludedSet.size > 0) {
          updateStockFields(buyTicker, { modelEligibility: eligibilityMap });
        }
        // Promote Watchlist → Portfolio. Synchronously flips bucket on
        // pm:stocks; the atomic swap below then overrides the pim-models
        // state (which moveBucket touches via addToPimModels). Order is
        // safe: the atomic swap runs last and `updatePimModels(nextPim)`
        // is built from pimModelsRef.current, so it wins.
        if (isOnWatchlist) {
          moveBucket(existingStock.ticker, {
            skipPimModels: isSwitch,
            eligibility: excludedSet.size > 0 ? eligibilityMap : undefined,
            assetClass: buyAC,
          });
        }
      }
      if (buyStockForRebalance) {
        boughtPxRef.current.set(buyTicker, buyPrice);
        boughtThisRunRef.current.set(buyTicker, { ...buyStockForRebalance, bucket: "Portfolio" });
      }
    }

    // ── Move sold ticker Portfolio → Watchlist (operates on pm:stocks,
    // which is not per-group). moveBucket triggers removeFromPimModels
    // which rebalances; that's overwritten below by the atomic swap so
    // the intermediate state doesn't survive.
    //
    // SKIPPED for partial sells — the position is being reduced, not
    // closed out, so the stock stays in Portfolio.
    /** Excluded models that still hold the sold name after a full sell —
     *  the name is NOT fully exited, so the Portfolio → Watchlist demotion
     *  must not happen. */
    const soldKeptInGroups: string[] = excludedSet.size > 0 && trade.sellSymbol && !isPartialSell
      ? originalPim.groups
          .filter((g) => excludedSet.has(g.id) && g.holdings.some((h) => tickerEq(h.symbol, trade.sellSymbol)))
          .map((g) => g.name)
      : [];

    // The model write for the sale always belongs to this function (the swap,
    // or the sell-only block below), never to moveBucket: two writers of
    // pm:pim-models for one trade race each other. Called once the model write
    // has gone through, so a refused trade never leaves the name demoted.
    const demoteSold = () => {
      if (!trade.sellSymbol || isPartialSell || soldKeptInGroups.length > 0) return;
      const soldStock = stocks.find((s) => tickerEq(s.ticker, trade.sellSymbol));
      if (soldStock?.bucket === "Portfolio") moveBucket(soldStock.ticker, { skipPimModels: true });
    };

    // ── Partial sell: the model target moves too.
    //
    // This used to be skipped entirely ("model weights stay as designed"),
    // on the theory that a partial sell is a drift correction. It isn't — a
    // partial sell is a deliberate reduction in the target, and skipping the
    // model write produced two failures. The sold name kept its full target,
    // so the app immediately advised buying back what had just been trimmed;
    // and when the sell funded a NEW name, that name got units in
    // pm:pim-positions with no holding in pm:pim-models at all. The
    // Positioning table iterates MODEL holdings, so such a position is not
    // merely mis-weighted — it cannot render, and its value is missing from
    // the denominator every other weight is computed against.
    //
    // So: trim the sold holding by the fraction sold, add the bought name
    // where it is eligible and not already present, and let the standing
    // residual rule redistribute. Weight is moved, never created, so the
    // asset-class sum is preserved by construction.
    if (isPartialSell && trimPlan.length > 0) {
      const keepFraction = 1 - sellPercent / 100;
      const partialBuyCurrency = buyCcy;

      const updatedGroups = originalPim.groups.map((g) => {
        const plan = trimPlan.find((p) => p.groupId === g.id);
        if (!plan) {
          if (!buyOnlyAddSet.has(g.id) || !buyTicker) return g;
          // Eligible model that doesn't hold the sold name — add the buy.
          // Equity buys are funded by the residual rule (Core ETFs shrink);
          // non-equity buys have no Core sleeve to fund them, so they land
          // at 0 target and are surfaced via the no-target warning.
          const added: PimHolding[] = [
            ...g.holdings,
            {
              name: buyName.toUpperCase(),
              symbol: buyTicker,
              currency: partialBuyCurrency,
              assetClass: buyAC,
              weightInClass: 0,
            },
          ];
          return buyAC === "equity"
            ? { ...g, holdings: rebalanceStockWeights(added, buyStockForRebalance, g.id) }
            : { ...g, holdings: added };
        }

        const soldAC = plan.soldHolding.assetClass;
        const freed = plan.soldHolding.weightInClass * (sellPercent / 100);
        const trimmed = g.holdings.map((h) =>
          h === plan.soldHolding
            ? { ...h, weightInClass: h.weightInClass * keepFraction }
            : h,
        );

        // ── Non-equity sleeve (fixed income / alternatives) ──────────────
        // rebalanceStockWeights only touches equity, so the freed weight
        // must be placed HERE or the sleeve stops summing to 100% and the
        // class-sum guard aborts the trade (which is exactly what made JBND
        // untradeable). Same-class buy takes the freed weight verbatim;
        // otherwise the sleeve's remaining holdings absorb it
        // proportionally; a sole-holding sleeve cannot express the trim at
        // all, so the target is left unchanged and the user is told.
        if (soldAC !== "equity") {
          const existingBuy = buyTicker
            ? g.holdings.find((h) => tickerEq(h.symbol, buyTicker))
            : undefined;
          if (buyTicker && !excludedSet.has(g.id) && !existingBuy) {
            const withBuy: PimHolding[] = [
              ...trimmed,
              {
                name: buyName.toUpperCase(),
                symbol: buyTicker,
                currency: partialBuyCurrency,
                assetClass: buyAC,
                weightInClass: freed,
              },
            ];
            return { ...g, holdings: withBuy };
          }
          if (existingBuy && !excludedSet.has(g.id) && existingBuy.assetClass === soldAC) {
            // Already holds the bought name in the same sleeve — the freed
            // weight tops it up.
            return {
              ...g,
              holdings: trimmed.map((h) =>
                tickerEq(h.symbol, buyTicker) ? { ...h, weightInClass: h.weightInClass + freed } : h,
              ),
            };
          }
          const redistributed = redistributeWithinClass(trimmed, soldAC, plan.soldHolding.symbol, freed);
          if (redistributed === null) {
            soleSleeveGroups.push(g.name);
            return g; // model target unchanged; position still trims below
          }
          return { ...g, holdings: redistributed };
        }

        // ── Equity, fund into fund: the freed weight goes to the bought fund.
        // (The residual rule below would hand it to Core and leave the fund
        // at a zero target.)
        const buyIsFund = !!buyStockForRebalance?.instrumentType && buyStockForRebalance.instrumentType !== "stock";
        if (buyTicker && buyIsFund && holdingBucket(plan.soldHolding, stocks) !== "alpha") {
          return {
            ...g,
            holdings: moveWeightToBuy(g.holdings, plan.soldHolding, {
              name: buyName.toUpperCase(), symbol: buyTicker, currency: partialBuyCurrency, assetClass: soldAC,
              ...(trade.intoCore ? { bucket: "core" as const } : trade.buyBucket ? { bucket: plan.soldHolding.bucket ?? trade.buyBucket } : {}),
            }, sellPercent / 100),
          };
        }

        // ── Equity sleeve — residual rule ────────────────────────────────
        // No buy side, buy ineligible here, or the name is already held:
        // take the trim alone and let the residual rule place the freed
        // weight. (Already-held is why this walks trimPlan and not swapPlan.)
        const alreadyHolds = buyTicker && g.holdings.some((h) => tickerEq(h.symbol, buyTicker));
        if (!buyTicker || excludedSet.has(g.id) || alreadyHolds) {
          return { ...g, holdings: rebalanceStockWeights(trimmed, buyStockForRebalance, g.id) };
        }

        const withBuy: PimHolding[] = [
          ...trimmed,
          {
            name: buyName.toUpperCase(),
            symbol: buyTicker,
            currency: partialBuyCurrency,
            assetClass: plan.soldHolding.assetClass,
            weightInClass: 0,
          },
        ];
        return { ...g, holdings: rebalanceStockWeights(withBuy, buyStockForRebalance, g.id) };
      });

      const guardError = assertClassSumsSafe(originalPim.groups, updatedGroups, affectedGroupIds);
      if (guardError) return { ok: false, error: guardError };

      const nextPim = { ...originalPim, groups: updatedGroups, ...targetsAfter(), lastUpdated: nowIso };
      updatePimModels(nextPim, buyStockForRebalance ? [buyStockForRebalance] : undefined);
      pimModelsRef.current = nextPim;

      // An individual stock's target is equal-weighted by construction, so a
      // trim to one cannot be expressed in the model — the residual rule puts
      // it straight back. Say so rather than let the user believe the target
      // moved.
      const soldStillFull = updatedGroups.some((g) => {
        const plan = trimPlan.find((p) => p.groupId === g.id);
        if (!plan) return false;
        const after = g.holdings.find((h) => tickerEq(h.symbol, trade.sellSymbol));
        return !!after && after.weightInClass >= plan.soldHolding.weightInClass - 1e-9;
      });
      if (soldStillFull) {
        partialTrimNotApplied = true;
      }
    }

    // ── Atomic firm-wide swap in pm:pim-models.
    // Full sells only — partial sells are handled by the block above.
    if (swapPlan.length > 0 && !isPartialSell && buyTicker) {
      const buyCurrency = buyCcy;
      const updatedGroups = originalPim.groups.map((g) => {
        const plan = swapPlan.find((p) => p.groupId === g.id);
        if (!plan) {
          if (!buyOnlyAddSet.has(g.id)) return g;
          // Eligible model that doesn't hold the sold name — add the buy.
          // Equity buys are funded by the residual rule (Core ETFs shrink);
          // non-equity buys have no Core sleeve, so they land at 0 target.
          const added: PimHolding[] = [
            ...g.holdings,
            {
              name: buyName.toUpperCase(),
              symbol: buyTicker,
              currency: buyCurrency,
              assetClass: buyAC,
              weightInClass: 0,
            },
          ];
          return buyAC === "equity"
            ? { ...g, holdings: rebalanceStockWeights(added, buyStockForRebalance, g.id) }
            : { ...g, holdings: added };
        }
        // NOTE: excluded groups never make it into swapPlan — an unticked
        // model is left completely untouched (no sell, no buy), so the old
        // "remove the sold holding and hand its weight to Core" branch for
        // excluded groups is gone by design.
        return {
          ...g,
          holdings: moveWeightToBuy(g.holdings, plan.soldHolding, {
            name: buyName.toUpperCase(),
            symbol: buyTicker,
            currency: buyCurrency,
            assetClass: plan.soldHolding.assetClass,
            ...(trade.intoCore ? { bucket: "core" as const } : trade.buyBucket ? { bucket: plan.soldHolding.bucket ?? trade.buyBucket } : {}),
          }),
        };
      });

      // Shared with the partial-sell block above — see assertClassSumsSafe.
      const guardError = assertClassSumsSafe(originalPim.groups, updatedGroups, affectedGroupIds);
      if (guardError) return { ok: false, error: guardError };

      const nextPim = { ...originalPim, groups: updatedGroups, ...targetsAfter(), lastUpdated: nowIso };
      updatePimModels(nextPim, buyStockForRebalance ? [buyStockForRebalance] : undefined);
      // Sync the ref so the next trade in the queue sees this update.
      pimModelsRef.current = nextPim;
    }

    // ── Full sell-only: remove the model target in the ticked models. ─────
    // Equity: Core ETFs absorb the freed weight (the residual rule). Fixed
    // income / alternatives: the sleeve's other holdings absorb it in
    // proportion; a sole-holding sleeve cannot express the removal, so the
    // trade stops with the options spelled out.
    if (sellOnly && !isPartialSell && trimPlan.length > 0) {
      const soleSleeve: string[] = [];
      const updatedGroups = originalPim.groups.map((g) => {
        const plan = trimPlan.find((p) => p.groupId === g.id);
        if (!plan) return g;
        const remaining = g.holdings.filter((h) => h !== plan.soldHolding);
        const ac = plan.soldHolding.assetClass;
        if (ac === "equity") return { ...g, holdings: rebalanceStockWeights(remaining, undefined, g.id) };
        const redistributed = redistributeWithinClass(
          remaining, ac, plan.soldHolding.symbol, plan.soldHolding.weightInClass,
        );
        if (redistributed === null) {
          soleSleeve.push(g.name);
          return g;
        }
        return { ...g, holdings: redistributed };
      });
      if (soleSleeve.length > 0) {
        return {
          ok: false,
          error: `${displayTicker(trade.sellSymbol)} is the ONLY ${soldClass === "fixedIncome" ? "fixed-income" : "alternatives"} holding in ${soleSleeve.join(", ")} — the profile still allocates to that sleeve, so a full sell can't be expressed in the model. Switch into a replacement fund instead, use a partial sell, or change the profile's asset mix first. No changes persisted.`,
        };
      }
      const guardError = assertClassSumsSafe(originalPim.groups, updatedGroups, affectedGroupIds);
      if (guardError) return { ok: false, error: guardError };
      const nextPim = { ...originalPim, groups: updatedGroups, lastUpdated: nowIso };
      updatePimModels(nextPim);
      pimModelsRef.current = nextPim;
    }
    demoteSold();

    // ── Transaction log + price snapshot — propagated to EVERY affected
    // group's state so each group's Appendix shows the swap. Drift
    // inheritance is computed per-group using that group's own prior
    // rebalance price for the sold ticker. If the sold ticker wasn't in
    // any group (weird but possible), we fall back to writing just the
    // selectedGroup entry so the transaction row still lands somewhere.
    // Read from the ref so back-to-back trades see the post-previous-
    // trade transaction log + price snapshots.
    const currentPortfolioState = pimPortfolioStateRef.current;
    const existingStates = currentPortfolioState.groupStates;
    const statesToUpdateMap = new Map<string, PimModelGroupState>();

    // Seed: keep unaffected states as-is.
    for (const gs of existingStates) {
      if (!affectedGroupIds.has(gs.groupId)) {
        statesToUpdateMap.set(gs.groupId, gs);
      }
    }

    // For each affected group, build/patch its state. Three branches:
    //   - Full sell + buy:  swapPlan drives it (one entry per affected group)
    //   - Partial sell:     trimPlan drives it — every group whose model
    //                       target was trimmed gets a tape entry, matching
    //                       the full-switch behaviour
    //   - Neither in a model: fall back to the groups that actually hold the
    //                       sold position so the reduce still lands somewhere
    //   - Pure buy:         fallback to selectedGroupId (single txn row)
    const groupsToWrite: { groupId: string; soldWeightInClass: number }[] =
      modelPlan.length > 0
        ? modelPlan.map((p) => ({ groupId: p.groupId, soldWeightInClass: p.soldHolding.weightInClass }))
        : isPartialSell
          ? Array.from(
              new Set(
                // Read from the ref (not the `positions` closure) so back-to-
                // back partial sells pick groups from the post-previous-trade
                // state — consistent with the position math below.
                positionsRef.current
                  .filter((pp) => pp.positions.some((p) => tickerEq(p.symbol, trade.sellSymbol) && p.units > 0))
                  .map((pp) => pp.groupId)
                  .filter((gid) => !excludedSet.has(gid)),
              )
            ).map((gid) => ({ groupId: gid, soldWeightInClass: 0 }))
          : [{ groupId: selectedGroupId, soldWeightInClass: 0 }]; // fallback for pure buy / ticker-not-in-any-model

    for (const { groupId, soldWeightInClass } of groupsToWrite) {
      const existing: PimModelGroupState = existingStates.find((gs) => gs.groupId === groupId)
        ?? { groupId, lastRebalance: null, trackingStart: null, transactions: [] };
      const prices = { ...(existing.lastRebalance?.prices || {}) };

      // Update lastRebalance.prices map ONLY for full-sell + buy paths.
      // Partial sells leave model weights alone and shouldn't pollute the
      // drift-inheritance basis with a sub-position price.
      // Sell-only trades update the sold ticker's price but don't add a
      // bought-ticker entry.
      if (!isPartialSell) {
        const oldSellRebalancePrice = trade.sellSymbol ? prices[trade.sellSymbol] : undefined;
        if (trade.sellSymbol) prices[trade.sellSymbol] = sellPrice;
        if (buyTicker) {
          const heldBefore = originalPim.groups.find((g) => g.id === groupId)?.holdings.find((h) => tickerEq(h.symbol, buyTicker));
          // Drift inheritance per-group, blended when the name was already held.
          prices[buyTicker] = trade.sellSymbol
            ? carriedRebalancePrice({
                buyPrice, sellPrice,
                soldRebalancePrice: oldSellRebalancePrice, soldWeight: soldWeightInClass,
                buyRebalancePrice: prices[buyTicker], buyWeight: heldBefore?.weightInClass ?? 0,
              })
            : buyPrice;
        }
      }

      const txns: PimTransaction[] = [];
      const txnType: "switch" | "buy" | "sell" =
        isPartialSell ? (buyTicker ? "switch" : "sell")
          : trade.sellSymbol && buyTicker ? "switch"
          : trade.sellSymbol ? "sell"
          : "buy";
      if (trade.sellSymbol && sellPrice) {
        // Partial-sell txns include the percent in the targetWeight as a
        // convenience signal — readers (Appendix, Audit) can detect
        // partial vs full by checking the % alongside the type.
        txns.push({
          id: generateId(), date: txnIso, groupId,
          type: txnType, symbol: trade.sellSymbol, direction: "sell",
          price: sellPrice,
          targetWeight: isPartialSell ? soldWeightInClass * (sellPercent / 100) : soldWeightInClass,
          pairedWith: buyTicker || undefined,
        });
      }
      if (buyTicker && buyPrice) {
        txns.push({
          id: generateId(), date: txnIso, groupId,
          type: txnType, symbol: buyTicker, direction: "buy",
          price: buyPrice,
          targetWeight: isPartialSell ? soldWeightInClass * (sellPercent / 100) : soldWeightInClass,
          pairedWith: trade.sellSymbol || undefined,
          ...(trade.buyPriceEstimated ? { provisional: { price: buyPrice, day: etDay(txnIso) } } : {}),
        });
      }

      statesToUpdateMap.set(groupId, {
        ...existing,
        lastRebalance: existing.lastRebalance
          ? { ...existing.lastRebalance, prices }
          : { date: txnIso, prices },
        transactions: [...existing.transactions, ...txns],
      });
    }

    const updatedState: PimPortfolioState = {
      ...currentPortfolioState,
      groupStates: Array.from(statesToUpdateMap.values()),
      lastUpdated: nowIso,
    };
    updatePimPortfolioState(updatedState);
    // Sync the ref so the next trade sees this transaction log update.
    pimPortfolioStateRef.current = updatedState;

    // ── pm:pim-positions — rewrite each affected (group, profile)
    // combo's positions to reflect the sell + buy. Three branches
    // depending on the trade shape:
    //
    //   Full sell + buy (isPartialSell=false, buyTicker set):
    //     - Remove sold entirely; add bought sized from proceeds.
    //
    //   Partial sell + buy (isPartialSell=true, buyTicker set):
    //     - Reduce sold units by sellPercent; keep its per-unit costBasis.
    //     - Add bought sized from the partial proceeds (or merge).
    //
    //   Sell-only (sellOnly):
    //     - Reduce or remove the position; proceeds credited to cashBalance.
    //
    //   Buy-only (buyOnly):
    //     - Size the new position from its MODEL TARGET for each profile and
    //       debit cashBalance. There is no sold leg to fund it, and the model
    //       already knows what the name should weigh, so the target is the
    //       funding source. Adding the name equal-weights it against the other
    //       individual stocks, which is what lowers theirs.
    //
    //     Both used to be skipped entirely — the trade hit the transaction tape
    //     but pm:pim-positions was never touched, so the PM had to enter units
    //     by hand and the book silently disagreed with the model until they did.
    //
    // Math:
    //   soldUnitsToTrade = soldPos.units × (sellPercent / 100)
    //   proceeds_cad     = soldUnitsToTrade × sellPrice × sellFx
    //   boughtUnits      = proceeds_cad / (buyPrice × buyFx)
    //   buyCostBasisCad  = buyPrice × buyFx  (per-unit CAD cost)
    //   When sellPercent === 100 and currencies match this reduces to the
    //   prior soldUnits × (sellPrice / buyPrice).
    if (trade.sellSymbol && buyTicker && sellPrice > 0 && buyPrice > 0) {
      const sellFx = isUsd(trade.sellSymbol) ? tradeFx : 1;
      const buyFx = buyCcy === "USD" ? tradeFx : 1;
      const buyCostBasisCad = buyPrice * buyFx;
      const sellFraction = sellPercent / 100;

      // For partial sells the swapPlan is empty (we skip pim-models), so
      // affectedGroupIds is also empty. Fall back to every group whose
      // positions actually hold the sold ticker so the partial trade
      // applies wherever the position exists.
      // Read positions from the ref so back-to-back trades see the
      // post-previous-trade unit counts. Reading from `positions`
      // directly would close over the pre-loop snapshot for every
      // iteration, and trade 2's write would overwrite trade 1's.
      const currentPositions = positionsRef.current;
      const positionGroupsToTouch = isPartialSell
        ? new Set(
            currentPositions
              .filter((pp) => pp.positions.some((p) => tickerEq(p.symbol, trade.sellSymbol) && p.units > 0))
              .map((pp) => pp.groupId)
              // Unticked models are untouched on BOTH legs — the book must
              // not sell there either, or the position drifts away from a
              // model target that never moved.
              .filter((gid) => !excludedSet.has(gid))
          )
        : affectedGroupIds;

      // Bought units are derived from the SOLD position's units, so a group
      // whose positions don't hold the sold ticker silently produces no
      // position for the bought one. The model gets the holding, the book
      // gets no shares, and the name contributes nothing to performance —
      // with no error anywhere. Collect those groups and report them.
      const updatedPositions = currentPositions.map((pp) => {
        if (!positionGroupsToTouch.has(pp.groupId)) return pp;
        if (trade.intoCore && pp.profile === "core") {
          const plan = modelPlan.find((x) => x.groupId === pp.groupId);
          const before = originalPim.groups.find((g) => g.id === pp.groupId)?.holdings
            .filter((h) => h.assetClass === "equity" && holdingBucket(h, stocks) === "core").reduce((a, h) => a + h.weightInClass, 0) ?? 0;
          if (!plan || !(before > 0)) return pp;
          return { ...pp, positions: coreBookIntake(pp.positions, buyTicker, (plan.soldHolding.weightInClass * sellFraction) / before, bookPriceCad), lastUpdated: nowIso };
        }
        const soldPos = pp.positions.find((p) => tickerEq(p.symbol, trade.sellSymbol));
        if (!soldPos || soldPos.units <= 0) {
          // The "alpha" and "core" sleeves are single-designation by
          // construction: core holds only Core ETFs, alpha only the active
          // picks. A name of the other designation was never going to be in
          // there, so its absence is expected and not worth warning about —
          // only a sleeve that COULD have held the sold name is a real miss.
          // Core / Thematic sleeve books are re-sized after the trade (see
          // "Sleeve books" below), so a missing sold leg there is no miss.
          // An equity-only book (All-Equity, Alpha, Stocks) never holds a fixed
          // income or alternative name, so its absence there is no miss either.
          const mix = pimModelsRef.current.groups.find((g) => g.id === pp.groupId)?.profiles[pp.profile as keyof PimModelGroup["profiles"]];
          const holdsClass = !soldClass || soldClass === "equity"
            || (soldClass === "fixedIncome" ? mix?.fixedIncome ?? 0 : mix?.alternatives ?? 0) > 0;
          const expectedHere =
            holdsClass &&
            pp.profile !== "core" && pp.profile !== "thematic" &&
            (pp.profile !== "alpha" || !notAlpha(trade.sellSymbol)) &&
            (pp.profile !== "stocks" || isStockSym(trade.sellSymbol));
          if (expectedHere) {
            const gName = pimModelsRef.current.groups.find((g) => g.id === pp.groupId)?.name ?? pp.groupId;
            unitlessBuyGroups.push(`${gName}/${pp.profile}`);
          }
          return pp;
        }

        const soldUnitsToTrade = soldPos.units * sellFraction;
        const remainingSoldUnits = soldPos.units - soldUnitsToTrade;
        const proceedsCad = soldUnitsToTrade * sellPrice * sellFx;
        const boughtUnits = buyCostBasisCad > 0 ? proceedsCad / buyCostBasisCad : 0;

        // Build the residual position list: optionally keep a reduced
        // sold position (partial sell), then add/merge the bought.
        const withoutSold = pp.positions.filter((p) => !tickerEq(p.symbol, trade.sellSymbol));
        const carryResidualSold = isPartialSell && remainingSoldUnits > 0
          ? [{ symbol: soldPos.symbol, units: remainingSoldUnits, costBasis: soldPos.costBasis }]
          : [];
        const baseList = [...withoutSold, ...carryResidualSold];
        if (trade.intoCore && (pp.profile === "alpha" || pp.profile === "thematic")) {
          const rest = baseList.filter((p) => p.units > 0);
          return rest.length > 0
            ? { ...pp, positions: spreadProceeds(baseList, proceedsCad, bookPriceCad), lastUpdated: nowIso }
            : { ...pp, positions: baseList, cashBalance: (pp.cashBalance || 0) + proceedsCad, lastUpdated: nowIso };
        }
        const existingBought = baseList.find((p) => tickerEq(p.symbol, buyTicker));
        let nextPositions;
        if (existingBought) {
          const mergedUnits = existingBought.units + boughtUnits;
          const mergedCostBasis =
            mergedUnits > 0
              ? (existingBought.units * existingBought.costBasis + boughtUnits * buyCostBasisCad) / mergedUnits
              : buyCostBasisCad;
          nextPositions = baseList.map((p) =>
            tickerEq(p.symbol, buyTicker)
              ? { ...p, units: mergedUnits, costBasis: mergedCostBasis }
              : p
          );
        } else {
          nextPositions = [
            ...baseList,
            { symbol: buyTicker, units: boughtUnits, costBasis: buyCostBasisCad },
          ];
        }
        return { ...pp, positions: nextPositions, lastUpdated: nowIso };
      });

      setPositions(updatedPositions);
      // Sync the ref so the next trade in the queue sees this update.
      positionsRef.current = updatedPositions;
      try {
        await fetch("/api/kv/pim-positions", {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...(backdateRef.current ? { "x-trade-date": backdateRef.current.asOf } : {}) },
          body: JSON.stringify({ portfolios: updatedPositions }),
        });
      } catch { /* non-fatal; local state is correct */ }
    }

    // ── Sell-only: reduce or close the position, proceeds to cash ────────
    if (sellOnly && sellPrice > 0) {
      const sellFx = isUsd(trade.sellSymbol) ? tradeFx : 1;
      const fraction = sellPercent / 100;
      const updated = positionsRef.current.map((pp) => {
        if (excludedSet.has(pp.groupId)) return pp;
        const soldPos = pp.positions.find((p) => tickerEq(p.symbol, trade.sellSymbol));
        if (!soldPos || soldPos.units <= 0) return pp;
        const unitsSold = soldPos.units * fraction;
        const remaining = soldPos.units - unitsSold;
        const proceedsCad = unitsSold * sellPrice * sellFx;
        // Below a thousandth of a unit is rounding dust, not a position.
        const nextPositions = remaining > 0.001
          ? pp.positions.map((p) =>
              tickerEq(p.symbol, trade.sellSymbol) ? { ...p, units: remaining } : p)
          : pp.positions.filter((p) => !tickerEq(p.symbol, trade.sellSymbol));
        return {
          ...pp,
          positions: nextPositions,
          cashBalance: (pp.cashBalance || 0) + proceedsCad,
          lastUpdated: nowIso,
        };
      });
      setPositions(updated);
      positionsRef.current = updated;
      try {
        await fetch("/api/kv/pim-positions", {
          method: "PUT", headers: { "Content-Type": "application/json", ...(backdateRef.current ? { "x-trade-date": backdateRef.current.asOf } : {}) },
          body: JSON.stringify({ portfolios: updated }),
        });
      } catch { /* non-fatal; local state is correct */ }
    }

    // ── Buy-only: size from the model target, debit cash ─────────────────
    // No sold leg funds this, but the model already knows what the name
    // should weigh, so the target IS the size. Mirrors the arithmetic in
    // executeRebalanceForProfile (including its alpha-profile renormalization)
    // rather than inventing a second sizing rule.
    if (buyOnly && buyPrice > 0) {
      const buyFx = buyCcy === "USD" ? tradeFx : 1;
      const buyCostBasisCad = buyPrice * buyFx;
      const modelsNow = pimModelsRef.current;

      // A missing live price would silently understate a portfolio's total and
      // therefore undersize the buy. Refuse rather than size off a bad total.
      const unpriced = new Set<string>();
      for (const pp of positionsRef.current) {
        for (const p of pp.positions) {
          if (p.units > 0 && !(livePrices[p.symbol] || boughtPxRef.current.get(p.symbol))) unpriced.add(p.symbol);
        }
      }
      if (unpriced.size > 0) {
        return {
          ok: false,
          error: `${buyTicker}: cannot size a buy-only trade — no live price for ${[...unpriced].join(", ")}. Refresh prices and retry. Nothing was written to positions.`,
        };
      }

      const noTarget: string[] = [];
      const updated = positionsRef.current.map((pp) => {
        if (excludedSet.has(pp.groupId)) return pp;
        const g = modelsNow.groups.find((x) => x.id === pp.groupId);
        if (!g) return pp;
        const holding = g.holdings.find((h) => tickerEq(h.symbol, buyTicker));
        if (!holding) return pp;

        // Target share of THIS profile's portfolio.
        let targetPct = 0;
        if (pp.profile === "alpha" || pp.profile === "core" || pp.profile === "thematic" || pp.profile === "stocks") {
          // Equity-only sleeve books, renormalized to 100%: Alpha = everything
          // outside Core (stocks + Thematic funds); Core = the Core ETFs;
          // Thematic = the Thematic funds. (Core / Thematic were skipped
          // before Nov 2026.) Buckets read from the CURRENT models.
          const bt = bucketTests(stocks, modelsNow);
          const inBook = (sym: string) =>
            pp.profile === "core" ? bt.isCore(sym) : pp.profile === "thematic" ? bt.isThematic(sym)
            : pp.profile === "stocks" ? !bt.isCore(sym) && !bt.isThematic(sym)
            : !bt.isCore(sym);
          const alphaHoldings = g.holdings.filter(
            (h) => h.assetClass === "equity" && inBook(h.symbol),
          );
          const alphaTotal = alphaHoldings.reduce((sum, h) => sum + h.weightInClass, 0);
          const inAlpha = alphaHoldings.some((h) => tickerEq(h.symbol, buyTicker));
          targetPct = inAlpha && alphaTotal > 0 ? holding.weightInClass / alphaTotal : 0;
        } else {
          const pW = g.profiles[pp.profile as keyof typeof g.profiles];
          if (!pW) return pp;
          const alloc = holding.assetClass === "fixedIncome" ? pW.fixedIncome
            : holding.assetClass === "equity" ? pW.equity
            : pW.alternatives;
          targetPct = holding.weightInClass * alloc;
        }
        if (targetPct <= 0) {
          noTarget.push(`${g.name}/${pp.profile}`);
          return pp;
        }

        let totalCad = pp.cashBalance || 0;
        for (const p of pp.positions) {
          const fx = isUsd(p.symbol) ? tradeFx : 1;
          totalCad += p.units * (livePrices[p.symbol] || boughtPxRef.current.get(p.symbol) || 0) * fx;
        }
        const targetValueCad = totalCad * targetPct;
        const units = buyCostBasisCad > 0 ? targetValueCad / buyCostBasisCad : 0;
        if (units <= 0) return pp;

        const existing = pp.positions.find((p) => tickerEq(p.symbol, buyTicker));
        const nextPositions = existing
          ? pp.positions.map((p) => {
              if (!tickerEq(p.symbol, buyTicker)) return p;
              const mergedUnits = p.units + units;
              return {
                ...p,
                units: mergedUnits,
                costBasis: mergedUnits > 0
                  ? (p.units * p.costBasis + units * buyCostBasisCad) / mergedUnits
                  : buyCostBasisCad,
              };
            })
          : [...pp.positions, { symbol: buyTicker, units, costBasis: buyCostBasisCad }];

        return {
          ...pp,
          positions: nextPositions,
          cashBalance: (pp.cashBalance || 0) - targetValueCad,
          lastUpdated: nowIso,
        };
      });

      setPositions(updated);
      positionsRef.current = updated;
      try {
        await fetch("/api/kv/pim-positions", {
          method: "PUT", headers: { "Content-Type": "application/json", ...(backdateRef.current ? { "x-trade-date": backdateRef.current.asOf } : {}) },
          body: JSON.stringify({ portfolios: updated }),
        });
      } catch { /* non-fatal; local state is correct */ }
      if (noTarget.length > 0) {
        buyOnlyNoTargetGroups.push(...noTarget);
      }
    }

    // ── Sleeve books (Nov 2026): Core and Thematic hold only their bucket.
    // A trade can leave one holding a name that is no longer in its sleeve
    // (a switch out of a fund into a stock), missing a sleeve name (a switch
    // from a stock into a Thematic fund, or a buy-only of a new Core ETF), or
    // with uninvested cash (a sell-only). When that happens the book is
    // re-sized to its sleeve's model targets at THIS trade's prices (the
    // trade price for the traded names, the live price for the rest), keeping
    // its total value — the same thing the trade did in the sleeve, applied
    // to the book that tracks the sleeve on its own. Books whose membership
    // didn't change are left exactly as they are (their drift is kept).
    {
      const modelsNow = pimModelsRef.current;
      const bt = bucketTests(stocks, modelsNow);
      const pxOf = (sym: string): number => {
        if (trade.sellSymbol && tickerEq(sym, trade.sellSymbol) && sellPrice > 0) return sellPrice;
        if (buyTicker && tickerEq(sym, buyTicker) && buyPrice > 0) return buyPrice;
        return livePrices[sym] || boughtPxRef.current.get(sym) || 0;
      };
      let changed = false;
      const resized = positionsRef.current.map((pp) => {
        if (pp.profile !== "core" && pp.profile !== "thematic" && pp.profile !== "stocks") return pp;
        if (excludedSet.has(pp.groupId)) return pp;
        const g = modelsNow.groups.find((x) => x.id === pp.groupId);
        if (!g) return pp;
        const inSleeve = (sym: string) =>
          pp.profile === "core" ? bt.isCore(sym)
          : pp.profile === "thematic" ? bt.isThematic(sym)
          : !bt.isCore(sym) && !bt.isThematic(sym);
        const members = g.holdings.filter((h) => h.assetClass === "equity" && h.weightInClass > 0 && inSleeve(h.symbol));
        const memberTotal = members.reduce((t, h) => t + h.weightInClass, 0);
        if (!members.length || memberTotal <= 0) return pp;
        const held = pp.positions.filter((p) => p.units > 0);
        if (!held.length) return pp; // an unbuilt book stays unbuilt (Build from…)
        const strays = held.filter((p) => !members.some((h) => tickerEq(h.symbol, p.symbol)));
        const missing = members.filter((h) => !held.some((p) => tickerEq(p.symbol, h.symbol)));
        let total = pp.cashBalance || 0;
        for (const p of held) total += p.units * pxOf(p.symbol) * (isUsd(p.symbol) ? tradeFx : 1);
        const idleCash = (pp.cashBalance || 0) > total * 0.01;
        if (!strays.length && !missing.length && !idleCash) return pp;
        // Every member needs a price to be sized; otherwise leave the book and say so.
        const unpriced = members.filter((h) => !(pxOf(h.symbol) > 0)).map((h) => h.symbol);
        if (unpriced.length || total <= 0) {
          unsizedSleeveBooks.push(`${g.name}/${pp.profile} (no price for ${unpriced.map(displayTicker).join(", ") || "its holdings"})`);
          return pp;
        }
        changed = true;
        if (pp.profile === "stocks") {
          // Stocks book keeps its DRIFT (Nov 2026): strays are sold, a new
          // stock comes in at its model share of the stocks, and the names
          // already held scale together to fund it (or to absorb idle cash) —
          // their weights relative to each other are unchanged.
          const cad = (sym: string) => pxOf(sym) * (isUsd(sym) ? tradeFx : 1);
          const keep = held.filter((p) => members.some((h) => tickerEq(h.symbol, p.symbol)));
          const keepValue = keep.reduce((t, p) => t + p.units * cad(p.symbol), 0);
          const missingShare = missing.reduce((t, h) => t + h.weightInClass / memberTotal, 0);
          const scale = keepValue > 0 ? (total * (1 - missingShare)) / keepValue : 0;
          const kept = keep.map((p) => {
            const units = p.units * scale;
            const priceCad = cad(p.symbol);
            const costBasis = units > p.units ? (p.units * p.costBasis + (units - p.units) * priceCad) / units : p.costBasis;
            return { symbol: p.symbol, units: parseFloat(units.toFixed(4)), costBasis: parseFloat(costBasis.toFixed(4)) };
          });
          const added = (keepValue > 0 ? missing : members).map((h) => {
            const priceCad = cad(h.symbol);
            const units = (total * (h.weightInClass / memberTotal)) / priceCad;
            return { symbol: h.symbol, units: parseFloat(units.toFixed(4)), costBasis: parseFloat(priceCad.toFixed(4)) };
          });
          return { ...pp, positions: [...kept, ...added], cashBalance: 0, lastUpdated: nowIso };
        }
        const next = members.map((h) => {
          const priceCad = pxOf(h.symbol) * (isUsd(h.symbol) ? tradeFx : 1);
          const units = (total * (h.weightInClass / memberTotal)) / priceCad;
          const prev = held.find((p) => tickerEq(p.symbol, h.symbol));
          // Cost basis: weighted with the existing lot where one exists.
          const costBasis = prev && prev.units > 0 && units > prev.units
            ? (prev.units * prev.costBasis + (units - prev.units) * priceCad) / units
            : prev?.costBasis || priceCad;
          return { symbol: prev?.symbol ?? h.symbol, units: parseFloat(units.toFixed(4)), costBasis: parseFloat(costBasis.toFixed(4)) };
        });
        return { ...pp, positions: next, cashBalance: 0, lastUpdated: nowIso };
      });
      if (changed) {
        setPositions(resized);
        positionsRef.current = resized;
        try {
          await fetch("/api/kv/pim-positions", {
            method: "PUT", headers: { "Content-Type": "application/json", ...(backdateRef.current ? { "x-trade-date": backdateRef.current.asOf } : {}) },
            body: JSON.stringify({ portfolios: resized }),
          });
        } catch { /* non-fatal; local state is correct */ }
      }
    }

    // Surface skipped-group warnings via the return value rather than
    // alert() — the multi-trade caller aggregates them into the
    // tradeExecProgress label so one alert popup per queue execution
    // is shown at the end (not per trade).
    let warning = skippedDueToBoughtPresent.length > 0
      ? `${buyTicker} is already held in another sleeve in these models — the trade was NOT applied there: ${skippedDueToBoughtPresent.join(", ")}.`
      : undefined;
    if (unitlessBuyGroups.length > 0) {
      const note = `${buyTicker} was added to the model but NO SHARES were recorded in ${unitlessBuyGroups.join(", ")} — ${trade.sellSymbol} had no position there to fund the buy. Enter the units via Edit Positions, or the holding will not contribute to performance.`;
      warning = warning ? `${warning} ${note}` : note;
    }
    if (unsizedSleeveBooks.length > 0) {
      const note = `Not re-sized to its targets after the trade: ${unsizedSleeveBooks.join(", ")}. Refresh prices, then run Rebalance on that book.`;
      warning = warning ? `${warning} ${note}` : note;
    }
    if (buyOnlyNoTargetGroups.length > 0) {
      const note = `${buyTicker} has no model target in ${buyOnlyNoTargetGroups.join(", ")}, so NO units were sized there. Check the name is eligible for those models.`;
      warning = warning ? `${warning} ${note}` : note;
    }
    if (partialTrimNotApplied) {
      const note = `${trade.sellSymbol} is an individual stock, and individual stocks are equal-weighted by design — the model target could NOT be trimmed. The position was reduced; the model still targets the full weight.`;
      warning = warning ? `${warning} ${note}` : note;
    }
    if (soldKeptInGroups.length > 0) {
      const note = `${trade.sellSymbol} was NOT sold in ${soldKeptInGroups.join(", ")} (unticked models are left untouched), so it stays in the Portfolio bucket and keeps its targets there.`;
      warning = warning ? `${warning} ${note}` : note;
    }
    if (soleSleeveGroups.length > 0) {
      const note = `${trade.sellSymbol} is the only holding in its sleeve for ${soleSleeveGroups.join(", ")} — the freed weight had nowhere inside the sleeve to go, so the model target was NOT trimmed there. The position was reduced; switch into a replacement fund or adjust the profile mix to move the target.`;
      warning = warning ? `${warning} ${note}` : note;
    }

    // ── Post-write reconciliation. The failure mode this feature keeps
    // producing is not a wrong number, it is model and book disagreeing in
    // silence. Check the state that was actually persisted and surface any
    // divergence rather than leaving it to be discovered later.
    const recon = reconcileModelsVsPositions(pimModelsRef.current, positionsRef.current, tickerEq)
      .filter((msg) =>
        msg.startsWith(`${buyTicker}:`) || (!!trade.sellSymbol && msg.startsWith(`${trade.sellSymbol}:`)),
      );
    if (recon.length > 0) {
      const note = `MODEL/BOOK MISMATCH after this trade — ${recon.join(" ")}`;
      warning = warning ? `${warning} ${note}` : note;
    }

    return { ok: true, warning };
  }, [pimPortfolioState, selectedGroupId, updatePimPortfolioState, scoredStocks, addStock, pimModels, updatePimModels, moveBucket, stocks, positions, usdCadRate, rebalanceStockWeights, updateStockFields, coreSymbols, notAlpha, isStockSym, livePrices]);

  // ── Rebalance with switches ──────────────────────────────────────────
  /** Everything known about a buy ticker: its stock record when there is one
   *  (any bucket), else what the look-up found. undefined = not looked up yet. */
  const buyDetails = useCallback((raw: string) => {
    const t = normalizeBuyTicker(raw);
    if (!t) return undefined;
    const rec = stocks.find((st) => symbolEq(st.ticker, t));
    if (rec) {
      const instrumentType: InstrumentType = rec.instrumentType || "stock";
      const cur = (rec.currency || "").toUpperCase();
      return {
        found: true, ticker: rec.ticker, name: rec.name || rec.ticker, instrumentType,
        kind: (instrumentType === "stock" ? "stock" : "fund") as SwitchKind,
        currency: cur === "USD" || cur === "CAD" ? (cur as "USD" | "CAD") : undefined,
        onFile: true,
      };
    }
    const hit = buyLookup[t];
    if (!hit) return undefined;
    return {
      found: hit.found, ticker: t, name: hit.name, instrumentType: hit.instrumentType,
      kind: (hit.instrumentType === "stock" ? "stock" : "fund") as SwitchKind,
      currency: hit.currency, onFile: false,
    };
  }, [stocks, buyLookup]);

  /** Stock, or fund / ETF, for a name being sold. */
  const sellKindOf = useCallback((symbol: string): SwitchKind | undefined => {
    if (!symbol) return undefined;
    const cand = sellCandidates.find((c) => symbolEq(c.symbol, symbol));
    if (cand && cand.assetClass !== "equity") return "fund";
    const rec = stocks.find((st) => symbolEq(st.ticker, symbol));
    if (rec?.instrumentType && rec.instrumentType !== "stock") return "fund";
    if (isFundservCode(symbol.replace(/-T$/i, ""))) return "fund";
    return isStockSym(symbol) ? "stock" : "fund";
  }, [sellCandidates, stocks, isStockSym]);

  /** What the pre-flight needs to know: what can be sold, what is known about
   *  each buy ticker (ANY ticker, not only the Watchlist) and what each model
   *  holds today. */
  const switchCheckCtx = useMemo(() => ({
    sellable: sellCandidates.map((c) => c.symbol),
    buyInfo: (t: string) => { const d = buyDetails(t); return d ? { found: d.found, kind: d.kind } : undefined; },
    sellKind: sellKindOf,
    groups: pimModels.groups.map((g) => ({ id: g.id, name: g.name, symbols: g.holdings.map((h) => h.symbol) })),
  }), [sellCandidates, buyDetails, sellKindOf, pimModels]);

  // Look up a typed buy ticker that has no stock record: price feed first (it
  // answers name, type and currency in one go), then the name search. Waits
  // for a pause in typing. Reads only; nothing is saved.
  useEffect(() => {
    const need = Array.from(new Set(
      [...rebSwitches, ...trades].map((d) => normalizeBuyTicker(d.buyTicker)).filter((t) => t.length >= 1),
    )).filter((t) => !stocks.some((st) => symbolEq(st.ticker, t)) && !buyLookup[t]);
    if (need.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const toPriceTicker = (sym: string) => (sym.endsWith(".U") ? sym.replace(".U", "-U.TO") : sym);
      const out: typeof buyLookup = {};
      let prices: { prices?: Record<string, number | null>; previousCloses?: Record<string, number | null>; names?: Record<string, string | null>; quoteTypes?: Record<string, string | null>; currencies?: Record<string, string | null> } = {};
      try {
        const res = await fetch("/api/prices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tickers: need.map(toPriceTicker) }),
        });
        if (res.ok) prices = await res.json();
      } catch { /* fall through to the name search */ }
      const missing: string[] = [];
      for (const t of need) {
        const y = toPriceTicker(t);
        const px = prices.prices?.[y] ?? prices.previousCloses?.[y] ?? 0;
        if (!(px && px > 0)) { missing.push(t); continue; }
        const qt = (prices.quoteTypes?.[y] || "").toUpperCase();
        const cur = (prices.currencies?.[y] || "").toUpperCase();
        out[t] = {
          found: true,
          name: prices.names?.[y] || t,
          instrumentType: isFundservCode(t) || qt === "MUTUALFUND" ? "mutual-fund" : qt === "ETF" ? "etf" : "stock",
          currency: cur === "USD" || cur === "CAD" ? (cur as "USD" | "CAD") : undefined,
        };
      }
      // Priced but unnamed (fund codes): the name search fills the name in.
      const nameless = need.filter((t) => out[t] && out[t].name === t);
      if (missing.length > 0 || nameless.length > 0) {
        let names: { names?: Record<string, string>; types?: Record<string, string> } = {};
        try {
          const res = await fetch(`/api/company-name?tickers=${encodeURIComponent([...missing, ...nameless].join(","))}`);
          if (res.ok) names = await res.json();
        } catch { /* not found below */ }
        for (const t of nameless) {
          const n = names.names?.[t];
          if (n && n.toUpperCase() !== t) out[t] = { ...out[t], name: n };
        }
        for (const t of missing) {
          const n = names.names?.[t];
          const ok = !!n && n.toUpperCase() !== t;
          out[t] = {
            found: ok,
            name: ok ? n! : t,
            instrumentType: isFundservCode(t) ? "mutual-fund" : ((names.types?.[t] as InstrumentType) || "stock"),
          };
        }
      }
      if (!cancelled) setBuyLookup((prev) => ({ ...prev, ...out }));
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [rebSwitches, trades, stocks, buyLookup]);

  // ── Buy / Sell ───────────────────────────────────────────────────────
  /** Every name that can be sold: what any MODEL holds (a restricted model can
   *  hold a name PIM does not), plus names only a book still holds. */
  const ticketSellCandidates = useMemo(() => {
    const out = [...sellCandidates];
    for (const g of pimModels.groups) {
      for (const h of g.holdings) {
        if (h.weightInClass > 0 && !out.some((c) => sameName(c.symbol, h.symbol))) out.push({ symbol: h.symbol, name: h.name, assetClass: h.assetClass });
      }
    }
    return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }, [sellCandidates, pimModels]);

  /** A ticket with every automatic choice filled in (ticker as stored, sleeve,
   *  currency, models) and the result of the pre-flight rules. The panel and
   *  Execute both use this one reading. */
  // Latest published price of each fund code being bought (used when the price
  // is left blank).
  const [fundNavs, setFundNavs] = useState<Record<string, number>>({});
  useEffect(() => {
    const need = [...new Set(trades.map((t) => normalizeBuyTicker(t.buyTicker)).filter((t) => isFundCode(t) && fundNavs[t] === undefined))];
    if (need.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/prices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tickers: need }) });
        if (!res.ok) return;
        const j = (await res.json()) as { prices?: Record<string, number | null> };
        if (!cancelled) setFundNavs((prev) => ({ ...prev, ...Object.fromEntries(need.map((t) => [t, j.prices?.[t] ?? 0])) }));
      } catch { /* the price can still be typed */ }
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [trades, fundNavs]);

  const resolveTicket = useCallback((t: TradeTicket) => {
    const info = t.buyTicker ? buyDetails(t.buyTicker) : undefined;
    const buy = t.buyTicker ? info?.ticker ?? normalizeBuyTicker(t.buyTicker) : "";
    const sells = filledSells(t);
    const soldClass = sells.map((x) => ticketSellCandidates.find((c) => sameName(c.symbol, x.symbol))?.assetClass).find(Boolean);
    const assetClass: PimAssetClass = soldClass ?? t.buyAssetClass ?? guessAssetClass(info?.name ?? "", buy);
    const currency = t.buyCurrency ?? defaultBuyCurrency(buy, pimModels, info);
    const eligibility = buy ? stocks.find((st) => symbolEq(st.ticker, buy))?.modelEligibility : undefined;
    const auto = buy
      ? pimModels.groups
          .filter((g) => (g.id === NO_US_SITUS_GROUP_ID && isUsSitusTicker(buy)) || eligibility?.[g.id] === false)
          .map((g) => g.id)
      : [];
    const excludedGroupIds = t.excludedGroupIds ?? auto;
    /** Fund price left blank: record at the latest one, corrected when the day's is published. */
    const nav = isFundCode(buy) && sells.length > 0 && !t.buyPrice.trim() ? fundNavs[normalizeBuyTicker(t.buyTicker)] ?? 0 : 0;
    const ticket: TradeTicket = { ...t, buyTicker: buy, ...(nav > 0 ? { buyPrice: String(nav) } : {}) };
    const check = checkTicket(ticket, {
      groups: pimModels.groups.map((g) => ({
        id: g.id, name: g.name, holdings: g.holdings,
        held: positions.filter((pp) => pp.groupId === g.id).flatMap((pp) => pp.positions.filter((x) => x.units > 0).map((x) => x.symbol)),
      })),
      bucketOf: (h) => holdingBucket(h, stocks),
      buyInfo: () => (info ? { found: info.found, kind: info.kind, name: info.name } : undefined),
      sellKind: sellKindOf,
      excludedGroupIds,
    });
    // A fund going into Core re-sizes several books, so it needs its real price.
    if (nav > 0 && check.intoCore) { check.errors.push(`Enter the buy price for ${buy}.`); check.ok = false; }
    return { ticket, info, buy, sells, assetClass, currency, excludedGroupIds, auto, check, estimated: nav > 0 };
  }, [buyDetails, ticketSellCandidates, pimModels, stocks, positions, sellKindOf, fundNavs]);

  /**
   * Run the queue. Each ticket becomes one leg per name sold, through the one
   * executor (executeTrade). Nothing is written unless every ticket passes the
   * pre-flight and this tab's models and positions match the saved ones. A
   * failure stops the run; what was already recorded leaves the queue so it
   * cannot be recorded twice. At the end the saved models and positions are
   * read back and compared with what the run was meant to do.
   */
  const executeAllTrades = async () => {
    if (executingTrades) return;
    const views = trades.filter((t) => !isBlankTicket(t)).map(resolveTicket);
    const clashes = checkQueue(views.map((v) => ({ ticket: v.ticket, excludedGroupIds: v.excludedGroupIds })), pimModels.groups.map((g) => g.id));
    if (views.length === 0 || views.some((v) => !v.check.ok) || Object.keys(clashes).length > 0) {
      setTradeExecProgress("Fix the trade marked above. Nothing was recorded.");
      return;
    }
    setExecutingTrades(true);
    setTradeResult(null);
    setTradeExecProgress("Checking the saved models and positions…");
    const bookKey = (pps: PimPortfolioPositions[]) =>
      JSON.stringify(pps.map((pp) => [pp.groupId, pp.profile, pp.cashBalance || 0, pp.positions.map((x) => [x.symbol, x.units])]).sort());
    const stop = (msg: string) => { setTradeExecProgress(msg); setExecutingTrades(false); };
    try {
      const [m, p] = await Promise.all([
        fetch("/api/kv/pim-models", { cache: "no-store" }).then((x) => x.json()) as Promise<PimModelData>,
        fetch("/api/kv/pim-positions", { cache: "no-store" }).then((x) => x.json()) as Promise<{ portfolios?: PimPortfolioPositions[] }>,
      ]);
      if (!m?.groups || !Array.isArray(p?.portfolios)) return stop("The saved models could not be read. Nothing was recorded. Try again.");
      if (m.revision != null && m.revision !== pimModelsRef.current.revision) {
        await reloadPimModels();
        return stop("The models were changed elsewhere and have been reloaded. Nothing was recorded: check the trade and press Execute again.");
      }
      if (bookKey(p.portfolios) !== bookKey(positionsRef.current)) {
        positionsRef.current = p.portfolios;
        setPositions(p.portfolios);
        return stop("The positions were changed elsewhere and have been reloaded. Nothing was recorded: check the trade and press Execute again.");
      }
    } catch {
      return stop("The saved models could not be read. Nothing was recorded. Try again.");
    }

    // Rollback point before anything changes.
    try {
      await fetch("/api/admin/pre-trade-snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: `Buy / Sell from PimPortfolio (${views.length} trade(s))` }),
      });
    } catch (e) {
      console.warn("[PimPortfolio] pre-trade snapshot failed (continuing anyway):", e);
    }

    boughtThisRunRef.current = new Map();
    boughtPxRef.current = new Map();
    const lines: string[] = [];
    const warnings: string[] = [];
    const touched = new Set<string>();
    const booksBefore = positionsRef.current;
    const idsBefore = new Set(pimPortfolioStateRef.current.groupStates.flatMap((g) => g.transactions.map((t) => t.id)));
    let failure = "";
    let remaining = trades;
    for (const v of views) {
      const isFund = v.info?.kind === "fund";
      const done: string[] = [];
      const legs: (TicketSell | null)[] = v.sells.length > 0 ? v.sells : [null];
      for (const leg of legs) {
        setTradeExecProgress(`Recording ${[leg && displayTicker(leg.symbol), v.buy && displayTicker(v.buy)].filter(Boolean).join(" to ")}…`);
        const soldHolding = leg
          ? pimModelsRef.current.groups.filter((g) => !v.excludedGroupIds.includes(g.id)).flatMap((g) => g.holdings).find((h) => sameName(h.symbol, leg.symbol))
          : undefined;
        // A fund takes over the bucket of the fund it replaces.
        const soldBucket = isFund && soldHolding?.assetClass === "equity" ? holdingBucket(soldHolding, stocks) : undefined;
        let res: { ok: boolean; error?: string; warning?: string };
        try {
          res = await executeTrade({
            id: v.ticket.id,
            sellSymbol: leg ? soldHolding?.symbol ?? leg.symbol : "",
            sellPrice: leg?.price ?? "",
            sellPercent: leg ? String(sellPct(leg)) : "100",
            buyTicker: v.buy,
            buyPrice: v.buy ? v.ticket.buyPrice : "",
            ...(v.estimated ? { buyPriceEstimated: true } : {}),
            buyName: v.info?.name || v.buy,
            excludedGroupIds: v.excludedGroupIds,
            buyAssetClass: v.assetClass,
            ...(v.buy ? { buyCurrency: v.currency } : {}),
            ...(isFund ? { buyInstrumentType: v.info!.instrumentType, ...(leg ? { replaceOnly: true } : {}) } : {}),
            ...(v.check.intoCore ? { buyBucket: "core" as const, intoCore: true }
              : soldBucket === "core" || soldBucket === "thematic" ? { buyBucket: soldBucket } : {}),
          });
        } catch (e) {
          res = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        if (!res.ok) {
          failure = `${leg ? displayTicker(leg.symbol) : displayTicker(v.buy)} was not recorded: ${res.error || "unknown error"}`;
          break;
        }
        if (leg) { done.push(leg.symbol); touched.add(leg.symbol); }
        if (v.buy) touched.add(v.buy);
        if (res.warning) warnings.push(res.warning);
      }
      if (failure) {
        // Keep only what is still to do.
        remaining = remaining.map((t) => (t.id === v.ticket.id ? { ...t, sells: t.sells.filter((x) => !done.includes(x.symbol)) } : t));
      } else {
        remaining = remaining.filter((t) => t.id !== v.ticket.id);
      }
      if (done.length > 0 || !failure) {
        const names = v.check.effects.filter((e) => e.included && e.applies).map((e) => e.name).join(", ");
        if (v.estimated) warnings.push(`${displayTicker(v.buy)} is recorded at ${v.ticket.buyPrice}, its latest price. It is corrected once today's price is published.`);
        lines.push(`${done.length ? `Sold ${done.map(displayTicker).join(", ")}` : ""}${done.length && v.buy ? " · " : ""}${v.buy ? `Bought ${displayTicker(v.buy)}` : ""} in ${names}.`);
      }
      if (failure) break;
    }

    // Read back what was saved. The model save runs behind the page, so allow
    // it a few seconds; the trade log is sent once more (it merges by trade).
    setTradeExecProgress("Checking what was saved…");
    // Fund buys at an estimated price: note the units each book got, for the correction.
    const newIds = new Set(pimPortfolioStateRef.current.groupStates.flatMap((g) => g.transactions.map((t) => t.id)).filter((x) => !idsBefore.has(x)));
    const stamped = stampBooks(pimPortfolioStateRef.current, newIds, booksBefore, positionsRef.current);
    if (stamped !== pimPortfolioStateRef.current) {
      pimPortfolioStateRef.current = stamped;
      updatePimPortfolioState(stamped);
    }
    let problems: string[] = ["the saved copy could not be read"];
    if (touched.size > 0) {
      for (let i = 0; i < 10 && problems.length > 0; i++) {
        await new Promise((res) => setTimeout(res, i === 0 ? 400 : 900));
        try {
          const [m, p, st] = await Promise.all([
            fetch("/api/kv/pim-models", { cache: "no-store" }).then((x) => x.json()) as Promise<PimModelData>,
            fetch("/api/kv/pim-positions", { cache: "no-store" }).then((x) => x.json()) as Promise<{ portfolios?: PimPortfolioPositions[] }>,
            fetch("/api/kv/pim-portfolio-state", {
              method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pimPortfolioStateRef.current),
            }),
          ]);
          problems = verifySaved(m, pimModelsRef.current, [...touched]);
          if (bookKey(p?.portfolios ?? []) !== bookKey(positionsRef.current)) problems.push("the saved positions do not match");
          if (!st.ok) problems.push("the trade log was not saved");
        } catch { problems = ["the saved copy could not be read"]; }
      }
      if (problems.length > 0) {
        failure = `${failure ? `${failure} ` : ""}NOT CONFIRMED: ${problems.join("; ")}. Do not enter the trade again: reload the page and check Models first.`;
      }
      // Only an individual stock owes a thesis; a fund or ETF does not.
      const bought = views.filter((v) => v.info?.kind !== "fund" && !isFundCode(v.buy)).map((v) => v.buy).filter((b) => b && touched.has(b));
      if (bought.length > 0) setThesisOwed(Array.from(new Set(bought)));
    }
    setTradeResult({
      ok: !failure,
      lines: [...lines, ...(failure ? [failure] : ["Models, positions and the trade log are saved and checked."]), ...Array.from(new Set(warnings))],
    });
    setTrades(remaining.length > 0 ? remaining : [newTrade()]);
    if (!failure) setShowSwitch(false);
    setTradeExecProgress("");
    setExecutingTrades(false);
    // Prices: the effect on the held symbols re-fetches for a name just bought.
    // (Calling fetchPrices here would use the list from BEFORE the trade.)
  };

  const switchCheck = useMemo(() => checkSwitches(rebSwitches, switchCheckCtx), [rebSwitches, switchCheckCtx]);
  const queuedSwitches = rebSwitches.filter((d) => !isBlankSwitch(d));
  /** A chosen earlier date that is still being checked, or cannot be used. */
  const rebDateBlocked = !!rebDate && (!rebDateCheck || rebDateCheck.asOf !== rebDate || rebDateCheck.loading || rebDateCheck.problems.length > 0);
  const rebBusyRef = useRef(false);

  /** Every symbol a rebalance of this group can touch (model + books), plus
   *  the names being bought by queued switches. */
  const backdateSymbols = useCallback((extra: string[] = []) => {
    const out = new Set<string>(extra);
    for (const h of selectedGroup?.holdings ?? []) out.add(h.symbol);
    for (const pp of positions) if (pp.groupId === selectedGroupId) for (const p of pp.positions) if (p.units > 0) out.add(p.symbol);
    return [...out];
  }, [selectedGroup, positions, selectedGroupId]);

  const backdateCall = useCallback(async (payload: Record<string, unknown>) => {
    const res = await fetch("/api/rebalance-backdate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId: selectedGroupId, ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data } as { ok: boolean; data: Record<string, unknown> };
  }, [selectedGroupId]);

  // Show what is wrong with a chosen date as soon as it is picked (read-only).
  useEffect(() => {
    if (!rebDate || !showRebalance) { setRebDateCheck(null); return; }
    let cancelled = false;
    setRebDateCheck({ asOf: rebDate, loading: true, problems: [] });
    void (async () => {
      try {
        const { data } = await backdateCall({ mode: "check", asOf: rebDate, symbols: [] });
        const problems = Array.isArray(data.problems) ? (data.problems as string[]) : data.error ? [String(data.error)] : [];
        if (!cancelled) setRebDateCheck({ asOf: rebDate, loading: false, problems });
      } catch {
        if (!cancelled) setRebDateCheck({ asOf: rebDate, loading: false, problems: ["The date could not be checked. Try again."] });
      }
    })();
    return () => { cancelled = true; };
  }, [rebDate, showRebalance, backdateCall]);

  /** Last step of a back-dated run: performance is restated from that day.
   *  Always called once the cut-over was made, whatever happened in between. */
  const finishBackdate = useCallback(async (): Promise<string> => {
    const bd = backdateRef.current;
    if (!bd) return "";
    backdateRef.current = null;
    setRebMsg(`Restating performance from ${backdateLabel(bd.asOf)}… keep this page open.`);
    try {
      const { ok, data } = await backdateCall({ mode: "finish", asOf: bd.asOf, stamp: bd.stamp, allGroups: bd.allGroups, expectSymbols: bd.expect });
      if (!ok) return `Recorded as of ${backdateLabel(bd.asOf)}, but performance was not restated: ${String(data.error || "unknown error")} Open Performance and press Refresh.`;
      if (data.recomputed === false) return `Recorded as of ${backdateLabel(bd.asOf)}. ${String(data.note || "Open Performance and press Refresh to restate the days since.")}`;
      return `Recorded as of ${backdateLabel(bd.asOf)}. Performance restated${data.through ? ` through ${backdateLabel(String(data.through))}` : ""}.`;
    } catch {
      return `Recorded as of ${backdateLabel(bd.asOf)}, but the performance step did not answer. Open Performance and press Refresh.`;
    }
  }, [backdateCall]);

  /**
   * The ONE entry point for both Execute buttons in the Rebalance panel.
   *
   * No switch queued → the rebalance exactly as before.
   *
   * Switches queued → 1) every rule is checked, nothing written on a failure;
   * 2) a pre-trade snapshot is taken; 3) each switch runs through the SAME
   * executor as Buy / Sell (model swap in every ticked model, position sized
   * from the sale proceeds, trade log); 4) if any switch fails the run STOPS
   * before the rebalance; 5) the rebalance then runs from the next render
   * (see the effect below) with the bought names priced at their fill.
   */
  const runRebalance = useCallback(async (scope: "active" | "all") => {
    if (rebBusyRef.current) return;
    const filled = rebSwitches.filter((d) => !isBlankSwitch(d));

    const check = checkSwitches(rebSwitches, switchCheckCtx);
    if (filled.length > 0 && !check.ok) {
      setRebMsg("Fix the switch marked above. Nothing was executed.");
      return;
    }

    rebBusyRef.current = true;
    boughtThisRunRef.current = new Map();
    boughtPxRef.current = new Map();
    setRebBusy(true);
    const stop = (msg: string) => {
      rebBusyRef.current = false;
      setRebBusy(false);
      setRebMsg(msg);
    };

    // ── Recorded as of an earlier day: check everything, then cut recorded
    // performance over at that day BEFORE any trade is written. Any problem
    // stops here with nothing changed.
    const asOf = rebDate;
    if (asOf) {
      try {
        const execEntered = Object.values(rebalancePrices).some((v) => parseFloat(v) > 0);
        const hasFund = (selectedGroup?.holdings ?? []).some((h) => isFundservCode(h.symbol));
        if (filled.length === 0 && !execEntered && !hasFund) {
          stop("Nothing executed: enter an execution price for at least one trade.");
          return;
        }
        setRebMsg(`Checking ${backdateLabel(asOf)}…`);
        const buysNow = check.ready.map((d) => buyDetails(d.buyTicker)?.ticker ?? normalizeBuyTicker(d.buyTicker));
        const symbols = backdateSymbols(buysNow);
        const chk = await backdateCall({ mode: "check", asOf, symbols, allGroups: filled.length > 0 });
        const problems = Array.isArray(chk.data.problems) ? (chk.data.problems as string[]) : [];
        if (!chk.ok || problems.length > 0) {
          stop(`Nothing executed. ${problems[0] || String(chk.data.error || "The date could not be checked.")}`);
          return;
        }
        const unpriced = Array.isArray(chk.data.unpriced) ? (chk.data.unpriced as string[]) : [];
        if (unpriced.length > 0) {
          stop(`Nothing executed. No price was found for ${unpriced.map(displayTicker).join(", ")} on the day before ${backdateLabel(asOf)}, so the trades cannot be sized. Try again in a minute.`);
          return;
        }
        const begin = await backdateCall({ mode: "begin", asOf, allGroups: filled.length > 0, confirm: `BACKDATE ${asOf}` });
        if (!begin.ok || !begin.data.stamp) {
          const bp = Array.isArray(begin.data.problems) ? (begin.data.problems as string[]) : [];
          stop(`Nothing executed. ${bp[0] || String(begin.data.error || "The date could not be used.")}`);
          return;
        }
        backdateRef.current = {
          asOf, iso: String(chk.data.iso), stamp: Number(begin.data.stamp), allGroups: filled.length > 0,
          expect: check.ready.filter((d) => !d.excludedGroupIds.includes(selectedGroupId)).map((d) => buyDetails(d.buyTicker)?.ticker ?? normalizeBuyTicker(d.buyTicker)),
          sizing: (chk.data.sizing || {}) as Record<string, number>,
          asOfClose: (chk.data.asOfClose || {}) as Record<string, number>,
          fxSizing: Number(chk.data.fxSizing), fxAsOf: Number(chk.data.fxAsOf),
        };
      } catch {
        backdateRef.current = null;
        stop("Nothing executed: the date could not be checked. Try again.");
        return;
      }
    }

    if (filled.length === 0) {
      setRebMsg(asOf ? `Recording the rebalance as of ${backdateLabel(asOf)}…` : "");
      let n = 0;
      let failed = "";
      try {
        n = await (scope === "all" ? handleExecuteAllProfiles() : handleExecuteRebalance());
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
      }
      const restated = await finishBackdate();
      rebBusyRef.current = false;
      setRebBusy(false);
      if (!failed && n > 0 && asOf) setRebDate("");
      setRebMsg(
        failed ? `The rebalance failed: ${failed}. Check the trade log before retrying.`
          : n === 0 ? `Nothing executed: enter an execution price for at least one trade.${restated ? " Performance was left as recorded." : ""}`
          : restated,
      );
      return;
    }

    try {
      // Sizing price for each bought name (previous close, like every other
      // name in the rebalance; else live; else the fill itself).
      setRebMsg("Checking prices…");
      const px: Record<string, number> = {};
      const toPriceTicker = (sym: string) => {
        if (/^[A-Z]{2,4}\d{2,5}(-T)?$/i.test(sym)) return sym.replace(/-T$/i, "");
        if (sym.endsWith("-T")) return sym.replace("-T", ".TO");
        if (sym.endsWith(".U")) return sym.replace(".U", "-U.TO");
        return sym;
      };
      const buyOf = (d: SwitchDraft) => buyDetails(d.buyTicker)?.ticker ?? normalizeBuyTicker(d.buyTicker);
      const buys = check.ready.map(buyOf);
      try {
        const res = await fetch("/api/prices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tickers: buys.map(toPriceTicker) }),
        });
        if (res.ok) {
          const data = await res.json();
          for (const b of buys) {
            const y = toPriceTicker(b);
            const pc = data.previousCloses?.[y] ?? data.previousCloses?.[b];
            const live = data.prices?.[y] ?? data.prices?.[b];
            if (pc > 0) px[b] = pc;
            else if (live > 0) px[b] = live;
          }
        }
      } catch { /* fall back to the fill price below */ }
      for (const d of check.ready) {
        const b = buyOf(d);
        // Back-dated: the close before the chosen day, like every other name.
        const dated = backdateRef.current?.sizing[b];
        if (dated && dated > 0) px[b] = dated;
        if (!(px[b] > 0)) px[b] = parseFloat(d.buyPrice);
      }
      switchPxRef.current = px;

      // Rollback point before anything changes (same as the Buy / Sell queue).
      try {
        await fetch("/api/admin/pre-trade-snapshot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: `rebalance with ${check.ready.length} switch(es) from PimPortfolio` }),
        });
      } catch (e) {
        console.warn("[PimPortfolio] pre-trade snapshot failed (continuing anyway):", e);
      }

      const warnings: string[] = [];
      const done: string[] = [];
      for (let i = 0; i < check.ready.length; i++) {
        const d = check.ready[i];
        const buy = buyOf(d);
        const info = buyDetails(d.buyTicker);
        setRebMsg(`Switch ${i + 1} of ${check.ready.length}: ${displayTicker(d.sellSymbol)} to ${displayTicker(buy)}…`);
        // The bought name takes the sold name's sleeve (a switch stays inside
        // one sleeve) and, when its record says so, its real trading currency.
        const soldClass = pimModelsRef.current.groups
          .flatMap((g) => g.holdings)
          .find((h) => symbolEq(h.symbol, d.sellSymbol))?.assetClass ?? "equity";
        const cur = info?.currency;
        // A fund or ETF takes over the sold fund's bucket and only replaces
        // it where it is held (see QueuedTrade).
        const isFund = info?.kind === "fund";
        const soldBucket = isFund && soldClass === "equity"
          ? modelBucketLookup(pimModelsRef.current)(d.sellSymbol) ?? bucketOf(d.sellSymbol, stocks)
          : undefined;
        const res = await executeTrade({
          id: d.id,
          sellSymbol: d.sellSymbol,
          sellPrice: d.sellPrice,
          sellPercent: "100",
          buyTicker: buy,
          buyPrice: d.buyPrice,
          buyName: info?.name || d.buyName || buy,
          excludedGroupIds: d.excludedGroupIds,
          buyAssetClass: soldClass,
          ...(cur === "USD" || cur === "CAD" ? { buyCurrency: cur } : {}),
          ...(isFund ? { replaceOnly: true, buyInstrumentType: info!.instrumentType } : {}),
          ...(soldBucket === "core" || soldBucket === "thematic" ? { buyBucket: soldBucket } : {}),
        });
        if (!res.ok) {
          // Stop BEFORE the rebalance. Switches already written stay written
          // (they are complete trades); drop them from the queue so a retry
          // cannot run them twice.
          setRebSwitches((arr) => arr.filter((x) => !done.includes(x.id)));
          switchPxRef.current = {};
          fetchPrices();
          const restated = await finishBackdate();
          stop(`Stopped: switch ${i + 1} failed. The rebalance did NOT run.${restated ? ` ${restated}` : ""}`);
          alert(
            `Switch ${i + 1} (${displayTicker(d.sellSymbol)} to ${displayTicker(buy)}) failed:\n\n${res.error || "unknown error"}` +
            (done.length ? `\n\n${done.length} earlier switch(es) were completed and stay in place.` : "") +
            "\n\nThe rebalance did NOT run." +
            (warnings.length ? `\n\nWarnings:\n${warnings.join("\n\n")}` : ""),
          );
          return;
        }
        done.push(d.id);
        if (res.warning) warnings.push(`${displayTicker(d.sellSymbol)} to ${displayTicker(buy)}: ${res.warning}`);
      }

      setThesisOwed(Array.from(new Set(buys)));
      setRebMsg("Switches done. Rebalancing…");
      // Hand over to the next render: its closures hold the post-switch
      // models, positions and trade log.
      const here = check.ready.filter((d) => !d.excludedGroupIds.includes(selectedGroupId));
      setAfterSwitch({
        id: generateId(),
        scope,
        prices: pricesAfterSwitches(rebalancePrices, here.map((d) => ({ ...d, buyTicker: buyOf(d) }))),
        warnings,
      });
    } catch (e) {
      switchPxRef.current = {};
      const restated = await finishBackdate();
      stop(`Stopped: ${e instanceof Error ? e.message : String(e)}. Check the trade log before retrying.${restated ? ` ${restated}` : ""}`);
    }
  }, [rebSwitches, switchCheckCtx, handleExecuteAllProfiles, handleExecuteRebalance, executeTrade, stocks, fetchPrices, rebalancePrices, selectedGroupId, buyDetails, rebDate, selectedGroup, backdateSymbols, backdateCall, finishBackdate]);

  // Second half of a rebalance with switches. Runs once per hand-over, from
  // the render that already contains everything the switches wrote.
  useEffect(() => {
    if (!afterSwitch || afterSwitchRan.current === afterSwitch.id) return;
    afterSwitchRan.current = afterSwitch.id;
    const job = afterSwitch;
    void (async () => {
      let n = 0;
      let failed = "";
      try {
        n = await (job.scope === "all" ? handleExecuteAllProfiles(job.prices) : handleExecuteRebalance(job.prices));
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
      }
      switchPxRef.current = {};
      const restated = await finishBackdate();
      rebBusyRef.current = false;
      setAfterSwitch(null);
      setRebSwitches([]);
      setRebBusy(false);
      if (restated && !failed) setRebDate("");
      setRebMsg(failed
        ? `Switches done, but the rebalance failed: ${failed}${restated ? ` ${restated}` : ""}`
        : n === 0 ? `Switches done. No rebalance trades were needed.${restated ? ` ${restated}` : ""}` : restated);
      if (failed || job.warnings.length > 0) {
        alert(
          (failed ? `The switches were completed, but the rebalance failed:\n\n${failed}\n\n` : "") +
          (job.warnings.length ? `Warnings:\n\n${job.warnings.join("\n\n")}` : ""),
        );
      }
    })();
  }, [afterSwitch, handleExecuteAllProfiles, handleExecuteRebalance, finishBackdate]);

  // Display-only aggregate for the toolbar meta: total overweight vs target
  // (= sum of positive per-holding drifts). Read-only; touches no
  // rebalance/trade logic.
  const sleeveDrift = holdingRows.reduce((sum, r) => sum + Math.max(0, r.driftPct), 0) * 100;

  // ── Render-side view state (UI only; persisted through pm:ui-prefs) ──
  const [rebalanceDetail, toggleRebalanceDetail] = usePersistedOpen("positioning.rebalance.detail", false);
  const [settleOpen, toggleSettleOpen] = usePersistedOpen("positioning.settleFold", true);
  // Off by default: Positioning is weights-only. On, it shows the stored
  // notional units / C$ value / ACB / gain C$ read-only (the data never left).
  const [showUnits, toggleShowUnits] = usePersistedOpen("positioning.showUnits", false);
  // Overflow menu (Refresh prices · Client report) — transient, exempt from
  // the persistence rule like every other menu.
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [moreOpen]);

  // Rebalance preview rows. Identical math to the old inline table body
  // (previous close to match the trading desk; MF rows carry a dollar amount
  // and settle later), lifted out so the panel header can count trades and
  // gross value before anything is queued.
  const rebalanceRows = useMemo<RebalanceRow[]>(() => {
    return sortedRows.filter((r) => r.modelPct > 0 || (r.isOrphan && r.units > 0 && stagedExits.some((x) => symbolEq(x, r.symbol)))).map((r) => {
      const pcPrice = prevCloses[r.symbol] || r.price;
      const pcFx = r.currency === "USD" ? prevCloseUsdCad : 1;
      const pcPriceCad = pcPrice * pcFx;
      const pcValueCad = r.units * pcPriceCad;
      const targetValueCad = prevCloseTotalCad * r.modelPct;
      const targetUnits = pcPriceCad > 0 ? targetValueCad / pcPriceCad : 0;
      const deltaUnits = targetUnits - r.units;
      const absDelta = Math.abs(deltaUnits);
      const isMF = isFundservCode(r.symbol);
      const deltaValueCad = targetValueCad - pcValueCad;
      const action: "BUY" | "SELL" | "HOLD" = isMF
        ? (Math.abs(deltaValueCad) < 0.01 ? "HOLD" : deltaValueCad > 0 ? "BUY" : "SELL")
        : (absDelta < 0.001 ? "HOLD" : deltaUnits > 0 ? "BUY" : "SELL");
      const execPrice = parseFloat(rebalancePrices[r.symbol] || "0");
      const fxRate = r.currency === "USD" ? usdCadRate : 1;
      const costCad = isMF
        ? Math.abs(deltaValueCad)
        : (execPrice > 0 ? absDelta * execPrice * fxRate : 0);
      const pcCurrentPct = prevCloseTotalCad > 0 ? pcValueCad / prevCloseTotalCad : r.currentPct;
      const pcDrift = prevCloseTotalCad > 0 ? (pcValueCad / prevCloseTotalCad) - r.modelPct : r.driftPct;
      return {
        symbol: r.symbol, currency: r.currency, isMF, action,
        modelPct: r.modelPct, pcCurrentPct, pcDrift,
        units: r.units, targetUnits, deltaUnits, deltaValueCad,
        pcPrice, costCad,
      };
    });
  }, [sortedRows, prevCloses, prevCloseUsdCad, prevCloseTotalCad, rebalancePrices, usdCadRate, stagedExits]);
  const rebalanceTrades = rebalanceRows.filter((r) => r.action !== "HOLD");
  const rebalanceGross = rebalanceTrades.reduce((s, r) => s + Math.abs(r.deltaValueCad), 0);
  // Display-only counts for the slimmed rebalance summary (the per-trade list
  // it replaces lived only in the render).
  const rebalanceBuyCount = rebalanceTrades.filter((r) => r.action === "BUY").length;
  const rebalanceSellCount = rebalanceTrades.filter((r) => r.action === "SELL").length;
  // Display only: which trades the list shows and in what order. Execute
  // always runs every trade, whatever is on screen.
  const rebCcy = (uiPrefs["positioning.rebalance.ccy"] === "CAD" || uiPrefs["positioning.rebalance.ccy"] === "USD" ? uiPrefs["positioning.rebalance.ccy"] : "all") as "all" | "CAD" | "USD";
  const rebSort = (uiPrefs["positioning.rebalance.sort"] === "symbol" || uiPrefs["positioning.rebalance.sort"] === "action" ? uiPrefs["positioning.rebalance.sort"] : "") as "" | "symbol" | "action";
  const rebSortDesc = uiPrefs["positioning.rebalance.sortDir"] === "desc";
  const cycleRebSort = (f: "symbol" | "action") => {
    if (rebSort !== f) { setUiPref("positioning.rebalance.sort", f); setUiPref("positioning.rebalance.sortDir", "asc"); }
    else if (!rebSortDesc) setUiPref("positioning.rebalance.sortDir", "desc");
    else setUiPref("positioning.rebalance.sort", "");
  };
  const rebalanceBase = rebalanceDetail ? rebalanceRows : rebalanceTrades;
  const rebalanceVisible = (() => {
    const rows = rebCcy === "all" ? [...rebalanceBase] : rebalanceBase.filter((r) => r.currency === rebCcy);
    if (!rebSort) return rows;
    const bySymbol = (x: RebalanceRow, y: RebalanceRow) => displayTicker(x.symbol).localeCompare(displayTicker(y.symbol));
    const rank = { SELL: 0, BUY: 1, HOLD: 2 } as const;
    rows.sort((x, y) => (rebSort === "symbol" ? bySymbol(x, y) : rank[x.action] - rank[y.action] || bySymbol(x, y)));
    if (rebSortDesc) rows.reverse();
    return rows;
  })();
  const rebalanceHiddenByCcy = rebalanceBase.length - (rebCcy === "all" ? rebalanceBase.length : rebalanceBase.filter((r) => r.currency === rebCcy).length);
  const rebalanceHasMF = rebalanceRows.some((r) => r.isMF);

  // Column plan for the positions table. Weights-only (Oct 2026): no units /
  // dollar columns — Price, Gain %, Model, Live, Drift. Edit mode adds the
  // live-weight and average-cost inputs.
  const showUnitsCols = showUnits && !editMode;
  const showAcb = editMode || showUnitsCols;
  const showGain = hasPositions;
  // Drift bar column removed 2026-09-23 (the drift figure stays).
  const showBar = false as boolean;
  // The positions table now owns the FULL content width in every view, so there
  // is no narrow/wide variant to switch on — Drift is reachable without any
  // sideways scrolling regardless of which money columns are showing.
  const posColCount = 2 + (editMode ? 1 : 0) + (showUnitsCols ? 3 : 0) + (showAcb ? 1 : 0) + (showGain ? 1 : 0) + 1 + (hasPositions ? (showBar ? 3 : 2) : 0);
  // Drift bar scale: the largest live drift fills half the bar, floor 1pp so a
  // tidy book reads as tidy rather than every 0.05pp filling the track.
  const driftScalePp = Math.max(1, ...holdingRows.filter((r) => r.units > 0).map((r) => Math.abs(r.driftPct * 100)));
  const heldCount = holdingRows.filter((r) => r.units > 0).length;
  const outsideTolerance = holdingRows.filter((r) => r.units > 0 && Math.abs(r.driftPct) >= DRIFT_TOLERANCE).length;
  const cashTargetPct = profileWeights?.cash ?? 0;
  const cashDriftPct = hasPositions ? cashPct - cashTargetPct : null;
  const totalGainCad = totalValueCadSummary - totalCostCad;
  const totalGainPct = totalCostCad > 0 ? (totalGainCad / totalCostCad) * 100 : null;
  const lastRebalancedLabel = groupState.lastRebalance
    ? new Date(groupState.lastRebalance.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : "never";
  // Settled (non-pending) log entries — drives both the Recent trades panel and
  // whether the band under the positions table is one column or two.
  const settledTransactions = groupState.transactions.filter((t) => t.status !== "pending");
  // "Equity 66% · Fixed income 30% · Cash 4%" — live when priced, else target.
  const allocMeta = (() => {
    if (!allocationBreakdown) return "";
    const liveTotal = allocationBreakdown.live.equity + allocationBreakdown.live.fixedIncome + allocationBreakdown.live.alternatives + allocationBreakdown.live.cash;
    const src = liveTotal > 0.01 ? allocationBreakdown.live : allocationBreakdown.target;
    const parts: string[] = [];
    if (src.equity > 0.0005) parts.push(`Equity ${(src.equity * 100).toFixed(0)}%`);
    if (src.fixedIncome > 0.0005) parts.push(`Fixed income ${(src.fixedIncome * 100).toFixed(0)}%`);
    if (src.alternatives > 0.0005) parts.push(`Alternatives ${(src.alternatives * 100).toFixed(0)}%`);
    if (src.cash > 0.0005) parts.push(`Cash ${(src.cash * 100).toFixed(0)}%`);
    return parts.join(" · ") + (liveTotal > 0.01 ? "" : " · target");
  })();
  const isFullProfile = activeProfile !== "alpha" && activeProfile !== "core" && activeProfile !== "thematic" && activeProfile !== "stocks";

  // ── Positioning snapshot (PNG) — read-only, renders on a canvas and hands
  // the file to the browser. Uses the SAME apportioned display weights as the
  // table (dPos), ordered by model weight so the image reads top-down. ──
  const [snapshotBusy, setSnapshotBusy] = useState<"" | "download" | "copy">("");
  const [snapshotNote, setSnapshotNote] = useState("");
  const buildSnapshot = (): PositioningSnapshot => {
    const groupName = selectedGroup?.name || "Model";
    return {
      title: `${groupName} · ${PROFILE_LABELS[activeProfile] ?? activeProfile} — Current positioning`,
      subtitle: `${heldCount} of ${holdingRows.length} positions held · live weights vs model weights`,
      asOf: pricesFetchedAt ? new Date(pricesFetchedAt) : new Date(),
      classes: (["equity", "fixedIncome", "alternative"] as PimAssetClass[]).map((ac) => ({
        key: ac,
        label: POS_CLASS_LABELS[ac],
        rows: [...positionsByClass[ac]]
          .sort((a, b) => b.modelPct - a.modelPct || b.currentPct - a.currentPct)
          .map((r) => ({
            ticker: displayTicker(r.symbol),
            name: r.name,
            currency: r.currency,
            live: r.units > 0 ? (dPos[ac]?.current.get(r.symbol) ?? null) : null,
            model: r.isOrphan ? null : (dPos[ac]?.target.get(r.symbol) ?? null),
          })),
      })),
      cash: hasPositions || cashTargetPct > 0 ? { live: hasPositions ? cashPct : null, model: cashTargetPct } : null,
    };
  };
  const snapshotFileName = () => {
    const d = new Date();
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const slug = `${selectedGroup?.name || "model"}-${activeProfile}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return `positioning-${slug}-${ymd}.png`;
  };
  const downloadSnapshot = async () => {
    setMoreOpen(false);
    setSnapshotBusy("download");
    setSnapshotNote("");
    try {
      const blob = await renderPositioningPng(buildSnapshot());
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = snapshotFileName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setSnapshotNote("Image saved");
    } catch (e) {
      setSnapshotNote(`Image failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSnapshotBusy("");
    }
  };
  const copySnapshot = async () => {
    setMoreOpen(false);
    setSnapshotBusy("copy");
    setSnapshotNote("");
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("this browser can't copy images — use Save image instead");
      }
      // Pass the blob as a promise so Safari keeps the click's user activation.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": renderPositioningPng(buildSnapshot()) })]);
      setSnapshotNote("Image copied — paste into an email or chat");
    } catch (e) {
      setSnapshotNote(`Copy failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSnapshotBusy("");
    }
  };
  useEffect(() => {
    if (!snapshotNote) return;
    const t = setTimeout(() => setSnapshotNote(""), 5000);
    return () => clearTimeout(t);
  }, [snapshotNote]);

  const sortTh = (field: SortField, label: string, numeric = true, extra = "") => (
    <th
      className={`${numeric ? "n " : ""}cursor-pointer select-none hover:text-ink ${extra}`}
      onClick={() => handleSort(field)}
    >
      <span className="inline-flex items-center gap-1">{label}<SortIcon field={field} sortField={sortField} sortDir={sortDir} /></span>
    </th>
  );

  // The rebalance step. In the side rail while it is a summary; full width below once "Rebalance" opens the
  // execution form, which needs the room for its trade rows.
  const rebalancePanel = (
    <>
          {/* Rebalance — the ACTION and its summary. The per-trade PREVIEW
              table is deliberately gone: per-name drift is read off the
              Positions table above, and listing the same names again here only
              stole width from it. The trade rows still appear once "Queue
              trades" opens the execution form, because that is where the
              execution price per name is entered for ACB tracking — every
              confirmation step, both Execute paths and all of the underlying
              math are untouched. */}
          <section className="panel animate-panel-in min-w-0">
            <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
              <span className="t-mark bg-hub-portfolio" aria-hidden />
              <span className="t">Rebalance to {PROFILE_LABELS[activeProfile]}</span>
              <span className="m min-w-0 break-words">
                {showRebalance ? "execute" : "summary"} · {rebalanceTrades.length} trade{rebalanceTrades.length === 1 ? "" : "s"} · {totalValueCadSummary > 0 ? fmtPct2(rebalanceGross / totalValueCadSummary) : "—"} turnover
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {showRebalance && (
                  <div className="seg">
                    <button onClick={() => { if (rebalanceDetail) toggleRebalanceDetail(); }} className={rebalanceDetail ? "" : "on"}>Trades</button>
                    <button onClick={() => { if (!rebalanceDetail) toggleRebalanceDetail(); }} className={rebalanceDetail ? "on" : ""}>Detail</button>
                  </div>
                )}
                {showRebalance ? (
                  <button onClick={() => { setShowRebalance(false); setRebalancePrices({}); setRebSwitches([]); setRebMsg(""); setRebDate(""); }} disabled={rebBusy} className={BTN_SECONDARY}>Cancel</button>
                ) : (
                  <button onClick={() => { setRebMsg(""); setShowRebalance(true); }} disabled={rebBusy} className={BTN_PRIMARY}>{rebBusy ? "Working…" : "Queue trades"}</button>
                )}
              </div>
            </div>
            {!showRebalance && rebMsg && (
              <div className="border-b border-line-soft px-3.5 py-2 text-[12.5px] font-medium text-ink" role="status">{rebMsg}</div>
            )}
            {/* Resting state: the size of the job, not the list of names. */}
            {!showRebalance && (
              rebalanceRows.length === 0 ? (
                <div className="px-3.5 py-3 text-[12px] text-ink-3">No model targets to rebalance against.</div>
              ) : rebalanceTrades.length === 0 ? (
                <div className="px-3.5 py-3 text-[12px] text-ink-3">Every position is on target at previous close.</div>
              ) : (
                <div className="grid grid-cols-2 gap-x-5 gap-y-2.5 px-3.5 pb-3.5 pt-3 sm:grid-cols-4">
                  {[
                    { label: "Buys", value: `${rebalanceBuyCount}`, cls: "text-pos" },
                    { label: "Sells", value: `${rebalanceSellCount}`, cls: "text-neg" },
                    { label: "Turnover", value: totalValueCadSummary > 0 ? fmtPct2(rebalanceGross / totalValueCadSummary) : "—", cls: "text-ink" },
                    { label: "On target", value: `${rebalanceRows.length - rebalanceTrades.length} of ${rebalanceRows.length}`, cls: "text-ink-2" },
                  ].map((d) => (
                    <span key={d.label} className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[11px] text-ink-3">{d.label}</span>
                      <span className={`break-words font-mono text-[13px] font-medium ${d.cls}`}>{d.value}</span>
                    </span>
                  ))}
                  <p className="col-span-full text-[11.5px] leading-[1.5] text-ink-3">
                    Sized from <span className="text-ink-2">previous close</span> to match the trading desk. Queue the
                    trades to review each name and enter execution prices. Per-name drift is in the Positions table above.
                  </p>
                </div>
              )
            )}
            {showRebalance && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-soft px-3.5 py-2.5">
                <label htmlFor="reb-date" className="text-[12.5px] font-medium text-ink">Rebalance date</label>
                <select id="reb-date" value={rebDate} disabled={rebBusy}
                  onChange={(e) => { setRebMsg(""); setRebDate(e.target.value); }}
                  className={`${INPUT} min-w-0`}>
                  <option value="">Today</option>
                  {allowedBackdates(getTodayET()).map((d) => (
                    <option key={d} value={d}>{backdateLabel(d)}</option>
                  ))}
                </select>
                {rebDate && (
                  rebDateCheck?.loading ? <span className="text-[12.5px] text-ink-3">Checking…</span>
                  : rebDateCheck && rebDateCheck.problems.length > 0
                    ? <span className="min-w-0 break-words text-[12.5px] font-medium text-neg">{rebDateCheck.problems[0]}</span>
                    : <span className="min-w-0 break-words text-[12.5px] text-ink-2">
                        Sized on the {backdateLabel(prevTradingDay(rebDate))} close · trades dated {backdateLabel(rebDate)} · performance restated from {backdateLabel(rebDate)}
                      </span>
                )}
                <Explain prefKey="explain.positioning.rebalanceDate" label="How an earlier date works" className="basis-full">
                  Pick the day the desk traded (one of the last 5 trading days). Units are sized on the close before that day, as the
                  desk did. Every trade, the last-rebalance stamp and the sales record are dated that day; mutual funds settle at that
                  day&apos;s NAV straight away. Recorded performance keeps that day as it was recorded on the old holdings, and every day
                  after it is recomputed on the new holdings. The trade list below shows today&apos;s drift, so the sizes written can
                  differ slightly from it. A date is refused when trades are already on file after it, or when no performance was
                  recorded for it (a market holiday).
                </Explain>
              </div>
            )}
            {showRebalance && (
              <p className="border-b border-line-soft px-3.5 py-2 text-[11.5px] leading-[1.5] text-ink-3">
                Target units are calculated from <span className="text-ink-2">previous close</span> prices to match the trading desk.
                Enter the actual execution price for ACB tracking. Mutual funds are recorded as pending and settled when NAV is available.
                Prices are shared across profiles.
              </p>
            )}
            {showRebalance && (() => {
              const watchlistStocks = stocks
                .filter((st) => st.bucket === "Watchlist")
                .slice()
                .sort((a, b) => a.ticker.localeCompare(b.ticker));
              const buyList = (
                <datalist id="reb-switch-buy-list">
                  {watchlistStocks.map((st) => (
                    <option key={st.ticker} value={st.ticker}>{st.name && st.name !== st.ticker ? st.name : ""}</option>
                  ))}
                </datalist>
              );
              const patch = (id: string, p: Partial<SwitchDraft>) => {
                setRebMsg("");
                setRebSwitches((arr) => arr.map((d) => (d.id === id ? { ...d, ...p } : d)));
              };
              const blank = (): SwitchDraft => ({ id: generateId(), sellSymbol: "", sellPrice: "", buyTicker: "", buyPrice: "", buyName: "", excludedGroupIds: [] });
              return (
                <div className="border-b border-line-soft px-3.5 py-2.5">
                  {buyList}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="text-[12.5px] font-medium text-ink">Switches</span>
                    <span className="text-[12.5px] text-ink-3">{queuedSwitches.length === 0 ? "none" : `${queuedSwitches.length} queued`}</span>
                    <button onClick={() => { setRebMsg(""); setRebSwitches((arr) => [...arr, blank()]); }} disabled={rebBusy} className={`${BTN_SECONDARY} ml-auto`}>
                      <AppIcon name="plus" size={13} /> Add a switch
                    </button>
                  </div>
                  {rebSwitches.length > 0 && (
                    <div className="mt-2.5 flex flex-col gap-2.5">
                      {rebSwitches.map((d, idx) => {
                        const err = switchCheck.errors[d.id];
                        const sellLive = d.sellSymbol ? livePrices[d.sellSymbol] : 0;
                        const bought = d.buyTicker ? buyDetails(d.buyTicker) : undefined;
                        return (
                          <div key={d.id} className="rounded-card border border-line-soft bg-surface-2 p-3">
                            <div className="mb-2 flex items-center justify-between">
                              <span className="text-[12.5px] text-ink-3">Switch {idx + 1}</span>
                              <button onClick={() => { setRebMsg(""); setRebSwitches((arr) => arr.filter((x) => x.id !== d.id)); }} disabled={rebBusy}
                                className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-neg disabled:opacity-50">
                                <AppIcon name="x" size={12} /> Remove
                              </button>
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="flex min-w-0 flex-col gap-1.5">
                                <label className="text-[12.5px] text-neg">Sell all of</label>
                                <select value={d.sellSymbol} disabled={rebBusy}
                                  onChange={(e) => patch(d.id, { sellSymbol: e.target.value, sellPrice: e.target.value ? d.sellPrice : "" })}
                                  className={`${INPUT} w-full min-w-0`}>
                                  <option value="">Pick a holding</option>
                                  {sellCandidates.map((h) => (
                                    <option key={h.symbol} value={h.symbol}>
                                      {displayTicker(h.symbol)} · {h.name}
                                      {h.assetClass === "fixedIncome" ? " · fixed income" : h.assetClass === "alternative" ? " · alternative" : ""}
                                    </option>
                                  ))}
                                </select>
                                <input type="number" step="0.01" placeholder="Sell price" value={d.sellPrice} disabled={rebBusy || !d.sellSymbol}
                                  onChange={(e) => patch(d.id, { sellPrice: e.target.value })}
                                  className={`${INPUT} w-full font-mono`} />
                                {sellLive > 0 && <p className="text-[12.5px] text-ink-3">Market <span className="font-mono">{sellLive.toFixed(2)}</span></p>}
                              </div>
                              <div className="flex min-w-0 flex-col gap-1.5">
                                <label className="text-[12.5px] text-pos">Buy</label>
                                <input type="text" list="reb-switch-buy-list" value={d.buyTicker} disabled={rebBusy}
                                  placeholder="Type a ticker or pick a Watchlist name"
                                  autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                                  onChange={(e) => {
                                    const v = e.target.value.toUpperCase().replace(/\s+/g, "");
                                    // Same auto-rule as Buy / Sell: a US-listed buy is
                                    // not eligible for the No US Situs model.
                                    const autoExcluded =
                                      v && isUsSitusTicker(v) &&
                                      pimModels.groups.some((g) => g.id === NO_US_SITUS_GROUP_ID)
                                        ? [NO_US_SITUS_GROUP_ID]
                                        : [];
                                    patch(d.id, {
                                      buyTicker: v,
                                      buyName: "",
                                      buyPrice: v ? d.buyPrice : "",
                                      excludedGroupIds: autoExcluded,
                                    });
                                  }}
                                  className={`${INPUT} w-full min-w-0 font-mono`} />
                                {bought && bought.found && (
                                  <p className="text-[12.5px] text-ink-2">
                                    {bought.name}
                                    <span className="text-ink-3"> · {bought.instrumentType === "etf" ? "ETF" : bought.instrumentType === "mutual-fund" ? "Fund" : "Stock"}{bought.currency ? ` · ${bought.currency}` : ""}{bought.onFile ? "" : " · new to the dashboard"}</span>
                                  </p>
                                )}
                                <input type="number" step="0.01" placeholder="Buy price" value={d.buyPrice} disabled={rebBusy || !d.buyTicker}
                                  onChange={(e) => patch(d.id, { buyPrice: e.target.value })}
                                  className={`${INPUT} w-full font-mono`} />
                              </div>
                            </div>
                            {d.buyTicker && (
                              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                                <span className="text-[12.5px] text-ink-3">Models</span>
                                {pimModels.groups.map((g) => {
                                  // A fund or ETF only replaces the sold name where it is held.
                                  const reach = !d.sellSymbol || switchReachesGroup(bought?.kind, g.holdings.map((h) => h.symbol), d.sellSymbol);
                                  return (
                                  <label key={g.id} title={reach ? undefined : `${g.name} does not hold ${displayTicker(d.sellSymbol)}`}
                                    className={`inline-flex items-center gap-1.5 text-[12.5px] ${reach ? "cursor-pointer text-ink" : "text-ink-3"}`}>
                                    <input type="checkbox" disabled={rebBusy || !reach}
                                      checked={reach && !d.excludedGroupIds.includes(g.id)}
                                      onChange={(e) => {
                                        const next = new Set(d.excludedGroupIds);
                                        if (e.target.checked) next.delete(g.id); else next.add(g.id);
                                        patch(d.id, { excludedGroupIds: [...next] });
                                      }}
                                      className="h-3.5 w-3.5 rounded border-line accent-accent" />
                                    {g.name}
                                  </label>
                                  );
                                })}
                              </div>
                            )}
                            {err && <p className={`mt-2 text-[12.5px] font-medium ${err.startsWith("Checking ") ? "text-ink-3" : "text-neg"}`}>{err}</p>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <Explain prefKey="explain.positioning.rebalanceSwitch" label="How a switch works here" className="mt-2">
                    A switch sells one holding in full and buys another name in its place: pick a Watchlist name or type any ticker
                    (an ETF, a fund code such as FID5982, or a stock). A stock replaces a stock and a fund or ETF replaces a fund or ETF;
                    the new fund takes the sold fund&apos;s bucket (Core or Managed Alpha) and only goes into models that held the sold one.
                    On Execute the switch runs first, in every ticked model that holds the sold name: the new name takes over its model
                    weight and the position is sized from the sale proceeds at the two prices you enter. The rebalance then runs straight after and brings every name, the new one
                    included, to target; the new name is trued up at its buy price. An unticked model is left untouched. If a switch
                    cannot run, nothing is rebalanced.
                  </Explain>
                </div>
              );
            })()}
            {showRebalance && rebalanceBase.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-2">
                <div className="seg" role="group" aria-label="Trades shown, by currency">
                  {(["all", "CAD", "USD"] as const).map((c) => (
                    <button key={c} type="button" className={rebCcy === c ? "on" : ""} aria-pressed={rebCcy === c}
                      onClick={() => setUiPref("positioning.rebalance.ccy", c)}>
                      {c === "all" ? "All" : c}
                    </button>
                  ))}
                </div>
                {rebCcy !== "all" && (
                  <span className="min-w-0 break-words text-[12.5px] font-medium text-warn">
                    Showing {rebCcy} only ({rebalanceHiddenByCcy} hidden). Execute still runs every trade.
                  </span>
                )}
              </div>
            )}
            {showRebalance && (rebalanceVisible.length === 0 ? (
              <div className="px-3.5 py-3 text-[12.5px] text-ink-3">
                {rebalanceRows.length === 0 ? "No model targets to rebalance against." : rebalanceBase.length > 0 ? `No ${rebCcy} trades.` : "Every position is on target at previous close."}
              </div>
            ) : (
              <div className="tbl-wrap min-w-0">
                <table data-nosort className="data-table">
                  <thead>
                    <tr>
                      {(["symbol", "action"] as const).map((f) => (
                        <th key={f} className={f === "symbol" ? "pl-3.5" : ""} aria-sort={rebSort === f ? (rebSortDesc ? "descending" : "ascending") : "none"}>
                          <button type="button" onClick={() => cycleRebSort(f)} title="Click to sort" className="inline-flex items-center gap-1 hover:text-accent">
                            <span>{f === "symbol" ? "Symbol" : "Action"}</span>
                            <span aria-hidden className={rebSort === f ? "text-accent" : "text-ink-3"}>{rebSort === f ? (rebSortDesc ? "▼" : "▲") : "↕"}</span>
                          </button>
                        </th>
                      ))}
                      <th className="n" title="Weight change, percentage points of the book">Δ Weight</th>
                      <th className="n">Exec</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rebalanceVisible.map((r) => (
                      <React.Fragment key={r.symbol}>
                      <tr className="row-link">
                        <td className="pl-3.5">
                          <Link href={`/stock/${symbolToTicker(r.symbol).toLowerCase()}?from=positioning`} className="font-mono font-medium text-ink hover:text-accent">
                            {displayTicker(r.symbol)}
                          </Link>
                          {r.isMF && <span className="ml-1.5 text-[11px] text-ink-3">fund</span>}
                          {fundMissingMer(r.symbol) && (
                            <Link
                              href={`/stock/${symbolToTicker(r.symbol).toLowerCase()}?from=positioning`}
                              title="No MER on file for this fund/ETF — click to add a manual override. Missing MERs are treated as 0% in the blended-fee calc, understating total fees."
                              className="ml-1.5 inline-flex items-center gap-0.5 text-[11px] text-warn hover:underline"
                            >
                              <AppIcon name="warn" size={11} /> no MER
                            </Link>
                          )}
                        </td>
                        <td className={`text-[12px] font-medium ${r.action === "SELL" ? "text-neg" : r.action === "BUY" ? "text-pos" : "text-ink-3"}`}>
                          {(() => {
                            const sw = queuedSwitches.find((d) => symbolEq(d.sellSymbol, r.symbol) && !d.excludedGroupIds.includes(selectedGroupId));
                            if (sw) return <span className="text-neg">Switch{sw.buyTicker ? ` to ${displayTicker(sw.buyTicker)}` : ""}</span>;
                            return r.action === "SELL" ? "Sell" : r.action === "BUY" ? "Buy" : "—";
                          })()}
                        </td>
                        <td className={`n ${r.action === "BUY" ? "text-pos" : r.action === "SELL" ? "text-neg" : "text-ink-3"}`}>
                          {r.action === "HOLD" ? "—" : `${-r.pcDrift > 0 ? "+" : ""}${(-r.pcDrift * 100).toFixed(2)}pp`}
                        </td>
                        <td className="n text-ink-3">
                          {queuedSwitches.some((d) => symbolEq(d.sellSymbol, r.symbol) && !d.excludedGroupIds.includes(selectedGroupId)) ? (
                            <span className="text-[12.5px]">in switch</span>
                          ) : r.isMF ? (
                            <span className="text-[11px]">pending</span>
                          ) : showRebalance && r.action !== "HOLD" ? (
                            <input type="number" step="0.01" placeholder={r.pcPrice > 0 ? r.pcPrice.toFixed(2) : "Price"}
                              value={rebalancePrices[r.symbol] || ""}
                              onChange={(e) => setRebalancePrices((p) => ({ ...p, [r.symbol]: e.target.value }))}
                              className={`${INPUT} w-[72px] text-right font-mono`} />
                          ) : r.pcPrice > 0 ? r.pcPrice.toFixed(2) : "—"}
                        </td>
                      </tr>
                      {/* Detail view keeps every figure it always showed, but
                          as a labelled grid under the row instead of five more
                          columns — the panel sits in a ~390px column, where
                          ten columns could only scroll sideways. */}
                      {rebalanceDetail && (
                        <tr className="bg-surface-2">
                          <td colSpan={5} className="!h-auto py-1.5 pl-3.5 pr-2.5">
                            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-3">
                              {[
                                { label: "Target", value: pct(r.modelPct), cls: "text-ink-2" },
                                { label: "Current", value: pct(r.pcCurrentPct), cls: "text-ink-2", title: "Based on previous close" },
                                {
                                  label: "Drift",
                                  value: `${r.pcDrift > 0 ? "+" : ""}${(r.pcDrift * 10000).toFixed(0)}bp`,
                                  cls: r.pcDrift > 0 ? "text-pos" : r.pcDrift < 0 ? "text-neg" : "text-ink-3",
                                },
                                { label: "Prev close", value: r.pcPrice > 0 ? r.pcPrice.toFixed(2) : "—", cls: "text-ink-2" },
                              ].map((d) => (
                                <span key={d.label} className="min-w-0" title={d.title}>
                                  <span className="block text-[11px] text-ink-3">{d.label}</span>
                                  <span className={`block break-words font-mono ${d.cls}`}>{d.value}</span>
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {showRebalance && (
              <div className="flex min-h-[32px] flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-1.5 text-[11.5px] text-ink-3">
                <button onClick={() => void runRebalance("active")} disabled={rebBusy || rebDateBlocked || (queuedSwitches.length > 0 && !switchCheck.ok)} className={BTN_PRIMARY}>
                  {rebBusy ? "Working…" : `${queuedSwitches.length > 0 ? "Switch and execute" : "Execute"} (${PROFILE_LABELS[activeProfile]})${rebDate ? ` as of ${backdateLabel(rebDate)}` : ""}`}
                </button>
                {availableProfiles.length > 1 && (
                  <button onClick={() => void runRebalance("all")} disabled={rebBusy || rebDateBlocked || (queuedSwitches.length > 0 && !switchCheck.ok)} className={BTN_SECONDARY}>
                    {queuedSwitches.length > 0 ? "Switch and execute all profiles" : "Execute all profiles"}{rebDate ? ` as of ${backdateLabel(rebDate)}` : ""}
                  </button>
                )}
                {rebMsg && <span className="min-w-0 break-words font-medium text-warn" role="status">{rebMsg}</span>}
                {rebalanceHasMF && (
                  <span className="min-w-0 break-words">Mutual fund trades are recorded as pending — settle tomorrow when NAV is available.</span>
                )}
                {!rebalanceDetail && rebalanceRows.length > rebalanceTrades.length && (
                  <span className="ml-auto shrink-0">{rebalanceRows.length - rebalanceTrades.length} on target hidden</span>
                )}
              </div>
            )}
          </section>

    </>
  );

  return (
    <div className="flex flex-col gap-3.5">
      {/* ── Row 1 · toolbar: profile seg · meta · actions ── */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <div className="seg max-w-full">
          {availableProfiles.map((p) => (
            <button key={p} onClick={() => setSelectedProfile(p)} className={activeProfile === p ? "on" : ""}>
              {PROFILE_LABELS[p]}
            </button>
          ))}
        </div>
        {/* Labelled values rather than one inline run — the sentence used to
            bunch up against the profile picker and the action buttons. */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]">
          <span className="inline-flex items-baseline gap-1.5">
            <span className="text-ink-3">Sleeve drift</span>
            <span className={`font-mono ${sleeveDrift >= 2 ? "text-warn" : "text-ink-2"}`}>{sleeveDrift.toFixed(2)}%</span>
          </span>
          <span className="hidden text-ink-faint sm:inline" title="Positioning tracks the PIM model only — other groups aren't position-tracked.">PIM model only</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {editMode ? (
            <>
              {editError && <span className="text-[12px] text-neg">{editError}</span>}
              <button onClick={() => setEditMode(false)} className={BTN_SECONDARY}>Cancel</button>
              <button onClick={savePositions} disabled={saving} className={BTN_PRIMARY}>
                {saving ? "Saving…" : "Save positions"}
              </button>
            </>
          ) : (
            <>
              <button onClick={startEdit} className={BTN_SECONDARY}>Edit positions</button>
              <button onClick={() => {
              setTradeResult(null);
              setShowSwitch(!showSwitch);
              // The panel opens below the positions table: bring it into view.
              if (!showSwitch) setTimeout(() => document.getElementById("buy-sell-panel")?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
            }} className={`${BTN_SECONDARY} ${showSwitch ? "bg-surface-hover text-ink" : ""}`}>Buy / Sell</button>
              {pendingTrades.length > 0 && (
                <button onClick={handleOpenSettlement} className={BTN_SECONDARY}>
                  Settle MF trades <span className="font-mono text-[11.5px] text-ink-3">{pendingTrades.length}</span>
                </button>
              )}
              <button onClick={() => setShowRebalance(!showRebalance)} className={BTN_PRIMARY}>
                {showRebalance ? "Close rebalance" : "Rebalance"}
              </button>
            </>
          )}
          {snapshotNote && (
            <span className={`text-[12px] ${snapshotNote.includes("failed") ? "text-neg" : "text-ink-3"}`} role="status">{snapshotNote}</span>
          )}
          <div className="relative" ref={moreRef}>
            <button onClick={() => setMoreOpen((v) => !v)} aria-label="More actions" title="More" className={BTN_ICON}>
              <AppIcon name="more" size={14} />
            </button>
            {moreOpen && (
              <div className="absolute right-0 top-8 z-30 min-w-[190px] rounded-card border border-line bg-surface py-1 shadow-[var(--shadow-pop)]">
                <button
                  onClick={() => { setMoreOpen(false); void fetchPrices(); }}
                  disabled={pricesLoading}
                  className={MENU_ITEM}
                >
                  <AppIcon name="refresh" size={13} className={pricesLoading ? "animate-spin" : ""} />
                  {pricesLoading ? "Refreshing prices…" : "Refresh prices"}
                </button>
                {holdingRows.length > 0 && (
                  <>
                    <button onClick={() => void downloadSnapshot()} disabled={!!snapshotBusy} className={MENU_ITEM}>
                      <AppIcon name="download" size={13} />
                      {snapshotBusy === "download" ? "Rendering…" : "Save positioning image"}
                    </button>
                    <button onClick={() => void copySnapshot()} disabled={!!snapshotBusy} className={MENU_ITEM}>
                      <AppIcon name="copy" size={13} />
                      {snapshotBusy === "copy" ? "Rendering…" : "Copy positioning image"}
                    </button>
                  </>
                )}
                {/* Client Report — opens the one-pager preview in a new tab,
                    seeded with the currently-selected profile. Hidden for
                    Alpha and Core because the one-pager is only built for
                    the three full-model profiles (Balanced / Growth /
                    All-Equity); the server-side route ALSO validates and
                    falls back to Balanced if those profiles are passed. */}
                {!editMode && isFullProfile && (
                  <Link
                    href={`/client-report?group=${encodeURIComponent(selectedGroupId)}&profile=${encodeURIComponent(activeProfile)}`}
                    target="_blank"
                    rel="noopener"
                    onClick={() => setMoreOpen(false)}
                    className={MENU_ITEM}
                  >
                    <AppIcon name="doc" size={13} />
                    Client report
                    <AppIcon name="external" size={12} className="ml-auto text-ink-faint" />
                  </Link>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Layout B (Dec 2026): positions on the left; a side rail with the day's read, the mix and the next step.
          One column below 1280px, where the rail's tiles come first. ── */}
      <div className="grid grid-cols-1 items-start gap-3.5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3.5">
        {/* Positions panel */}
        <section className="panel animate-panel-in flex min-w-0 flex-col">
          <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
            <span className="t-mark bg-hub-portfolio" aria-hidden />
            <span className="t">Positions</span>
            {allocMeta && <span className="m min-w-0 break-words">{allocMeta}</span>}
            <div className="ml-auto flex flex-wrap items-center gap-2.5">
              {pricesFetchedAt && (
                <span className="m" title="When live prices and FX were last fetched from Yahoo. Refreshes when the page mounts or the group changes.">
                  prices {formatRelTimeShort(pricesFetchedAt)}
                </span>
              )}
              {hasPositions && !editMode && (
                <button
                  onClick={toggleShowUnits}
                  className={`${BTN_SECONDARY} ${showUnits ? "bg-surface-hover text-ink" : ""}`}
                  title="Show the stored units, C$ value, ACB and gain C$ (read-only). Positioning is weights-only by default."
                  aria-pressed={showUnits}
                >
                  {showUnits ? "Hide units" : "Show units"}
                </button>
              )}
            </div>
          </div>
          {loading && holdingRows.length === 0 ? (
            <div className="p-3.5"><SkeletonTable rows={8} cols={6} /></div>
          ) : (
            <div className="tbl-wrap min-w-0">
              <table data-nosort className="data-table">
                <thead>
                  <tr>
                    {sortTh("symbol", "Symbol", false, "pl-3.5")}
                    {editMode && <th className="n" title="Each name's live weight, % of the book. Whatever is left unallocated is cash.">Live % (set)</th>}
                    {showUnitsCols && sortTh("units", "Units")}
                    {sortTh("price", "Price")}
                    {showUnitsCols && sortTh("value", "Value C$")}
                    {showAcb && (editMode
                      ? <th className="n" title="Average cost per unit, in C$ (USD names include the FX at purchase). Drives Gain %.">Avg cost C$</th>
                      : sortTh("acb", "ACB C$"))}
                    {showUnitsCols && <th className="n">Gain C$</th>}
                    {showGain && sortTh("gainLoss", "Gain")}
                    {sortTh("modelPct", "Model")}
                    {hasPositions && (
                      <>
                        {sortTh("currentPct", "Live")}
                        {/* Drift reads as figure-then-bar: the labelled,
                            sortable number comes first so the column header
                            sits over the value it names, and the bar is the
                            unlabelled graphic beside it. */}
                        {sortTh("drift", "Drift")}
                        {showBar && (
                          <th style={{ width: 128 }}>
                            <span className="sr-only">Drift bar</span>
                          </th>
                        )}
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {(["fixedIncome", "equity", "alternative"] as PimAssetClass[]).map((ac) => {
                    const classRows = positionsByClass[ac];
                    if (!classRows.length) return null;
                    const classValue = classRows.reduce((t, r) => t + r.valueCad, 0);
                    const classPct = totalValueCadSummary > 0 ? classValue / totalValueCadSummary : 0;
                    const classTarget = classRows.reduce((t, r) => t + r.modelPct, 0);
                    return (
                      <React.Fragment key={ac}>
                        {/* Sleeve divider row: name · count · value · live vs target */}
                        <tr>
                          <td colSpan={posColCount} className={`!h-auto border-l-[3px] py-1.5 pl-3 text-[11px] ${POS_CLASS_COLORS[ac].header} ${POS_CLASS_COLORS[ac].border}`}>
                            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                              <span className="text-[12px] font-semibold">{POS_CLASS_LABELS[ac]}</span>
                              <span>{classRows.length} holding{classRows.length === 1 ? "" : "s"}</span>
                              {showUnitsCols && <span className="font-mono">C${fmtN0(classValue)}</span>}
                              {hasPositions && (
                                <span><span className="font-mono">{fmtPct2(classPct)}</span> vs <span className="font-mono">{fmtPct2(classTarget)}</span> target</span>
                              )}
                            </span>
                          </td>
                        </tr>
                        {classRows.map((row) => {
                          const dTargetV = dPos[row.assetClass]?.target.get(row.symbol) ?? null;
                          const dCurrentV = dPos[row.assetClass]?.current.get(row.symbol) ?? null;
                          // Drift is the difference between the two numbers ON SCREEN,
                          // not a separately-rounded float — otherwise the row can show
                          // 1.82% / 1.85% next to a drift of +0.02%.
                          const dDriftV =
                            row.units > 0 && dCurrentV != null && dTargetV != null ? dCurrentV - dTargetV : null;
                          const flat = dDriftV == null || sameAtDisplay(dCurrentV, dTargetV);
                          const overTolerance = row.units > 0 && Math.abs(row.driftPct) >= DRIFT_TOLERANCE;
                          const editPos = editMode ? editPositions.find((p) => p.symbol === row.symbol) : undefined;
                          return (
                            <tr key={row.symbol}>
                              <td className="pl-3.5">
                                <span className="font-mono font-medium text-ink">{displayTicker(row.symbol)}</span>
                                {row.currency === "USD" && <span className="ml-1.5 text-[11px] text-ink-3">USD</span>}
                                {row.name && (
                                  // Wraps rather than truncates: a 220px
                                  // no-break name set the column's minimum
                                  // width and pushed the table sideways.
                                  <span className="ml-2 break-words text-[12px] text-ink-3" title={row.name}>{row.name}</span>
                                )}
                                {row.isOrphan && (
                                  <span
                                    className="ml-2 text-[11px] text-warn"
                                    title="Held in the book but NOT a holding in this model. It has no target weight, and until it is added to the model it will not be rebalanced or attributed. Add it via Buy / Sell or the Models tab."
                                  >
                                    not in model
                                  </span>
                                )}
                              </td>
                              {editMode && (
                                <td className="n">
                                  <input
                                    type="number"
                                    value={editWeights[row.symbol] ?? ""}
                                    onChange={(e) => {
                                      const v = e.target.value;
                                      setEditWeights((prev) => ({ ...prev, [row.symbol]: v }));
                                    }}
                                    className={`${INPUT} w-20 text-right font-mono`}
                                    step="0.01"
                                    placeholder="%"
                                    aria-label={`${displayTicker(row.symbol)} live weight %`}
                                  />
                                </td>
                              )}
                              {showUnitsCols && (
                                <td className="n text-ink-3">{row.units > 0 ? row.units.toLocaleString("en-CA", { maximumFractionDigits: 4 }) : <span className="text-ink-faint">—</span>}</td>
                              )}
                              <td className="n">{row.price > 0 ? row.price.toFixed(2) : <span className="text-ink-faint">—</span>}</td>
                              {showUnitsCols && (
                                <td className="n">{row.valueCad > 0 ? fmtN0(row.valueCad) : <span className="text-ink-faint">—</span>}</td>
                              )}
                              {showAcb && (
                                <td className="n text-ink-2">
                                  {editMode ? (
                                    <span className="inline-flex flex-col items-end gap-0.5 py-1">
                                      <input
                                        type="number"
                                        value={editPos?.costBasis || ""}
                                        onChange={(e) => {
                                          const val = parseFloat(e.target.value) || 0;
                                          setEditPositions((prev) =>
                                            prev.map((p) => p.symbol === row.symbol ? { ...p, costBasis: val } : p)
                                          );
                                        }}
                                        className={`${INPUT} w-24 text-right font-mono`}
                                        step="0.01"
                                        placeholder="C$ / unit"
                                      />
                                    </span>
                                  ) : (
                                    row.costValueCad > 0 ? fmtN0(row.costValueCad) : <span className="text-ink-faint">—</span>
                                  )}
                                </td>
                              )}
                              {showUnitsCols && (() => {
                                const gainCad = row.valueCad - row.costValueCad;
                                return (
                                  <td className={`n ${row.units > 0 ? (gainCad >= 0 ? "text-pos" : "text-neg") : ""}`}>
                                    {row.units > 0 ? `${gainCad >= 0 ? "+" : "−"}${fmtN0(Math.abs(gainCad))}` : <span className="text-ink-faint">—</span>}
                                  </td>
                                );
                              })()}
                              {showGain && (
                                <td className={`n ${row.units > 0 ? (row.gainLoss >= 0 ? "text-pos" : "text-neg") : ""}`}>
                                  {row.units > 0 ? <span title={row.gainFromSia ? "Latest price vs our average cost in the SIA transaction log" : "Not in the SIA log for this mandate: measured from this book's own cost"}>{fmtGainLoss(row.gainLoss)}{!row.gainFromSia && siaGainRows ? <span className="text-ink-3">*</span> : null}</span> : <span className="text-ink-faint">—</span>}
                                </td>
                              )}
                              <td className="n text-ink-3">{fmtPct2(dTargetV)}</td>
                              {hasPositions && (
                                <>
                                  <td className="n">{row.units > 0 ? fmtPct2(dCurrentV) : <span className="text-ink-faint">—</span>}</td>
                                  <td className={`n ${flat ? "text-ink-3" : overTolerance ? "text-warn" : "text-ink-2"}`}>
                                    {dDriftV == null ? <span className="text-ink-faint">—</span> : `${dDriftV > 0 ? "+" : ""}${fmtPct2(dDriftV)}`}
                                  </td>
                                  {showBar && (
                                    <td>
                                      <DriftBar drift={dDriftV} scalePp={driftScalePp} warn={overTolerance} />
                                    </td>
                                  )}
                                </>
                              )}
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                  {/* Cash — display only. cashBalance is tracked in
                      pm:pim-positions and feeds total value + MER coverage;
                      this row surfaces it beside the holdings without adding an
                      edit affordance. */}
                  {hasPositions && (
                    <tr>
                      <td className="pl-3.5">
                        <span className="font-mono font-medium text-ink">Cash</span>
                        <span className="ml-2 text-[12px] text-ink-3">CAD</span>
                      </td>
                      {editMode && (
                        <td className="n font-mono text-ink-3" title="Cash = 100% minus the weights above">
                          {(() => {
                            // Live cash plus whatever the edits freed (or minus what they used).
                            const moved = Object.keys({ ...editWeightsStart.current, ...editWeights }).reduce(
                              (a, k) => a + (parseFloat(editWeightsStart.current[k] ?? "0") || 0) - (parseFloat(editWeights[k] ?? "0") || 0), 0);
                            return `${Math.max(0, cashPct * 100 + moved).toFixed(2)}%`;
                          })()}
                        </td>
                      )}
                      {showUnitsCols && <td className="n" />}
                      <td className="n" />
                      {showUnitsCols && <td className="n">{fmtN0(currentPositions?.cashBalance || 0)}</td>}
                      {showAcb && <td className="n" />}
                      {showUnitsCols && <td className="n" />}
                      {showGain && <td className="n" />}
                      <td className="n text-ink-3">{fmtPct2(cashTargetPct)}</td>
                      <td className="n">{fmtPct2(cashPct)}</td>
                      <td className={`n ${cashDriftPct != null && Math.abs(cashDriftPct) >= DRIFT_TOLERANCE ? "text-warn" : "text-ink-3"}`}>
                        {cashDriftPct == null ? "—" : `${cashDriftPct > 0 ? "+" : ""}${fmtPct2(cashDriftPct)}`}
                      </td>
                      {showBar && (
                        <td>
                          <DriftBar drift={cashDriftPct == null ? null : cashDriftPct * 100} scalePp={driftScalePp} warn={cashDriftPct != null && Math.abs(cashDriftPct) >= DRIFT_TOLERANCE} />
                        </td>
                      )}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex min-h-[32px] flex-wrap items-center gap-x-2 border-t border-line-soft px-3.5 py-1 text-[11.5px] text-ink-3">
            <span title="Gain = latest price against our average cost in the SIA transaction log. A star marks a position that is not in that log; its gain is measured from this book's own cost.">{siaGainRows ? `Gain from the ${siaGain?.label} SIA log${siaGain?.through ? ` (trades through ${siaGain.through})` : ""} · * not in the log · ` : "Gain from this book's cost (no SIA log for this mandate) · "}</span>
            <span>{heldCount} of {holdingRows.length} held{hasPositions && <> · {outsideTolerance} outside tolerance ({(DRIFT_TOLERANCE * 100).toFixed(1)}pp)</>}</span>
            {usdCadRate > 1 && (
              <span className="ml-auto font-mono">
                USD/CAD {usdCadRate.toFixed(4)}
                {prevCloseUsdCad > 1 && prevCloseUsdCad !== usdCadRate && <> · {prevCloseUsdCad.toFixed(4)} prev close</>}
              </span>
            )}
          </div>
        </section>

        </div>

        <aside className="order-first flex min-w-0 flex-col gap-3.5 xl:order-none">
      {/* ── Row 2 · one hairline strip (all CAD) ── */}
      {/* Cash is deliberately NOT a cell here — the book never holds a
          meaningful cash weight, and the sixth cell squeezed the others hard
          enough to truncate the Gain figure mid-number. The cash balance is
          still shown in full on its own row in the Positions table below. */}
      <StatStrip
        cols={2}
        items={[
          {
            label: "Today",
            value: todayReturn != null
              ? <span className={todayReturn >= 0 ? "text-pos" : "text-neg"}>{fmtGainLoss(todayReturn)}</span>
              : <span className="text-ink-faint">—</span>,
          },
          {
            label: "Last rebalanced",
            value: lastRebalancedLabel,
          },
          {
            label: "Gain",
            title: "Unrealized gain of the book's positions against their average cost (weights-only: no dollar figures).",
            value: totalGainPct != null
              ? <span className={totalGainPct >= 0 ? "text-pos" : "text-neg"}>{fmtGainLoss(totalGainPct)}</span>
              : <span className="text-ink-faint">—</span>,
          },
          {
            label: "Blended MER",
            title: "Weighted-average management expense ratio across the current positions. Updates live as weights drift. Cash and direct equities contribute 0%. Funds without an MER on the Dashboard are excluded from the denominator — check the coverage % if the number looks low.",
            value: (
              <span className="block whitespace-normal break-words">
                {blendedMerTile.blended != null ? `${blendedMerTile.blended.toFixed(2)}%` : <span className="text-ink-faint">—</span>}
                {blendedMerTile.coveragePct < 99.5 && (
                  <span className="ml-1.5 font-sans text-[11px] font-normal text-ink-3">{blendedMerTile.coveragePct.toFixed(0)}% covered</span>
                )}
              </span>
            ),
          },
        ]}
      />

      {/* ── Row 3 · Allocation — donut + target/live/drift, full width, top of
          the page so the current asset-class mix is the first thing read. ── */}
      {allocationBreakdown && (
        <AllocationPanel live={allocationBreakdown.live} target={allocationBreakdown.target} stacked />
      )}

          {!showRebalance && rebalancePanel}
        </aside>
      </div>

      {showRebalance && rebalancePanel}

      <FundPricesToConfirm state={pimPortfolioState} busy={loading || executingTrades || editMode || saving || showRebalance || showSettlement || settling || rebBusy}
        onChanged={async () => {
          await reloadPimPortfolioState();
          try {
            const j = (await fetch("/api/kv/pim-positions", { cache: "no-store" }).then((x) => x.json())) as { portfolios?: PimPortfolioPositions[] };
            if (Array.isArray(j.portfolios) && j.portfolios.length > 0) { positionsRef.current = j.portfolios; setPositions(j.portfolios); }
          } catch { /* Execute re-reads the saved positions before it writes */ }
        }} />

      {/* Recent trades: last settled transactions from the group's
              persisted log. Read-only — we don't store per-trade share counts,
              so execution price is shown instead of "+N sh". */}
          {settledTransactions.length > 0 && (() => {
            const recent = [...settledTransactions]
              .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
              .slice(0, 6);
            const lastRebDate = groupState.lastRebalance?.date;
            return (
              <CollapsibleSection
                prefKey="positioning.recentTrades"
                title="Recent trades"
                subtitle={lastRebDate
                  ? `since last rebalance · ${new Date(lastRebDate).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
                  : undefined}
              >
                <div className="stagger -mx-3.5 -my-2">
                  {recent.map((t, i) => (
                    <div
                      key={t.id}
                      style={{ "--i": Math.min(i, 8) } as React.CSSProperties}
                      className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 border-b border-line-soft px-3.5 py-2 text-[12.5px] last:border-b-0"
                    >
                      <span className="w-12 shrink-0 font-mono text-[11.5px] text-ink-3">
                        {new Date(t.date).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                      </span>
                      <span className={`w-9 shrink-0 font-medium ${t.direction === "sell" ? "text-neg" : "text-pos"}`}>
                        {t.direction === "sell" ? "Sell" : "Buy"}
                      </span>
                      <span className="min-w-0 break-words font-mono font-medium text-ink">{displayTicker(t.symbol)}</span>
                      {(t.type === "switch" || t.type === "rebalance") && (
                        <span className="min-w-0 break-words text-[11.5px] text-ink-3">{t.type}{t.pairedWith ? ` · ${displayTicker(t.pairedWith)}` : ""}</span>
                      )}
                      {t.provisional && <span className="text-[12px] font-medium text-warn">price to be confirmed</span>}
                      <span className="ml-auto shrink-0 font-mono text-ink-2">{t.price > 0 ? `@ ${t.price.toFixed(2)}` : "—"}</span>
                    </div>
                  ))}
                </div>
              </CollapsibleSection>
            );
          })()}


      {/* Settle pending mutual-fund trades — a full-width task panel (it was
          in the ~390px right stack, where seven columns could only scroll
          sideways). Every column, control and the persisted fold are kept. */}
      {showSettlement && pendingTrades.length > 0 && (
        <section className="panel animate-panel-in">
          <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
            <span className="t-mark bg-warn" aria-hidden />
            <button onClick={toggleSettleOpen} aria-expanded={settleOpen} className="inline-flex items-center gap-1.5 text-ink hover:text-ink-2">
              <AppIcon name={settleOpen ? "chevD" : "chevR"} size={13} className="text-ink-3" />
              <span className="t">Settle pending MF trades</span>
            </button>
            <span className="m min-w-0 break-words">{pendingTrades.length} pending · NAV auto-fetched from Barchart — verify and adjust</span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button onClick={handleFetchSettlementPrices} disabled={settlementLoading} className={BTN_SECONDARY}>
                <AppIcon name="refresh" size={13} className={settlementLoading ? "animate-spin" : ""} />
                {settlementLoading ? "Fetching…" : "Refresh NAV"}
              </button>
              <button
                onClick={handleSettlePending}
                disabled={settling || !pendingTrades.some((t) => parseFloat(settlementPrices[t.symbol] || "0") > 0)}
                className={BTN_PRIMARY}
              >
                {settling ? "Settling…" : "Settle all"}
              </button>
              <button onClick={() => { setShowSettlement(false); setSettlementPrices({}); }} className={BTN_SECONDARY}>Cancel</button>
            </div>
          </div>
          {settleOpen && (
            <div className="tbl-wrap min-w-0">
              <table data-nosort className="data-table">
                <thead>
                  <tr>
                    <th className="pl-3.5">Symbol</th>
                    <th>Profile</th>
                    <th>Direction</th>
                    <th className="n">Amount C$</th>
                    <th className="n">NAV</th>
                    <th className="n">Units</th>
                    <th>Trade date</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingTrades.map((t) => {
                    const nav = parseFloat(settlementPrices[t.symbol] || "0");
                    const units = nav > 0 && t.targetAmount ? t.targetAmount / nav : 0;
                    return (
                      <tr key={t.id}>
                        <td className="pl-3.5 font-mono font-medium">{displayTicker(t.symbol)}</td>
                        <td className="text-ink-2">{PROFILE_LABELS[(t.profile || activeProfile) as PimProfileType]}</td>
                        <td className={`text-[12px] font-medium ${t.direction === "sell" ? "text-neg" : "text-pos"}`}>{t.direction === "sell" ? "Sell" : "Buy"}</td>
                        <td className="n">{(t.targetAmount || 0).toFixed(2)}</td>
                        <td className="n">
                          <input type="number" step="0.0001" placeholder="NAV"
                            value={settlementPrices[t.symbol] || ""}
                            onChange={(e) => setSettlementPrices((p) => ({ ...p, [t.symbol]: e.target.value }))}
                            className={`${INPUT} w-24 text-right font-mono`} />
                        </td>
                        <td className="n font-medium">{units > 0 ? units.toFixed(4) : "—"}</td>
                        <td className="nw font-mono text-ink-3">{new Date(t.date).toLocaleDateString()}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Thesis owed — bought names still without a signed thesis. */}
      {thesisOwed.length > 0 && (
        <div className="animate-panel-in flex flex-wrap items-center gap-x-2 gap-y-1 rounded-card border border-warn-border bg-warn-soft px-3.5 py-2 text-[12px]">
          <AppIcon name="warn" size={14} className="shrink-0 text-warn" />
          <span className="shrink-0 font-medium text-warn">Thesis required</span>
          <span className="min-w-0 break-words text-ink-2">Bought — write the thesis or draft it with AI, then sign, so monitoring starts:</span>
          <span className="flex flex-wrap items-center gap-2">
            {thesisOwed.map((t) => (
              <Link key={t} href={`/stock/${encodeURIComponent(t)}#thesis-tile`} className="font-mono font-medium text-accent hover:underline">
                {displayTicker(t)}
              </Link>
            ))}
          </span>
          <button onClick={() => setThesisOwed([])} className="ml-auto text-[11.5px] text-ink-3 hover:text-ink" title="Hide this reminder (the Dashboard banner keeps tracking the gap)">Dismiss</button>
        </div>
      )}

      {/* What the last Buy / Sell run did. */}
      {tradeResult && (
        <div role="status" className={`animate-panel-in flex items-start gap-3 rounded-card border px-3.5 py-2.5 text-[12.5px] ${tradeResult.ok ? "border-line bg-surface" : "border-warn-border bg-warn-soft"}`}>
          <div className="flex min-w-0 flex-col gap-1">
            {tradeResult.lines.map((l, i) => (
              <p key={i} className={`min-w-0 break-words ${i === 0 ? "font-medium text-ink" : tradeResult.ok ? "text-ink-2" : "text-warn"}`}>{l}</p>
            ))}
          </div>
          <button onClick={() => setTradeResult(null)} className="ml-auto shrink-0 text-ink-3 hover:text-ink">Dismiss</button>
        </div>
      )}

      {/* Buy / Sell panel: a queue of tickets. Each sells any number of names
          and buys at most one with the proceeds, in the ticked models. Rules:
          app/lib/trade-ticket.ts. */}
      {showSwitch && (() => {
        const updateTrade = (id: string, patch: Partial<TradeTicket>) => {
          setTradeExecProgress("");
          setTrades((arr) => arr.map((t) => (t.id === id ? { ...t, ...patch } : t)));
        };
        const views = trades.map(resolveTicket);
        const clashes = checkQueue(views.map((v) => ({ ticket: v.ticket, excludedGroupIds: v.excludedGroupIds })), pimModels.groups.map((g) => g.id));
        const filled = views.filter((v) => !isBlankTicket(v.ticket));
        const ready = filled.length > 0 && filled.every((v) => v.check.ok) && Object.keys(clashes).length === 0;
        const busy = executingTrades;
        return (
        <section id="buy-sell-panel" className="panel animate-panel-in">
          <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
            <span className="t-mark bg-hub-portfolio" aria-hidden />
            <span className="t">Buy / Sell</span>
            <span className="m min-w-0 break-words">{filled.length === 0 ? "nothing queued" : `${filled.length} queued`}</span>
            <button onClick={() => setTrades((arr) => [...arr, newTrade()])} disabled={busy} className={`${BTN_SECONDARY} ml-auto`}>
              <AppIcon name="plus" size={13} /> Add another trade
            </button>
          </div>
          <datalist id="trade-buy-list">
            {stocks.filter((st) => st.bucket === "Watchlist").slice().sort((a, b) => a.ticker.localeCompare(b.ticker)).map((st) => (
              <option key={st.ticker} value={st.ticker}>{st.name && st.name !== st.ticker ? st.name : ""}</option>
            ))}
          </datalist>
          <div className="flex flex-col gap-3 p-3.5">
            {views.map((v, idx) => {
              const t = trades[idx];
              const patchSell = (i: number, p: Partial<TicketSell>) =>
                updateTrade(t.id, { sells: t.sells.map((x, k) => (k === i ? { ...x, ...p } : x)) });
              const sleeve = v.assetClass === "fixedIncome" ? "fixed income" : v.assetClass === "alternative" ? "alternatives" : "equity";
              const blank = isBlankTicket(v.ticket);
              // Units per book, all sales together.
              const books = new Map<string, { groupId: string; groupName: string; profile: string; proceeds: number; sold: string[]; units: number }>();
              for (const x of v.sells) {
                for (const row of planTrade({
                  sellSymbol: x.symbol, buySymbol: v.buy, sellPrice: parseFloat(x.price) || 0, buyPrice: parseFloat(t.buyPrice) || 0,
                  sellPercent: sellPct(x), usdCadRate, positions, models: pimModels, buyCurrency: v.currency,
                  affectedGroupIds: pimModels.groups.map((g) => g.id).filter((id) => !v.excludedGroupIds.includes(id)),
                }).rows) {
                  if (!(row.unitsToSell > 0)) continue;
                  // A Core name is not bought in the books that hold no Core.
                  if (v.check.intoCore && (row.profile === "alpha" || row.profile === "thematic")) continue;
                  const key = `${row.groupId}|${row.profile}`;
                  const b = books.get(key) ?? { groupId: row.groupId, groupName: row.groupName, profile: row.profile, proceeds: 0, sold: [], units: 0 };
                  b.proceeds += row.proceedsCad;
                  b.units += row.unitsToBuy;
                  b.sold.push(displayTicker(x.symbol));
                  books.set(key, b);
                }
              }
              return (
                <div key={t.id} className="rounded-card border border-line-soft bg-surface-2 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[12.5px] text-ink-3">Trade {idx + 1}</span>
                    {trades.length > 1 && (
                      <button onClick={() => setTrades((arr) => arr.filter((x) => x.id !== t.id))} disabled={busy}
                        className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-neg disabled:opacity-50">
                        <AppIcon name="x" size={12} /> Remove
                      </button>
                    )}
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    {/* Sell */}
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <span className="text-[12.5px] text-neg">Sell</span>
                      {t.sells.map((x, i) => {
                        const market = livePrices[x.symbol];
                        return (
                          <div key={i} className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <select value={x.symbol} disabled={busy} aria-label={`Name sold ${i + 1}`}
                                onChange={(e) => patchSell(i, { symbol: e.target.value, price: "", percent: "100" })}
                                className={`${INPUT} min-w-[150px] flex-1`}>
                                <option value="">{i === 0 ? "None (buy only)" : "Pick a holding"}</option>
                                {ticketSellCandidates.map((h) => (
                                  <option key={h.symbol} value={h.symbol}>
                                    {displayTicker(h.symbol)} · {h.name}
                                    {h.assetClass === "fixedIncome" ? " · fixed income" : h.assetClass === "alternative" ? " · alternative" : ""}
                                  </option>
                                ))}
                              </select>
                              <input type="number" step="0.01" placeholder="Price" value={x.price} disabled={busy || !x.symbol}
                                aria-label={`Sell price ${i + 1}`}
                                onChange={(e) => patchSell(i, { price: e.target.value })}
                                className={`${INPUT} w-24 font-mono`} />
                              <span className="relative">
                                <input type="number" step="1" min="1" max="100" value={x.percent} disabled={busy || !x.symbol}
                                  aria-label={`Percent of the position sold ${i + 1}`} title="Share of the position sold. 100 = all of it."
                                  onChange={(e) => patchSell(i, { percent: e.target.value })}
                                  className={`${INPUT} w-[74px] pr-6 font-mono`} />
                                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">%</span>
                              </span>
                              {t.sells.length > 1 && (
                                <button onClick={() => updateTrade(t.id, { sells: t.sells.filter((_, k) => k !== i) })} disabled={busy}
                                  aria-label={`Remove name sold ${i + 1}`} className="text-ink-3 hover:text-neg disabled:opacity-50">
                                  <AppIcon name="x" size={13} />
                                </button>
                              )}
                            </div>
                            {x.symbol && market > 0 && (
                              <p className="text-[12.5px] text-ink-3">Market <span className="font-mono">{market.toFixed(2)}</span> {tickerIsUsd(x.symbol, pimModels) ? "USD" : "CAD"}</p>
                            )}
                          </div>
                        );
                      })}
                      {t.sells.some((x) => x.symbol) && (
                        <button onClick={() => updateTrade(t.id, { sells: [...t.sells, blankSell()] })} disabled={busy}
                          className="inline-flex items-center gap-1 self-start text-[12.5px] font-medium text-accent hover:underline disabled:opacity-50">
                          <AppIcon name="plus" size={12} /> Sell another name
                        </button>
                      )}
                    </div>
                    {/* Buy */}
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <span className="text-[12.5px] text-pos">Buy{v.sells.length > 0 ? " with the proceeds" : ""}</span>
                      <div className="flex flex-wrap items-center gap-2">
                        <input type="text" list="trade-buy-list" value={t.buyTicker} disabled={busy} aria-label="Name bought"
                          placeholder="Any ticker or fund code" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                          onChange={(e) => updateTrade(t.id, {
                            buyTicker: e.target.value.toUpperCase().replace(/\s+/g, ""),
                            ...(e.target.value ? {} : { buyPrice: "" }),
                            // A different name starts again from the automatic choices.
                            buyCurrency: undefined, buyAssetClass: undefined, excludedGroupIds: undefined,
                          })}
                          className={`${INPUT} min-w-[150px] flex-1 font-mono`} />
                        <input type="number" step="0.01" placeholder={v.estimated ? v.ticket.buyPrice : isFundCode(v.buy) ? "NAV" : "Price"} value={t.buyPrice} disabled={busy || !t.buyTicker}
                          aria-label="Buy price"
                          onChange={(e) => updateTrade(t.id, { buyPrice: e.target.value })}
                          className={`${INPUT} w-24 font-mono`} />
                        {t.buyTicker && (
                          <select value={v.currency} disabled={busy} aria-label="Currency of the name bought"
                            onChange={(e) => updateTrade(t.id, { buyCurrency: e.target.value as "CAD" | "USD" })}
                            className={`${INPUT} w-[76px]`}>
                            <option value="CAD">CAD</option>
                            <option value="USD">USD</option>
                          </select>
                        )}
                      </div>
                      {v.info?.found && (
                        <p className="text-[12.5px] text-ink-2">
                          {v.info.name}
                          <span className="text-ink-3"> · {v.info.instrumentType === "etf" ? "ETF" : v.info.instrumentType === "mutual-fund" ? "Fund" : "Stock"}{v.sells.length > 0 ? ` · ${sleeve}` : ""}{v.info.onFile ? "" : " · new to the dashboard"}</span>
                        </p>
                      )}
                      {v.estimated && (
                        <p className="text-[12.5px] text-ink-2">Price to be confirmed: uses {v.ticket.buyPrice} for now, corrected once today&apos;s price is published. Type a price to fix it instead.</p>
                      )}
                      {t.buyTicker && isFundCode(v.buy) && (
                        <p className="text-[12.5px] font-medium text-warn">Check the currency: a fund code does not say which one it trades in.</p>
                      )}
                      {t.buyTicker && v.sells.length === 0 && (
                        <label className="flex items-center gap-2 text-[12.5px] text-ink-3">Sleeve
                          <select value={v.assetClass} disabled={busy} onChange={(e) => updateTrade(t.id, { buyAssetClass: e.target.value as PimAssetClass })} className={`${INPUT} min-w-0`}>
                            <option value="equity">Equity</option>
                            <option value="fixedIncome">Fixed income</option>
                            <option value="alternative">Alternative</option>
                          </select>
                        </label>
                      )}
                    </div>
                  </div>

                  {/* Models: which ones the trade applies to, and what it does to each. */}
                  {!blank && (
                    <div className="mt-3 overflow-hidden rounded-card border border-line-soft bg-surface">
                      <div className="tbl-wrap min-w-0">
                        <table data-nosort className="data-table">
                          <thead>
                            <tr>
                              <th className="pl-3">Apply to model</th>
                              <th>Sold <span className="font-normal">(% of {sleeve})</span></th>
                              {v.buy && <th>{displayTicker(v.buy)}</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {v.check.effects.map((e) => {
                              const on = e.included && e.applies;
                              const autoOff = t.excludedGroupIds === undefined && v.auto.includes(e.groupId);
                              return (
                                <tr key={e.groupId} className={on ? "" : "text-ink-3"}>
                                  <td className="pl-3">
                                    <label className={`inline-flex items-center gap-2 text-[12.5px] ${e.applies ? "cursor-pointer" : ""}`}>
                                      <input type="checkbox" checked={on} disabled={busy || !e.applies}
                                        onChange={(ev) => {
                                          const next = new Set(v.excludedGroupIds);
                                          if (ev.target.checked) next.delete(e.groupId); else next.add(e.groupId);
                                          updateTrade(t.id, { excludedGroupIds: [...next] });
                                        }}
                                        className="h-4 w-4 rounded border-line accent-accent" />
                                      {e.name}
                                    </label>
                                  </td>
                                  {!on ? (
                                    <td colSpan={v.buy ? 2 : 1} className="text-[12.5px]">
                                      {!e.applies ? "Does not hold what is being sold"
                                        : autoOff ? (e.groupId === NO_US_SITUS_GROUP_ID && isUsSitusTicker(v.buy) ? `Left as is: ${displayTicker(v.buy)} is US-listed` : `Left as is: ${displayTicker(v.buy)} is marked not eligible`)
                                        : "Left as is"}
                                    </td>
                                  ) : (
                                    <>
                                      <td className="text-[12.5px]">
                                        {e.sells.length === 0 ? "—" : e.sells.map((x) => `${displayTicker(x.symbol)} ${fmtPct2(x.before)} → ${fmtPct2(x.after)}`).join(" · ")}
                                      </td>
                                      {v.buy && (
                                        <td className="text-[12.5px] font-medium">
                                          {e.buyAfter != null ? `${fmtPct2(e.buyBefore)} → ${fmtPct2(e.buyAfter)}` : v.sells.length === 0 ? "Added" : "Equal stock weight"}
                                        </td>
                                      )}
                                    </>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Positions: the weight that moves in each book. */}
                  {v.sells.length > 0 && books.size > 0 && (
                    <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px] text-ink-2">
                      <span className="text-ink-3">Weight moved in each book</span>
                      {[...books.values()].map((b) => {
                        // Share of the book, at the prices entered for what is sold.
                        // Left out when any name in the book has no price.
                        const bookNow = positions.find((pp) => pp.groupId === b.groupId && pp.profile === b.profile);
                        let bv = bookNow?.cashBalance || 0;
                        for (const x of bookNow?.positions ?? []) {
                          if (!(x.units > 0)) continue;
                          const entered = v.sells.find((y) => sameName(y.symbol, x.symbol));
                          const price = entered ? parseFloat(entered.price) || 0 : livePrices[x.symbol] || 0;
                          if (!(price > 0)) { bv = NaN; break; }
                          bv += x.units * price * (tickerIsUsd(x.symbol, pimModels) ? usdCadRate : 1);
                        }
                        const w = bv > 0 && b.proceeds > 0 ? fmtPct2(b.proceeds / bv) : "";
                        const part = b.sold.length < v.sells.length ? ` (${b.sold.join(", ")} only)` : "";
                        return <span key={`${b.groupId}-${b.profile}`}>{PROFILE_LABELS[b.profile as PimProfileType] ?? b.profile} <span className="font-mono">{w || "✓"}</span>{part}</span>;
                      })}
                    </div>
                  )}
                  {v.sells.length > 0 && books.size === 0 && v.check.errors.length === 0 && (
                    <p className="mt-2 text-[12.5px] font-medium text-warn">No position is held in the books of the ticked models, so only the model weights will change.</p>
                  )}

                  {!blank && [...v.check.errors, ...(clashes[t.id] ? [clashes[t.id]] : [])].map((e) => (
                    <p key={e} className={`mt-2 text-[12.5px] font-medium ${/^(Checking|Enter) /.test(e) ? "text-ink-3" : "text-neg"}`}>{e}</p>
                  ))}
                  {!blank && v.check.warnings.map((w) => <p key={w} className="mt-2 text-[12.5px] font-medium text-warn">{w}</p>)}
                </div>
              );
            })}
          </div>
          <div className="flex min-h-[32px] flex-wrap items-center gap-2 border-t border-line-soft px-3.5 py-2">
            <button onClick={() => void executeAllTrades()} disabled={!ready || busy} className={BTN_PRIMARY}>
              {busy ? "Recording…" : filled.length > 1 ? `Execute all (${filled.length})` : "Execute"}
            </button>
            <button onClick={() => { setShowSwitch(false); setTrades([newTrade()]); setTradeExecProgress(""); }} disabled={busy} className={BTN_SECONDARY}>Cancel</button>
            <span className="text-[12.5px] text-ink-3">Recorded as of today</span>
            {tradeExecProgress && <span className="min-w-0 break-words text-[12.5px] text-warn">{tradeExecProgress}</span>}
          </div>
          <div className="border-t border-line-soft px-3.5 py-2">
            <Explain prefKey="explain.positioning.buySell" label="How Buy / Sell works">
              Each trade sells one or more names and can buy one name with the proceeds. A fund or ETF bought this way takes over the
              combined model weight of the funds sold, in the same bucket (Core or Managed Alpha) or sleeve, and only in models that held
              them. A stock takes the equal stock weight in every ticked model. Positions are sized from the sale proceeds at the prices you enter.
              When the fund bought is already a Core holding, the weight moves from Managed Alpha to Core and the bucket targets move with
              it; the Alpha and Managed Alpha books then spread the proceeds over the names they still hold.
              A fund&apos;s price can be left blank: the latest one is used and corrected once the trade day&apos;s price is published.
              Selling less than 100% moves that share of the weight. With nothing bought, the proceeds stay in cash and the model weight
              goes to the Core ETFs (or to the other holdings in that fixed income or alternatives sleeve). An unticked model is left
              exactly as it is. The bought name is also marked not eligible for the models left unticked.
            </Explain>
          </div>
        </section>
        );
      })()}

      {/* Suggested trades: compact row derived from live drift. "Review &
          execute all" opens the Rebalance panel's execution mode — no
          rebalance math or execution path is changed, this is a shortcut. */}
      {hasPositions && !editMode && (() => {
        const suggestions = sortedRows
          .filter((r) => r.units > 0 && r.modelPct > 0)
          .map((r) => ({ symbol: r.symbol, adj: -r.driftPct })) // adj>0 = add, adj<0 = trim
          .filter((s) => Math.abs(s.adj) >= 0.0005)
          .sort((a, b) => Math.abs(b.adj) - Math.abs(a.adj))
          .slice(0, 6);
        if (suggestions.length === 0) return null;
        return (
          <section className="panel animate-panel-in">
            <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
              <span className="t-mark bg-warn" aria-hidden />
              <span className="t">Suggested trades</span>
              <span className="m min-w-0 break-words">to reach the {PROFILE_LABELS[activeProfile]} target</span>
              <button onClick={() => setShowRebalance(true)} className={`${BTN_SECONDARY} ml-auto`}>
                Review &amp; execute all <AppIcon name="arrowR" size={13} />
              </button>
            </div>
            <div className="stagger flex flex-wrap items-center gap-2 px-3.5 py-2.5">
              {suggestions.map((s, i) => {
                const isTrim = s.adj < 0;
                return (
                  <div key={s.symbol} style={{ "--i": Math.min(i, 8) } as React.CSSProperties} className="inline-flex h-7 items-center gap-2 rounded-control border border-line bg-surface px-2.5 text-[12.5px]">
                    <span className={`font-medium ${isTrim ? "text-warn" : "text-pos"}`}>{isTrim ? "Trim" : "Add"}</span>
                    <span className="font-mono font-medium text-ink">{displayTicker(s.symbol)}</span>
                    <span className={`font-mono ${isTrim ? "text-warn" : "text-pos"}`}>
                      {s.adj > 0 ? "+" : ""}{(s.adj * 100).toFixed(1)}%
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* Model names this book has no units for (e.g. Thematic funds in Alpha) */}
      {hasPositions && !editMode && (fillPlan.rows.length > 0 || fillPlan.missingPrices.length > 0) && (
        <section className="panel animate-panel-in">
          <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
            <span className="t-mark bg-hub-portfolio" aria-hidden />
            <span className="t">{fillPlan.rows.length + fillPlan.missingPrices.length} model name{fillPlan.rows.length + fillPlan.missingPrices.length === 1 ? "" : "s"} with no units in {PROFILE_LABELS[activeProfile]}</span>
            <span className="m min-w-0 break-words">they book no return until they have units</span>
            {fillPlan.rows.length > 0 && (
              <button onClick={applyFill} disabled={filling} className={`${BTN_PRIMARY} ml-auto`}>
                {filling ? "Adding…" : `Add ${fillPlan.rows.length} at model weight`}
              </button>
            )}
          </div>
          <div className="px-3.5 py-2 text-[12.5px] text-ink-3">
            Each is added at its model weight of the enlarged book; every existing position keeps its exact units and cost, and the new ones start flat at today&apos;s price. Returns are tracked from the next close.
          </div>
          {fillPlan.rows.length > 0 && (
            <div className="tbl-wrap min-w-0">
              <table data-nosort className="data-table">
                <thead>
                  <tr><th className="pl-3.5">Name</th><th className="n">Model weight</th><th className="n">Price C$</th></tr>
                </thead>
                <tbody>
                  {fillPlan.rows.map((r) => (
                    <tr key={r.symbol}>
                      <td className="pl-3.5"><span className="font-mono">{displayTicker(r.symbol)}</span> <span className="text-ink-3">{r.name}</span></td>
                      <td className="n">{fmtPct2(r.targetWeight)}</td>
                      <td className="n">{r.priceCad.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {fillPlan.missingPrices.length > 0 && (
            <div className="px-3.5 pb-2.5 text-[12px] text-warn">No live price yet for {fillPlan.missingPrices.join(", ")} — refresh prices to include {fillPlan.missingPrices.length === 1 ? "it" : "them"}.</div>
          )}
        </section>
      )}

      {/* No positions prompt */}
      {!hasPositions && !editMode && (
        <section className="panel animate-panel-in">
          <EmptyState
            glyph={<AppIcon name="pie" size={18} />}
            title="No position data entered yet"
            body="Enter your current holdings (units and cost basis) to see current weights, drift, and rebalance actions."
            action={<button onClick={startEdit} className={BTN_PRIMARY}>Enter positions</button>}
          />

          {/* ── Build from a sibling profile ────────────────────────────────
              A profile with target weights but no units books no return at
              all. Its book is not a different portfolio, only a different
              asset mix over the same money, so a sibling's market value is
              the right size to build it at. Shown as a plan first — this
              writes real positions. */}
          {seedPlan.rows.length > 0 && (
            <div className="border-t border-line-soft">
              <div className="panel-h flex-wrap gap-y-1.5 py-1.5">
                <span className="t-mark bg-hub-portfolio" aria-hidden />
                <span className="t">Build {PROFILE_LABELS[activeProfile]} from</span>
                <select
                  value={seedFrom}
                  onChange={(e) => setSeedFrom(e.target.value as PimProfileType)}
                  className={`${INPUT} min-w-0 max-w-full`}
                >
                  {(["balanced", "growth", "allEquity"] as PimProfileType[])
                    .filter((p) => p !== activeProfile && profileMarketValue(p) > 0)
                    .map((p) => (
                      <option key={p} value={p}>
                        {PROFILE_LABELS[p]}
                      </option>
                    ))}
                </select>
                <select
                  value={seedBasis}
                  onChange={(e) => setSeedBasis(e.target.value as "live" | "model")}
                  className={`${INPUT} min-w-0 max-w-full`}
                >
                  <option value="live">at its current weights (Positioning)</option>
                  <option value="model">at the model target weights</option>
                </select>
                <span className="m min-w-0 break-words">
                  {seedBasis === "live"
                    ? `each name keeps its weight in ${PROFILE_LABELS[seedFrom]} today (within its asset class, scaled to this profile's mix); names ${PROFILE_LABELS[seedFrom]} doesn't hold take their model share`
                    : "at this profile's own target weights"}
                </span>
                <button
                  onClick={applySeed}
                  disabled={seeding}
                  className={`${BTN_PRIMARY} ml-auto`}
                >
                  {seeding ? "Creating…" : `Create ${seedPlan.rows.length} positions`}
                </button>
              </div>

              <div className="tbl-wrap min-w-0">
                <table data-nosort className="data-table">
                  <thead>
                    <tr>
                      <th className="pl-3.5">Holding</th>
                      <th className="n">Target wt</th>
                      <th className="n">Price C$</th>
                    </tr>
                  </thead>
                  <tbody>
                    {seedPlan.rows.map((r) => (
                      <tr key={r.symbol}>
                        <td className="pl-3.5 font-mono font-medium text-ink">{displayTicker(r.symbol)}</td>
                        <td className="n font-medium text-ink">{fmtPct2(r.targetWeight)}</td>
                        <td className="n text-ink-2">{fmtCurrency(r.priceCad)}</td>
                      </tr>
                    ))}
                    <tr className="bg-surface-2">
                      <td className="pl-3.5 text-[11.5px] text-ink-3">Invested</td>
                      <td className="n font-medium">{fmtPct2(seedPlan.rows.reduce((t, r) => t + r.targetWeight, 0))}</td>
                      <td className="n font-sans text-[11.5px] text-ink-3">
                        + {fmtPct2(profileWeights?.cash ?? 0)} cash
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col gap-1 border-t border-line-soft px-3.5 py-2 text-[11.5px] text-ink-3">
                {seedPlan.missingPrices.length > 0 && (
                  <p className="font-medium text-warn">
                    No live price for {seedPlan.missingPrices.join(", ")} — these are left out. Refresh
                    prices first, or enter them by hand afterwards.
                  </p>
                )}
                <p>
                  Cost basis is set to today&apos;s price, so the profile starts flat rather than
                  inheriting a gain it never earned.
                </p>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
