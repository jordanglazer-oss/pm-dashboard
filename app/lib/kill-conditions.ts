/**
 * Kill conditions — pre-registered, machine-checkable exit criteria per
 * holding. The structured half of the thesis-discipline build (preview-only).
 *
 * Design rules:
 *   - Conditions are chosen from a fixed template set so every one of them is
 *     DETERMINISTICALLY checkable from data the app already stores. No LLM in
 *     the loop; zero tokens until a trip needs a written thesis check.
 *   - Evaluation is pure and read-only: signals in, statuses out. Persistence
 *     of trip timestamps happens in the caller (read-merge-write on
 *     pm:position-theses), never here.
 *   - A condition the data can't currently answer reports "unknown", never a
 *     silent OK — an unwatchable kill condition is a false sense of safety.
 *   - `custom` conditions are prose; once an AI web-search verification has
 *     run (app/lib/custom-condition-check — post-earnings / weekly / on
 *     demand) they report that persisted verdict and join the automated trip
 *     counts. Unverified customs remain "manual" reminders.
 *
 * Related stores (all pre-existing):
 *   pm:position-theses  — extended with { killConditions, underwrittenAt, ... }
 *   pm:score-history    — feeds score_floor / score_decay
 *   pm:analyst-snapshots — feeds revisions
 *   pm:stocks            — feeds risk_alert / ma200 (riskAlert, price,
 *                          twoHundredDayAvg via technicals) and every
 *                          `technical` condition (the cached technicals blob)
 */

import type { TechnicalIndicators } from "./technicals";

export type KillConditionKind =
  | "metric" // a REPORTED company figure (from the ingested FactSet Metrics Recap) vs a threshold — the pillar guard
  | "sia_floor" // SIA relative-strength percentile must stay ≥ threshold (position in the market)
  | "equate_rank" // RBC Equate composite rank must stay ≤ threshold (position in its universe)
  | "marketedge" // MarketEdge opinion must not read Avoid (technical position)
  | "score_floor" // composite score must stay ≥ threshold
  | "score_decay" // composite must not fall by ≥ threshold points over ~45d
  | "revisions" // net FY+1 revisions (revUp − revDown) must stay > threshold
  | "risk_alert" // no CRITICAL technical risk alert on the name
  | "ma200" // price must hold above the 200-day average (the automatic baseline)
  | "technical" // any registered technical read vs a threshold (see TECHNICAL_METRICS)
  | "custom"; // prose-only, AI-verified against filings after each report

/**
 * A `metric` condition's spec: WHICH reported line, read HOW, against WHAT.
 *
 * Resolved deterministically by app/lib/metric-resolver against the newest
 * FactSet "Metrics Recap" alert on file for the name (pm:street-takeaways,
 * kind "metrics"): `results[]` rows (actual / consensus / YoY per line) and
 * `guidanceLines[]` (value per period + metric). The match is a normalised
 * substring on the line's label, so "Data Center revenue" finds "Data Center
 * revenue" and "Data center rev." alike. No LLM in the loop — the figure is
 * whatever the recap printed, with its date.
 */
export type MetricSpec = {
  /** Human label, e.g. "Data Center revenue YoY growth". */
  label: string;
  /** Where the figure comes from. */
  source: "results" | "guidance";
  /** Label (results) or metric name (guidance) to match, case-insensitive substring. */
  match: string;
  /** results only: read the reported level (`actual`) or the YoY change (`yoy`). Default `actual`. */
  field?: "actual" | "yoy";
  /** guidance only: restrict to a period label substring (e.g. "FY", "Q3"). */
  period?: string;
  comparator: ">=" | "<=";
  threshold: number;
  /** Display unit hint: "%" | "$" | "x" | "" . */
  unit?: string;
};

/**
 * A `technical` condition's spec: WHICH registered technical read, against
 * WHAT threshold.
 *
 * Every entry in TECHNICAL_METRICS resolves to a single NUMBER off the name's
 * cached `technicals` blob (app/lib/technicals, refreshed by the nightly
 * technicals sweep), so a technical condition is checked by the same pure
 * evaluator as everything else — no LLM, no extra fetch. Reads that are
 * categorical upstream ("death cross", "below the cloud", "MACD bearish") are
 * expressed here as the numeric distance that defines them, so one comparator
 * covers the whole registry.
 *
 * To add a technical factor, add ONE row to TECHNICAL_METRICS. Nothing else
 * changes — the editor dropdown, the describe text, the checker and the
 * nightly sweep all read the registry.
 */
export type TechnicalMetricId =
  | "price_vs_sma200"
  | "price_vs_sma50"
  | "sma50_vs_sma200"
  | "rsi14"
  | "weekly_rsi"
  | "macd_histogram"
  | "weekly_macd_histogram"
  | "ichimoku_cloud"
  | "week52_position"
  | "drawdown_from_ath"
  | "price_change_20d";

export type TechnicalSpec = {
  metric: TechnicalMetricId;
  comparator: ">=" | "<=";
  threshold: number;
};

/** The slice of the cached technicals blob the registry reads. Partial, so a
 *  blob cached before an indicator existed degrades to "unknown" rather than
 *  to a fabricated OK. */
export type TechnicalInput = Partial<TechnicalIndicators>;

export type TechnicalMetricDef = {
  id: TechnicalMetricId;
  /** Shown in the editor dropdown and in every reading. */
  label: string;
  unit: "%" | "";
  /** Decimal places for the reading. */
  dp: number;
  defaultComparator: ">=" | "<=";
  defaultThreshold: number;
  /** One line on what the number means, shown under the picker. */
  hint: string;
  /** Pure read off the signals. null = the data cannot answer today. */
  read: (s: KillSignals) => number | null;
};

const numOrNull = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);

/** Price for the technical reads: the live quote, else the close the cached
 *  indicators were computed from. */
const techPrice = (s: KillSignals): number | null =>
  numOrNull(s.price) ?? numOrNull(s.technicals?.currentPrice);

const pctVs = (price: number | null, level: number | null): number | null =>
  price == null || level == null || level <= 0 ? null : ((price - level) / level) * 100;

export const TECHNICAL_METRICS: TechnicalMetricDef[] = [
  {
    id: "price_vs_sma200",
    label: "Price vs 200DMA",
    unit: "%",
    dp: 1,
    defaultComparator: ">=",
    defaultThreshold: 0,
    hint: "0 = at the 200-day average. Use a negative floor (e.g. -5) to allow a brush below it.",
    read: (s) => pctVs(techPrice(s), numOrNull(s.technicals?.sma200) ?? numOrNull(s.ma200)),
  },
  {
    id: "price_vs_sma50",
    label: "Price vs 50DMA",
    unit: "%",
    dp: 1,
    defaultComparator: ">=",
    defaultThreshold: 0,
    hint: "0 = at the 50-day average.",
    read: (s) => pctVs(techPrice(s), numOrNull(s.technicals?.sma50)),
  },
  {
    id: "sma50_vs_sma200",
    label: "50DMA vs 200DMA",
    unit: "%",
    dp: 1,
    defaultComparator: ">=",
    defaultThreshold: 0,
    hint: "Below 0 is a death cross — the 50-day has crossed under the 200-day.",
    read: (s) => pctVs(numOrNull(s.technicals?.sma50), numOrNull(s.technicals?.sma200)),
  },
  {
    id: "rsi14",
    label: "RSI(14)",
    unit: "",
    dp: 0,
    defaultComparator: ">=",
    defaultThreshold: 30,
    hint: "Daily RSI. A floor of 30 trips on a washed-out tape; 40 is a tighter trend guard.",
    read: (s) => numOrNull(s.technicals?.rsi14),
  },
  {
    id: "weekly_rsi",
    label: "Weekly RSI(14)",
    unit: "",
    dp: 0,
    defaultComparator: ">=",
    defaultThreshold: 40,
    hint: "RSI on weekly closes — slower, with fewer false trips than the daily.",
    read: (s) => numOrNull(s.technicals?.weeklyRsi),
  },
  {
    id: "macd_histogram",
    label: "MACD histogram",
    unit: "",
    dp: 2,
    defaultComparator: ">=",
    defaultThreshold: 0,
    hint: "Below 0 means MACD sits under its signal line (bearish crossover).",
    read: (s) => numOrNull(s.technicals?.macdHistogram),
  },
  {
    id: "weekly_macd_histogram",
    label: "Weekly MACD histogram",
    unit: "",
    dp: 2,
    defaultComparator: ">=",
    defaultThreshold: 0,
    hint: "The same read on weekly closes — the higher-timeframe trend.",
    read: (s) => numOrNull(s.technicals?.weeklyMacd?.histogram),
  },
  {
    id: "ichimoku_cloud",
    label: "Price vs Ichimoku cloud",
    unit: "%",
    dp: 1,
    defaultComparator: ">=",
    defaultThreshold: 0,
    hint: "Distance to the nearest cloud edge. 0 = inside the cloud, negative = below it.",
    read: (s) => numOrNull(s.technicals?.distanceFromCloudEdge?.pct),
  },
  {
    id: "week52_position",
    label: "Position in 52-week range",
    unit: "%",
    dp: 0,
    defaultComparator: ">=",
    defaultThreshold: 20,
    hint: "0 = at the 52-week low, 100 = at the high.",
    read: (s) => {
      const v = numOrNull(s.technicals?.week52Position);
      return v == null ? null : v * 100;
    },
  },
  {
    id: "drawdown_from_ath",
    label: "Drawdown from all-time high",
    unit: "%",
    dp: 1,
    defaultComparator: ">=",
    defaultThreshold: -35,
    hint: "Always 0 or negative. A floor of -35 trips once the name is more than 35% off its high.",
    read: (s) => numOrNull(s.technicals?.distanceFromATH?.pct),
  },
  {
    id: "price_change_20d",
    label: "20-day price change",
    unit: "%",
    dp: 1,
    defaultComparator: ">=",
    defaultThreshold: -20,
    hint: "Momentum over the last month of sessions.",
    read: (s) => numOrNull(s.technicals?.priceChange20d),
  },
];

export const technicalDef = (id: TechnicalMetricId | undefined): TechnicalMetricDef | undefined =>
  TECHNICAL_METRICS.find((m) => m.id === id);

/** A thesis pillar — one of the 2-4 things the case actually rests on. Every
 *  condition should guard exactly one pillar (`pillarId`). */
/** PM-signed status of a long-term pillar (Phase 2 thesis structure). Changes
 *  only on sustained evidence or a structural event, and only when the PM
 *  saves it — never set by a model. Distinct from the AI review's per-review
 *  reading (confirmed / contested / broken in app/lib/thesis-review). */
export type PillarStance = "intact" | "watch" | "broken";

export const PILLAR_STANCE_LABEL: Record<PillarStance, string> = {
  intact: "Intact",
  watch: "Watch",
  broken: "Broken",
};

/** A company-reported line that evidences a pillar, read as a TREND across
 *  every FactSet Metrics Recap on file (app/lib/metric-resolver pillarTrends).
 *  Same label matching as a `metric` condition; no threshold — it is evidence
 *  to read, not a trip wire. */
export type PillarMeasure = {
  /** Human label, e.g. "Data Center revenue growth". */
  label: string;
  source: "results" | "guidance";
  /** Printed line label (results) or metric name (guidance), substring match. */
  match: string;
  /** results only: reported level or the YoY change. Default `actual`. */
  field?: "actual" | "yoy";
};

export type ThesisPillar = {
  id: string;
  /** 2-5 words, e.g. "Data-center demand", "Margin structure". */
  title: string;
  /** One falsifiable sentence — the belief, with the figure it rests on. */
  claim: string;
  /** Optional (Phase 2): the reported lines to read as this pillar's evidence. */
  measures?: PillarMeasure[];
  /** Optional (Phase 2): the PM's signed status. Unset = not yet assessed. */
  status?: PillarStance;
  /** YYYY-MM-DD the status last changed — stamped server-side on save. */
  statusSince?: string;
  /** Why the status is what it is, with the evidence it rests on. */
  statusNote?: string;
  /** Who wrote the status: "ai" = proposed by Draft with AI / a review and
   *  signed unchanged by the PM; "pm" = the PM set or changed it. */
  statusBy?: "ai" | "pm";
};

/** A theme the company belongs to and its place in it (Phase 2), e.g.
 *  { name: "AI data-centre buildout", role: "Supplies optical interconnects
 *  to hyperscalers", exposure: "~60% of revenue" }. Drafted by AI, signed by
 *  the PM with the thesis; the later theme watchers group holdings by `name`. */
export type ThesisTheme = { name: string; role: string; exposure?: string };

export type KillCondition = {
  id: string;
  kind: KillConditionKind;
  /** Numeric threshold where the kind takes one (score_floor: min score;
   *  score_decay: max drop in points; revisions: min net revisions, usually 0
   *  or a negative floor like -3). Ignored for risk_alert / ma200 / custom. */
  threshold?: number;
  /** Prose for custom conditions; optional annotation on the others. */
  note?: string;
  /** Which leg of the thesis this condition guards, in 2-4 words (e.g.
   *  "Cloud growth", "Search resilience", "Capex → profit"). Set on custom
   *  conditions so a card shows WHAT each breaker is protecting, not just the
   *  metric — a list of raw metrics reads as trivia detached from the thesis. */
  theme?: string;
  /** The pillar this condition guards (ThesisPillar.id). */
  pillarId?: string;
  /** `metric` kind only — the reported-figure spec. */
  metric?: MetricSpec;
  /** `technical` kind only — which registered technical read, vs what. */
  technical?: TechnicalSpec;
  /** ISO date this condition was registered — pre-registration timestamp. */
  addedAt: string;
  /** Set by the caller when a check transitions OK → TRIPPED; cleared when it
   *  recovers. Persisted so "TRIPPED Jul 24" survives reloads. */
  trippedAt?: string | null;
  /** Latest AI verification of a CUSTOM condition (web-search-backed Sonnet
   *  call — app/lib/custom-condition-check). Written by the nightly chain
   *  (post-earnings / weekly staleness) and the tile's "verify now" button.
   *  When present, the custom condition reports this verdict instead of
   *  "manual", so trips flow into alerts/digest like any template kind. */
  aiCheck?: {
    status: "ok" | "tripped" | "unclear";
    /** Short current-fact reading, e.g. "Q2 RPO $470B, up QoQ (reported Jul 29)". */
    reading: string;
    checkedAt: string; // ISO timestamp
    /** One-line source note, e.g. "Alphabet Q2 2026 10-Q". */
    evidence?: string;
    /** True when "unclear" is because the company does NOT DISCLOSE the metric
     *  at that granularity — a permanently unverifiable condition, as opposed
     *  to a quarter that simply has not been reported yet. */
    undisclosed?: boolean;
    /** A checkable replacement written against a metric the company DOES
     *  report. Proposed only — applying it is a deliberate click, because a
     *  silently rewritten condition is no longer the one the PM signed. */
    suggestedNote?: string;
  };
  /** Set when a suggestion was applied: the wording this condition replaced.
   *  Keeps the pre-registration audit trail honest about what changed. */
  rewrittenFrom?: string;
  /** ISO date the rewrite was accepted. */
  rewrittenAt?: string;
};

/** "info" = the condition's trigger is met but it is INFORMATIONAL for this
 *  holding — it is shown, never counted as a trip and never alerted. Today
 *  that is the 200-day breaker on any HELD name (a long-run hold is sold
 *  on a broken thesis, not on trend). */
export type KillStatus = "ok" | "tripped" | "unknown" | "manual" | "info";

export type KillCheck = {
  condition: KillCondition;
  status: KillStatus;
  /** Human-readable current reading, e.g. "now 62" or "▼ net −6 (8 down / 2 up)". */
  reading: string;
};

/** Everything the evaluator may consult. All optional — missing data yields
 *  "unknown" for the conditions that need it, never a fabricated OK. */
export type KillSignals = {
  /** Latest adjusted composite (the ~41-pt scale, e.g. 22.4/40). */
  score?: number | null;
  /** Composite change over the thesis-health lookback (~45d). */
  scoreDelta45d?: number | null;
  /** revUp − revDown from the latest analyst snapshot. */
  netRevisions?: number | null;
  /** Counts behind netRevisions, for the reading string. */
  revUp?: number | null;
  revDown?: number | null;
  /** Current risk alert level string (e.g. "CRITICAL", "WARNING"). */
  riskLevel?: string | null;
  /** Latest price and 200-day average. */
  price?: number | null;
  ma200?: number | null;
  /** The name's cached technicals blob — the source for every `technical`
   *  condition. Undefined/null yields "unknown" for those, never an OK. */
  technicals?: TechnicalInput | null;
  // ── Server-resolved extras (app/lib/metric-resolver) ──
  /** Reading per `metric` condition id, resolved from the ingested recap. null = no matching line. */
  metricReadings?: Record<string, MetricReading | null>;
  /** SIA relative-strength percentile (0-100) from pm:sia-history, and SMAX 0-10 off the stock row. */
  siaPercentile?: number | null;
  siaSmax?: number | null;
  /** RBC Equate composite rank (1 = best) from the Research Equate list, null when not in the top decile list. */
  equateRank?: number | null;
  /** MarketEdge opinion + power rating off the stock row. */
  marketEdgeOpinion?: "long" | "neutral" | "avoid" | null;
  marketEdgePower?: number | null;
};

/** What the resolver found for one `metric` condition. */
export type MetricReading = {
  /** Parsed numeric value in the condition's unit (percent for yoy / margin lines). */
  value: number;
  /** The line as printed, e.g. "$41.1B vs consensus $40.9B (+73% YoY)". */
  display: string;
  /** Alert date (YYYY-MM-DD) and event, e.g. "Q2 Earnings". */
  asOf: string;
  event?: string;
};

export const KILL_TEMPLATES: {
  kind: KillConditionKind;
  label: string;
  /** Default threshold offered by the editor. */
  defaultThreshold?: number;
  describe: (threshold?: number) => string;
}[] = [
  { kind: "metric", label: "Reported metric", describe: () => "A reported figure vs a threshold (set via Draft with AI)" },
  { kind: "sia_floor", label: "SIA percentile floor", defaultThreshold: 50, describe: (t) => `SIA relative-strength percentile stays ≥ ${t ?? 50}` },
  { kind: "equate_rank", label: "RBC Equate rank", defaultThreshold: 60, describe: (t) => `RBC Equate rank stays ≤ ${t ?? 60} (top decile list)` },
  { kind: "marketedge", label: "MarketEdge", describe: () => "MarketEdge opinion does not flip to Avoid" },
  { kind: "score_floor", label: "Score floor", defaultThreshold: 22, describe: (t) => `Composite stays ≥ ${t ?? 22}` },
  { kind: "score_decay", label: "Score decay", defaultThreshold: 5, describe: (t) => `Composite does not drop ≥ ${t ?? 5} pts over ~45d` },
  { kind: "revisions", label: "Estimate revisions", defaultThreshold: 0, describe: (t) => `Net FY+1 revisions stay ${(t ?? 0) === 0 ? "non-negative" : `> ${t}`}` },
  { kind: "risk_alert", label: "Risk alert", describe: () => "No CRITICAL technical alert" },
  { kind: "ma200", label: "200-day average", describe: () => "Price holds above the 200DMA" },
  { kind: "technical", label: "Technical factor", describe: () => "A technical read vs a threshold (pick the factor below)" },
  { kind: "custom", label: "Custom (AI-checked)", describe: () => "Verified by AI web check after each earnings report" },
];

const fmtThreshold = (m: MetricSpec): string => {
  const u = m.unit ?? "";
  if (u === "%") return `${m.threshold}%`;
  if (u === "$") return `$${m.threshold}${m.field === "yoy" ? "%" : ""}`;
  return `${m.threshold}${u}`;
};

export function describeCondition(c: KillCondition): string {
  if (c.kind === "custom") return c.note || "Custom condition";
  if (c.kind === "technical") {
    const spec = c.technical;
    const def = technicalDef(spec?.metric);
    if (!spec || !def) return "Technical condition (unset)";
    return `${def.label} stays ${spec.comparator === ">=" ? "≥" : "≤"} ${spec.threshold}${def.unit}`;
  }
  if (c.kind === "metric" && c.metric) {
    const m = c.metric;
    const what = m.field === "yoy" ? `${m.label} (YoY)` : m.label;
    return `${what} stays ${m.comparator === ">=" ? "≥" : "≤"} ${fmtThreshold(m)}`;
  }
  const t = KILL_TEMPLATES.find((x) => x.kind === c.kind);
  return t ? t.describe(c.threshold) : c.kind;
}

const fmt = (n: number | null | undefined, dp = 0): string =>
  n == null || !isFinite(n) ? "—" : n.toFixed(dp);

/** Pure check of one condition against the current signals. */
export function checkCondition(c: KillCondition, s: KillSignals): KillCheck {
  switch (c.kind) {
    case "score_floor": {
      const th = c.threshold ?? 22;
      if (s.score == null) return { condition: c, status: "unknown", reading: "score unavailable" };
      return {
        condition: c,
        status: s.score >= th ? "ok" : "tripped",
        reading: `now ${fmt(s.score, 1)}`,
      };
    }
    case "score_decay": {
      const th = c.threshold ?? 5;
      if (s.scoreDelta45d == null) return { condition: c, status: "unknown", reading: "no score history yet" };
      return {
        condition: c,
        status: s.scoreDelta45d <= -th ? "tripped" : "ok",
        reading: `${s.scoreDelta45d >= 0 ? "+" : ""}${fmt(s.scoreDelta45d, 1)} pts over ~45d`,
      };
    }
    case "revisions": {
      const th = c.threshold ?? 0;
      if (s.netRevisions == null) return { condition: c, status: "unknown", reading: "no estimate snapshot" };
      const detail = s.revUp != null || s.revDown != null ? ` (${s.revUp ?? 0}▲ / ${s.revDown ?? 0}▼)` : "";
      return {
        condition: c,
        status: s.netRevisions >= th ? "ok" : "tripped",
        reading: `net ${s.netRevisions >= 0 ? "+" : ""}${s.netRevisions}${detail}`,
      };
    }
    case "risk_alert": {
      if (s.riskLevel === undefined) return { condition: c, status: "unknown", reading: "no technical read" };
      const critical = (s.riskLevel || "").toUpperCase() === "CRITICAL";
      return {
        condition: c,
        status: critical ? "tripped" : "ok",
        reading: s.riskLevel ? `now ${s.riskLevel}` : "no alert",
      };
    }
    case "ma200": {
      if (s.price == null || s.ma200 == null || s.ma200 <= 0)
        return { condition: c, status: "unknown", reading: "200DMA unavailable" };
      const pct = ((s.price - s.ma200) / s.ma200) * 100;
      return {
        condition: c,
        status: s.price >= s.ma200 ? "ok" : "tripped",
        reading: `${pct >= 0 ? "+" : ""}${fmt(pct, 1)}% vs 200DMA`,
      };
    }
    case "technical": {
      const spec = c.technical;
      const def = technicalDef(spec?.metric);
      if (!spec || !def) return { condition: c, status: "unknown", reading: "no technical spec" };
      const v = def.read(s);
      if (v == null) return { condition: c, status: "unknown", reading: `${def.label} unavailable` };
      const ok = spec.comparator === ">=" ? v >= spec.threshold : v <= spec.threshold;
      const sign = def.unit === "%" && v > 0 ? "+" : "";
      return {
        condition: c,
        status: ok ? "ok" : "tripped",
        reading: `${def.label} ${sign}${fmt(v, def.dp)}${def.unit}`,
      };
    }
    case "metric": {
      const m = c.metric;
      if (!m) return { condition: c, status: "unknown", reading: "no metric spec" };
      const r = s.metricReadings?.[c.id];
      if (r == null) {
        return {
          condition: c,
          status: "unknown",
          reading: s.metricReadings && c.id in s.metricReadings ? `"${m.match}" not found in the latest recap` : "awaiting the next Metrics Recap",
        };
      }
      const ok = m.comparator === ">=" ? r.value >= m.threshold : r.value <= m.threshold;
      return {
        condition: c,
        status: ok ? "ok" : "tripped",
        reading: `${r.display} · ${r.event ? `${r.event} ` : ""}${r.asOf}`,
      };
    }
    case "sia_floor": {
      const th = c.threshold ?? 50;
      if (s.siaPercentile == null) {
        // SMAX is too coarse to stand in for a percentile, but it can still say
        // "clearly below" (SMAX ≤ 3 ≈ bottom third) rather than nothing.
        if (s.siaSmax == null) return { condition: c, status: "unknown", reading: "no SIA reading" };
        return { condition: c, status: "unknown", reading: `SMAX ${s.siaSmax} (no percentile logged yet)` };
      }
      return {
        condition: c,
        status: s.siaPercentile >= th ? "ok" : "tripped",
        reading: `SIA ${s.siaPercentile}th percentile${s.siaSmax != null ? ` · SMAX ${s.siaSmax}` : ""}`,
      };
    }
    case "equate_rank": {
      const th = c.threshold ?? 60;
      if (s.equateRank === undefined) return { condition: c, status: "unknown", reading: "no RBC Equate sheet on file" };
      if (s.equateRank === null) return { condition: c, status: "tripped", reading: "dropped out of the RBC Equate top-decile list" };
      return {
        condition: c,
        status: s.equateRank <= th ? "ok" : "tripped",
        reading: `RBC Equate rank ${s.equateRank}`,
      };
    }
    case "marketedge": {
      if (!s.marketEdgeOpinion) return { condition: c, status: "unknown", reading: "no MarketEdge read" };
      const pr = s.marketEdgePower != null ? ` · power ${s.marketEdgePower}` : "";
      return {
        condition: c,
        status: s.marketEdgeOpinion === "avoid" ? "tripped" : "ok",
        reading: `MarketEdge ${s.marketEdgeOpinion.toUpperCase()}${pr}`,
      };
    }
    case "custom": {
      // AI-verified custom: report the persisted verdict (unclear → unknown so
      // it can never silently pass as OK). Falls back to manual when unchecked.
      if (c.aiCheck) {
        const when = c.aiCheck.checkedAt.slice(0, 10);
        return {
          condition: c,
          status: c.aiCheck.status === "unclear" ? "unknown" : c.aiCheck.status,
          reading: `${c.aiCheck.reading} · AI-checked ${when}`,
        };
      }
      return { condition: c, status: "manual", reading: "manual check" };
    }
  }
}

export type CheckOptions = {
  /** Held name: a met 200-day condition reads "info", not "tripped". */
  ma200Informational?: boolean;
};

/**
 * Short-term signals are CONTEXT, never a thesis breaker (Phase 2, policy
 * rule 4: a stock is sold when its thesis weakens, not because the price, a
 * rating or a score moved). A condition of one of these kinds still shows its
 * live reading, but a met one reads "info" and never counts as a trip — for
 * every thesis, held or watched. Only company-reported `metric` guards and
 * `custom` breakers (AI-verified against filings) can trip.
 */
export const SHORT_TERM_KINDS: ReadonlySet<KillConditionKind> = new Set<KillConditionKind>([
  "sia_floor",
  "equate_rank",
  "marketedge",
  "score_floor",
  "score_decay",
  "revisions",
  "risk_alert",
  "ma200",
  "technical",
]);
export const isShortTermKind = (kind: KillConditionKind): boolean => SHORT_TERM_KINDS.has(kind);

export function checkAll(conditions: KillCondition[], s: KillSignals, opts?: CheckOptions): KillCheck[] {
  void opts; // kept for callers; the short-term rule below now covers the 200-day case for every name
  return conditions.map((c) => {
    const k = checkCondition(c, s);
    if (k.status === "tripped" && isShortTermKind(c.kind)) return { ...k, status: "info" as const };
    return k;
  });
}

/** Tripped count over auto-checkable conditions only (manual and informational excluded). */
export function trippedCount(checks: KillCheck[]): { tripped: number; auto: number } {
  const auto = checks.filter((k) => k.status !== "manual" && k.status !== "info");
  return { tripped: auto.filter((k) => k.status === "tripped").length, auto: auto.length };
}

// ── The automatic baseline ─────────────────────────────────────────────────
//
// Every thesis carries the 200-day trend breaker, whether or not the PM (or
// an AI draft) thought to add it. A thesis can be right on the fundamentals
// and still be a position the tape has left behind; the 200DMA is the one
// technical read slow enough to sit under every name without generating
// noise.
//
// It is composed at READ time rather than migrated into pm:position-theses,
// so no stored blob is rewritten to introduce it: existing theses show it
// immediately, and it persists on the PM's next save (or on its first trip,
// when the tile stamps trippedAt). A condition that ALREADY guards the
// 200-day — the `ma200` kind, or a `technical` price_vs_sma200 — suppresses
// it, so the PM's own wording (a -5% buffer, say) always wins.

export const BASELINE_MA200_ID = "baseline-ma200";

/** True for the auto-added 200DMA breaker — the editor marks it automatic and
 *  offers no remove button. */
export const isBaselineCondition = (c: KillCondition): boolean => c.id === BASELINE_MA200_ID;

function guardsMa200(c: KillCondition): boolean {
  return c.kind === "ma200" || (c.kind === "technical" && c.technical?.metric === "price_vs_sma200");
}

/**
 * `conds` with the baseline 200DMA condition appended when nothing in the
 * list already guards the 200-day. Pure — callers persist the result only
 * when the PM saves.
 */
export function withBaselineConditions(conds: KillCondition[]): KillCondition[] {
  if (conds.some(guardsMa200)) return conds;
  return [
    ...conds,
    { id: BASELINE_MA200_ID, kind: "ma200", theme: "Trend", addedAt: new Date().toISOString().slice(0, 10) },
  ];
}
