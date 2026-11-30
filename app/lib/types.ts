import type { TechnicalIndicators, RiskAlert } from "./technicals";
import type { CatalystCalendar } from "./catalyst-calendar";
import type { RegimeTransition } from "./regime-transition";

// Re-export for convenience
export type { TechnicalIndicators, RiskAlert };

// ── Scoring category definitions ──
// Each sub-category has a max score and an input type:
//   AUTO     = Claude scores automatically
//   SEMI     = Claude provides initial score, PM can override
//   MANUAL   = PM scores manually (defaults provided)
//   COMPUTED = Deterministically computed server-side from structured inputs
//              (e.g. analyst snapshot, research-scrape tally). Not in the LLM
//              prompt and not user-editable; the value is overwritten on every
//              rescore by the formula. No confidence chip — it's a formula.

export type ScoreCategory = {
  key: string;
  label: string;
  max: number;
  inputType: "auto" | "semi" | "manual" | "computed";
};

export type ScoreGroup = {
  name: string;
  color: string;
  icon: string;
  categories: ScoreCategory[];
  maxTotal: number;
};

// All score keys across all groups
export type ScoreKey =
  // Long-term
  | "brand"
  | "secular"
  // Research
  /** RETIRED in rubric v3 (Sep 2026): a "how well-watched" meta-signal that
   *  duplicated analystConsensus. Kept in the union so stored blobs still
   *  typecheck; nothing sums or renders it. */
  | "researchCoverage"
  | "analystConsensus"
  | "researchMentions"
  // Setup layer (rubric v3): still stored + editable, NOT in the composite.
  // They feed the 0-10 setup grade in app/lib/setup-grade.ts instead.
  | "charting"
  | "relativeStrength"
  | "aiRating"
  | "marketEdge"
  // Fundamental
  | "growth"
  | "returnsMargins"
  | "relativeValuation"
  | "historicalValuation"
  | "leverageCoverage"
  | "cashFlowQuality"
  // Company Specific
  | "competitiveMoat"
  | "turnaround"
  | "catalysts"
  // Management
  | "trackRecord"
  | "ownershipTrends";

export type Scores = Record<ScoreKey, number>;

/** Every ScoreKey at 0 — the one place a full `Scores` literal lives. Use
 *  `{ ...ZERO_SCORES }` instead of hand-listing keys so adding a category
 *  never breaks a dozen call sites again. */
export const ZERO_SCORES: Scores = {
  brand: 0,
  secular: 0,
  researchCoverage: 0,
  analystConsensus: 0,
  researchMentions: 0,
  charting: 0,
  relativeStrength: 0,
  aiRating: 0,
  marketEdge: 0,
  growth: 0,
  returnsMargins: 0,
  relativeValuation: 0,
  historicalValuation: 0,
  leverageCoverage: 0,
  cashFlowQuality: 0,
  competitiveMoat: 0,
  turnaround: 0,
  catalysts: 0,
  trackRecord: 0,
  ownershipTrends: 0,
};

/**
 * A single data point referenced in a scoring explanation, with an
 * attributed source so the analyst can audit where each number came from.
 *
 * Sources:
 *   - "factset": FactSet Formula API — primary, current, confirmed fundamentals
 *   - "edgar": SEC XBRL (US filings) — authoritative but annual-paced/lagging
 *   - "edgar-form4": SEC insider trades (Form 4)
 *   - "yahoo": Yahoo Finance data feed
 *   - "web": Anthropic web_search result (cite source name in sourceDetail)
 *   - "model": qualitative inference by the model with no specific data source
 */
export type ScoreDataPointSource =
  | "factset"
  | "edgar"
  | "edgar-form4"
  | "yahoo"
  | "web"
  /** A PM-ingested analyst report (RBC / JPM / Morningstar PDF filed through
   *  the inbox and extracted into pm:analyst-reports). Distinct from "web":
   *  these facts come from a document the PM filed, not from a web_search
   *  during the rescore, and they carry no public URL. Without this member
   *  the model had to mislabel report facts as "web", which claimed a
   *  provenance that never happened and pressured it to invent a URL to
   *  satisfy the web-source URL rule. */
  | "report"
  | "model";

export type ScoreDataPoint = {
  /** Short label (e.g. "Revenue (Q4 2025)", "Forward P/E", "Insider buys") */
  label: string;
  /** Value as a string (already formatted, e.g. "$5.62B", "23.4x", "+12% YoY") */
  value: string;
  /** Provenance — which pipe/source the value came from */
  source: ScoreDataPointSource;
  /** Optional human-readable detail: filing date, publication name, search query, etc. */
  sourceDetail?: string;
  /**
   * Optional URL to the underlying source so the analyst can click through
   * to verify the number directly. Required for `source: "web"` data points
   * (the model is instructed to include the actual cited URL). For Yahoo
   * sources, the UI computes a default Yahoo Finance subpage URL from the
   * label and ticker if this is absent. Never present for "factset" or
   * "report" (an ingested PDF has no public address — the report name and
   * date go in sourceDetail instead).
   */
  url?: string;
};

/**
 * A free-text "External Source" note entered by the PM under the External
 * sources scoring category. Each note is a single source (e.g. a sell-side
 * analyst report, news article, trade pub) with a date stamp. The whole
 * list lives on the Stock and persists in pm:stocks so notes survive
 * refreshes and sync across devices.
 */
export type ExternalSourceNote = {
  id: string;
  /** YYYY-MM-DD; empty string allowed for partial entries */
  date: string;
  /** Free-text describing the source (analyst name, publication, URL, etc.) */
  text: string;
};

/**
 * The model's confidence in its score for this category, independent of the
 * score value itself. A 2/3 with "high" confidence is meaningfully different
 * from a 2/3 with "low" confidence — the latter flags scores that need a
 * second look. Surfaced as a small chip in the accordion UI.
 */
export type ScoreConfidence = "high" | "medium" | "low";

/**
 * Per-category scoring explanation. The "summary" is the dense prose the
 * analyst reads; "dataPoints" is the audit trail — every numeric or
 * qualitative claim the summary makes should be backed by an entry here.
 */
export type ScoreCategoryExplanation = {
  /** Dense paragraph (3-6 sentences) explaining the score */
  summary: string;
  /** Bulleted data points the summary cites, each with source attribution */
  dataPoints: ScoreDataPoint[];
  /** Optional confidence rating — emitted by the model on new scores; older
   *  scores predating this field render without the confidence chip. */
  confidence?: ScoreConfidence;
  /** Growth only (rubric rev 7): the full working behind the computed growth
   *  score, so the stock page can show the math. Absent on older scores. */
  growthCalc?: import("./growth-score").GrowthWorking & { modelScore: number; modelAdjustment: number; clampedFrom?: number };
  /** Set when growth was judged by the model because nothing could be computed (no FactSet data). */
  growthBasis?: string;
};

/**
 * Backward-compatible explanations type. Old entries are `string[]` (legacy
 * bullet form); new entries are `ScoreCategoryExplanation`. UI renderers
 * handle both shapes — see the stock page accordion.
 */
export type ScoreExplanations = Partial<Record<ScoreKey, string[] | ScoreCategoryExplanation>>;

export const SCORE_GROUPS: ScoreGroup[] = [
  {
    name: "Long-term",
    color: "blue",
    icon: "○",
    maxTotal: 4,
    categories: [
      { key: "brand", label: "Generational / brand", max: 2, inputType: "manual" },
      { key: "secular", label: "Secular growth trend", max: 2, inputType: "auto" },
    ],
  },
  {
    name: "Research",
    color: "purple",
    icon: "◇",
    maxTotal: 6,
    categories: [
      { key: "analystConsensus", label: "Analyst consensus", max: 3, inputType: "computed" },
      { key: "researchMentions", label: "Research mentions", max: 3, inputType: "computed" },
    ],
  },
  {
    name: "Fundamental",
    color: "green",
    icon: "■",
    maxTotal: 13,
    categories: [
      { key: "growth", label: "Growth (forward: NTM / revisions / LTG)", max: 3, inputType: "auto" },
      { key: "returnsMargins", label: "Returns & margins", max: 2, inputType: "auto" },
      { key: "relativeValuation", label: "Relative valuation", max: 3, inputType: "auto" },
      { key: "historicalValuation", label: "Historical valuation", max: 2, inputType: "auto" },
      { key: "leverageCoverage", label: "Leverage & coverage", max: 2, inputType: "auto" },
      { key: "cashFlowQuality", label: "Cash flow quality", max: 1, inputType: "auto" },
    ],
  },
  {
    name: "Company Specific",
    color: "amber",
    icon: "●",
    maxTotal: 7,
    categories: [
      { key: "competitiveMoat", label: "Competitive moat", max: 2, inputType: "semi" },
      { key: "turnaround", label: "Turnaround momentum", max: 2, inputType: "manual" },
      { key: "catalysts", label: "Potential catalysts", max: 3, inputType: "semi" },
    ],
  },
  {
    name: "Management",
    color: "red",
    icon: "◐",
    maxTotal: 3,
    categories: [
      { key: "trackRecord", label: "Track record", max: 1, inputType: "semi" },
      { key: "ownershipTrends", label: "Ownership trends", max: 2, inputType: "semi" },
    ],
  },
];

/**
 * Rubric v3 (Sep 2026): the composite is a CONVICTION score — 33 points.
 * Technicals (9) and researchCoverage (1) left it; returnsMargins (2) joined.
 * Cutoffs live in rating-bands.ts and were recalibrated from live data, not
 * scaled by ratio (see /api/admin/rubric-v3-calibration).
 */
export const MAX_SCORE = SCORE_GROUPS.reduce((sum, g) => sum + g.maxTotal, 0); // 33

/**
 * The SETUP layer — the technical categories that are SHOWN. Still stored on
 * `stock.scores`, still edited on the stock page (charting by hand, the
 * other three by import), but NOT summed into MAX_SCORE. They feed the 0-10
 * setup grade (app/lib/setup-grade.ts), which is read BESIDE the conviction
 * score: conviction says what to own, setup says when.
 */
export const SETUP_GROUP: ScoreGroup = {
  name: "Setup (technicals)",
  color: "teal",
  icon: "◆",
  maxTotal: 7,
  // `aiRating` (BoostedAI) left this list on 2026-11-29 when the subscription
  // was cancelled. The KEY stays in ScoreKey / ZERO_SCORES, on stored records
  // and in STORED_SETUP_GROUP below; it is no longer shown, edited or read.
  categories: [
    { key: "charting", label: "Charting", max: 3, inputType: "manual" },
    { key: "relativeStrength", label: "SIA (relative strength)", max: 2, inputType: "computed" },
    { key: "marketEdge", label: "MarketEdge (Power Rating)", max: 2, inputType: "computed" },
  ],
};

/**
 * The setup layer AS STORED: the same group with the retired `aiRating`
 * (BoostedAI) category still listed. Never shown. It exists for two reasons:
 *   1. stored records still carry `scores.aiRating`, and
 *   2. ALL_GROUPS below feeds the MANUAL / COMPUTED category lists inside the
 *      scoring prompt (scoring-prompt.ts), and that prompt is part of
 *      RUBRIC_HASH. Dropping the category here would change the hash and flag
 *      every stored score as "scored under an old rubric".
 * Keep the keys, labels and order below byte-for-byte as they are.
 */
const STORED_SETUP_GROUP: ScoreGroup = {
  ...SETUP_GROUP,
  maxTotal: 9,
  categories: [
    { key: "charting", label: "Charting", max: 3, inputType: "manual" },
    { key: "relativeStrength", label: "SIA (relative strength)", max: 2, inputType: "computed" },
    { key: "aiRating", label: "BoostedAI (AI rating)", max: 2, inputType: "computed" },
    { key: "marketEdge", label: "MarketEdge (Power Rating)", max: 2, inputType: "computed" },
  ],
};

/** Composite groups + the setup group AS STORED — every category a stored
 *  record can carry, including the retired `aiRating`. For the scoring
 *  prompt, calibration and manual-age stamps. NOT for display: use
 *  VISIBLE_GROUPS. */
export const ALL_GROUPS: ScoreGroup[] = [...SCORE_GROUPS, STORED_SETUP_GROUP];

/** Composite groups + the setup group as SHOWN — for UI that renders or
 *  edits categories (accordions, the inspector, history deltas). */
export const VISIBLE_GROUPS: ScoreGroup[] = [...SCORE_GROUPS, SETUP_GROUP];

export type HealthData = {
  fiftyDayAvg?: number;
  twoHundredDayAvg?: number;
  pegRatio?: number;
  shortPercentOfFloat?: number;
  heldPercentInstitutions?: number;
  heldPercentInsiders?: number;
  earningsDate?: string;
  exDividendDate?: string;
  forwardPE?: number;
  trailingPE?: number;
  enterpriseToEbitda?: number;
  earningsCurrentEst?: number;
  earnings30dAgo?: number;
  earnings90dAgo?: number;
  fcfMargin?: number;
  roic?: number;
  revenueGrowth?: number;
  currentPrice?: number;
  /** Market capitalization in MILLIONS (FactSet FG_MKT_VALUE when available,
   *  else Yahoo summaryDetail.marketCap ÷ 1e6). */
  marketCap?: number;
  /** Dividend yield as a PERCENT (e.g. 1.40 = 1.40%). FactSet FG_DIV_YLD when
   *  available, else Yahoo summaryDetail.dividendYield × 100. */
  dividendYield?: number;
};

// ── Fund / ETF specific data ──

export type FundHolding = {
  symbol: string;
  name: string;
  weight: number; // percentage
};

export type FundSectorWeight = {
  sector: string;
  weight: number; // percentage
};

export type FundPerformance = {
  ytd?: number;
  oneMonth?: number;
  threeMonth?: number;
  oneYear?: number;
  threeYear?: number;
  fiveYear?: number;
  tenYear?: number;
};

export type FundRiskStats = {
  alpha?: number;
  beta?: number;
  sharpeRatio?: number;
  treynorRatio?: number;
  rSquared?: number;
  stdDev?: number;
};

export type FundData = {
  expenseRatio?: number; // MER for Canadian funds
  totalAssets?: number; // AUM in dollars
  yield?: number;
  category?: string;
  fundFamily?: string;
  inceptionDate?: string;
  turnover?: number;
  topHoldings?: FundHolding[];
  sectorWeightings?: FundSectorWeight[];
  assetAllocation?: {
    stock?: number;
    bond?: number;
    cash?: number;
    other?: number;
  };
  performance?: FundPerformance;
  categoryPerformance?: FundPerformance; // for comparison
  riskStats?: FundRiskStats;
  equityMetrics?: {
    priceToEarnings?: number;
    priceToBook?: number;
    priceToSales?: number;
    priceToCashflow?: number;
  };
  starRating?: number; // Morningstar star rating (1-5)
  fundservCode?: string; // Canadian FUNDSERV code (e.g., TDB900)
  yahooTicker?: string; // Resolved Yahoo ticker for Canadian funds (e.g., 0P000071WA.TO)
  holdingsUrl?: string; // User-provided URL for scraping holdings from fund website
  holdingsLastUpdated?: string; // Timestamp when holdings were last fetched via URL
  holdingsSource?: string; // Where the current topHoldings came from (e.g. "iShares", "Morningstar", "Yahoo", or the hostname of a user URL). Useful for knowing whether to provide a URL manually.
  lastUpdated?: string;
};

export type InstrumentType = "stock" | "etf" | "mutual-fund";

export const INSTRUMENT_LABELS: Record<InstrumentType, string> = {
  stock: "Stock",
  etf: "ETF",
  "mutual-fund": "Mutual Fund",
};

export type StockBucket = "Portfolio" | "Watchlist" | "Suggested";

/** The book: what the PM owns or actively tracks. Everything that speaks about
 *  "our names" means this — Suggested is a staging area, not a holding. */
export const BOOK_BUCKETS = ["Portfolio", "Watchlist"] as const;

export function isBookStock(s: { bucket?: string }): boolean {
  return s.bucket === "Portfolio" || s.bucket === "Watchlist";
}

export function isSuggestedStock(s: { bucket?: string }): boolean {
  return s.bucket === "Suggested";
}

/** Book-only view of a mixed list. The default for anything that isn't
 *  explicitly about the Suggested staging area. */
export function bookStocks<T extends { bucket?: string }>(stocks: T[]): T[] {
  return stocks.filter(isBookStock);
}

export type Stock = {
  ticker: string;
  name: string;
  instrumentType?: InstrumentType;
  /**
   * Which list this name sits on.
   *
   * "Portfolio" / "Watchlist" are THE BOOK — names the PM owns or is actively
   * tracking. "Suggested" is the funnel's staging area: a record auto-created
   * for every name on 2+ bullish research lists so external provider data
   * (MarketEdge / SIA / BoostedAI) and analyst reports have somewhere to land
   * before the name is promoted, and so it can be scored on demand.
   *
   * A Suggested record is DELIBERATELY invisible to every book-driven surface
   * (brief, alerts, change monitor, PIM, risk analytics, coverage nags). Read
   * the book with `bookStocks()` / `isBookStock()` — never assume `bucket` is
   * binary, and never write `bucket === "Portfolio" ? a : b` over a set that
   * may contain Suggested names.
   */
  bucket: StockBucket;
  sector: string;
  beta: number;
  weights: { portfolio: number };
  scores: Scores;
  explanations?: ScoreExplanations;
  lastScored?: string;
  /** Per-key edit dates (YYYY-MM-DD) for MANUAL categories (brand, charting,
   *  turnaround), stamped by updateScore. Manual scores otherwise never age —
   *  a months-old charting entry sits at full weight beside a fresh AI
   *  rescore with nothing marking it stale. Absent for scores entered before
   *  this field existed (rendered as "age unknown" rather than fresh). */
  manualScoredAt?: Partial<Record<ScoreKey, string>>;
  price?: number;
  costBasis?: number;
  /** Watchlist plan (Nov 2026, app/lib/watchlist-plan.ts) — why we would own
   *  it and at what price. Every field optional; old records load unchanged. */
  watch?: import("./watchlist-plan").WatchlistPlan;
  notes: string;
  companySummary?: string;
  investmentThesis?: string;
  /** Devil's-advocate bear case + thesis-breakers, generated on rescore
   *  alongside investmentThesis. Discipline check shown on the stock page. */
  bearCase?: string;
  /**
   * PM-entered notes for the "External sources" scoring category (a manual
   * category). Each entry is a single source (analyst report, article, etc)
   * with its own date. Persisted with the rest of the stock blob in
   * pm:stocks so notes survive refreshes and sync across devices.
   */
  externalSourceNotes?: ExternalSourceNote[];
  /**
   * PM-entered notes for the "Research coverage" scoring category (semi-
   * automated). Same shape as externalSourceNotes — one row per analyst
   * report / sell-side note / coverage initiation, with a date stamp.
   * Surfaced into the scoring prompt so Claude can factor named-firm
   * coverage and PT changes into the researchCoverage score.
   */
  researchCoverageNotes?: ExternalSourceNote[];
  /**
   * Raw BoostedAI rating (0-5 scale, decimals allowed) as published by
   * BoostedAI's research tool. Combined with boostedAiConsensus below to
   * derive the dashboard's aiRating (0-2). See app/lib/external-scoring.ts
   * for the mapping logic.
   */
  boostedAi?: number;
  /**
   * BoostedAI's discrete consensus recommendation. Tracked alongside the
   * numeric rating because the two outputs sometimes diverge (e.g., high
   * rating but Hold consensus when the model thinks upside is priced in).
   * The combined mapping is conservative — both signals have to be
   * bullish for a 2/2 aiRating.
   */
  boostedAiConsensus?: "strong-buy" | "buy" | "hold" | "sell" | "strong-sell";
  /**
   * Raw SIA SMAX score (0-10 integer, no decimals). Mapped to the
   * dashboard's relativeStrength (0-2) via app/lib/external-scoring.ts.
   */
  sia?: number;
  /**
   * Per-stock SIA / BoostedAI screenshot ingestion timestamps. Used to
   * surface a "last screenshot didn't capture this name" warning on the
   * stock-page input block: if the most recent screenshot upload (siaLastScreenshotAt)
   * is newer than the most recent successful read for this ticker (siaLastReadAt),
   * the warning chip appears until the next screenshot reads the value.
   * Manual edits also bump *LastReadAt so a manually-entered value clears
   * the warning. Same fields mirrored for BoostedAI.
   *
   * Empty when the PM has never run a screenshot upload — no warning shown.
   */
  siaLastScreenshotAt?: string;
  siaLastReadAt?: string;
  boostedLastScreenshotAt?: string;
  boostedLastReadAt?: string;
  /**
   * MarketEdge ("ChartScout") technical read, entered manually per name
   * (weekly CSV upload or stock-page entry). Power Rating drives the
   * dashboard's `marketEdge` score (0-2) via app/lib/external-scoring.ts;
   * opinion + opinionScore drive the deteriorating-Long early-warning flag
   * (NOT the composite). See the MarketEdge integration.
   */
  marketEdge?: {
    /** Long (buy) / Neutral / Avoid. Derived by MarketEdge from the Power Rating. */
    opinion?: "long" | "neutral" | "avoid";
    /** Opinion Score: how far the technical condition has deteriorated (Long,
     *  −4…0) or improved (Avoid, 0…+4) since the opinion was issued. Trajectory
     *  / inflection-risk signal — feeds the early-warning flag, not the score. */
    opinionScore?: number;
    /** Power Rating (−60…+100): MarketEdge's 7-indicator technical composite.
     *  Mapped to the marketEdge score (aligned to MarketEdge Opinions):
     *  ≥ +60 → 2 (Long), −27…+59 → 1 (Neutral), < −27 → 0 (Avoid). */
    powerRating?: number;
    /** Date the opinion last changed (MarketEdge "Opinion Date"). */
    opinionDate?: string;
  };
  healthData?: HealthData;
  technicals?: TechnicalIndicators;
  riskAlert?: RiskAlert;
  fundData?: FundData;
  /** User-provided MER override for ETFs / mutual funds where the
   *  auto-fetch in /api/fund-data failed to resolve a value. Expressed
   *  as a percentage (e.g. 0.08 for an 8 bps ETF). When set, this
   *  takes precedence over `fundData.expenseRatio` in the Client
   *  Report blended-MER calculation. */
  manualExpenseRatio?: number;
  /** Share of this holding that is US equity exposure, 0-100. Drives SPY put
   *  hedge sizing (contracts = US notional / (strike x 100)).
   *
   *  Only needed where it cannot be derived: pure-mandate funds resolve from
   *  geography.ts automatically (a CAD-hedged S&P 500 tracker is 100% US —
   *  currency is not the test), while GLOBAL mandates are genuinely partial
   *  and must be set by hand. An unset, underivable holding is reported as
   *  unresolved and blocks sizing — never silently treated as 0%, which would
   *  under-hedge with nothing to show for it. See app/lib/us-equity-exposure.ts */
  usEquityPct?: number;
  modelEligibility?: Record<string, boolean>; // PIM model group id → eligible (default all true)
  modelWeights?: Record<string, number>; // PIM model group id → weight% in Balanced (overrides weights.portfolio)
  /** Core = indexed/passive; Alpha = active picks (default); Thematic = a
   *  thematic / specialty fund held at a set weight (its own bucket since the
   *  Oct 2026 three-bucket model). Every `=== "core"` check treats Thematic
   *  like Alpha (pass-through, never absorbs residual) — the intended rule. */
  designation?: "core" | "alpha" | "thematic";
  /** LEGACY (retired Oct 2026): the Thesis / Tactical alpha-sleeve tags. Old
   *  records may still carry them; nothing reads or writes them any more. */
  inThesis?: boolean;
  inTactical?: boolean;
  /** Trading currency from Yahoo Finance (e.g. "USD", "CAD", "DKK").
   *  Auto-populated from /api/prices response on price fetches. Used by
   *  analyst-report FX conversion to convert PDF targets to the stock's
   *  native currency. */
  currency?: string;
};

export type ScoredStock = Stock & {
  raw: number;
  adjusted: number;
  rating: "Buy" | "Hold" | "Sell";
  ratingLabel?: string;
  risk: "High" | "Medium" | "Low";
  sensitivity?: "High" | "Moderate" | "Low";
  /**
   * Forward-looking regime score (Phase 05) — PARALLEL to `adjusted`, computed
   * against a blend of the current regime and the one we're leaning toward.
   * Equals `adjusted` when there's no transition context / Low transition risk.
   * Never affects rating/ranking — it's a lens, shown only when the user opts in.
   */
  forwardAdjusted?: number;
  forwardMult?: number;
  /** Regime fit for the CURRENT regime: favored / neutral / headwind. */
  regimeFitNow?: "favored" | "neutral" | "headwind";
  /** Regime fit for the ANTICIPATED (leaning-toward) regime. */
  regimeFitNext?: "favored" | "neutral" | "headwind";
  anticipatedRegime?: string;
  transitionWeight?: number;
  /** Value-trap interaction: set when the valuation categories were haircut
   *  (×0.5) because FY+1 estimates are being cut (net revisions ≤ −3).
   *  "Cheap + falling estimates" is a trap, not an opportunity. Carries the
   *  net revision count + the points removed so the UI can badge it —
   *  the haircut is NEVER applied silently. */
  valueTrap?: { net: number; pointsRemoved: number };
  /** Categories excluded from the composite because the model parked them
   *  with the DATA GAP default (explanation summary opens "DATA GAP:").
   *  A coverage gap is not a judgment: the category drops out of numerator
   *  and denominator (same renormalization as the external-source N/A
   *  cases) instead of masquerading as a low grade. Carried on the scored
   *  stock so the UI can badge the exclusion — never applied silently. */
  gapExcluded?: ScoreKey[];
};

export type MarketData = {
  date: string;
  compositeSignal: string;
  conviction: string;
  riskRegime: string;
  hedgeScore: number;
  hedgeTiming: string;
  fearGreed: number;
  aaiiBullBear: number;
  putCall: number;
  termStructure: string;
  spOscillator: number;
  /** When each hand-entered TOP-LEVEL number (putCall, spOscillator) was last
   *  saved — ISO stamps, the counterpart of breadthOverride.editedAt. Stamped
   *  server-side in PUT /api/kv/market whenever one of those numbers is sent,
   *  so every entry path is covered. Absent on values saved before Nov 2026. */
  manualEditedAt?: Record<string, string | undefined>;
  /** Who typed each hand-entered number (the "Update manual inputs" screen). */
  manualEditedBy?: Record<string, string | undefined>;
  manualLastBy?: string;
  /** @deprecated Removed from the brief in 2026-05. Field kept for
   *  backward compat with persisted marketData blobs but no longer
   *  read or rendered. Safe to ignore. */
  equityFlows?: string;
  aaiiBull: number;
  aaiiNeutral: number;
  aaiiBear: number;
  sp500SectorWeights?: Record<string, number>; // Live S&P 500 sector weights from SPY
  sp500SectorWeightsAt?: string; // ISO timestamp of last successful SPY weights refresh
  // ── Strategist notes (copy-pasted daily reports) ──
  // These get injected into the morning brief prompt so Claude can
  // incorporate Fundstrat/external research when forming its view.
  strategistNotes?: {
    newton?: string; // Mark Newton (Fundstrat Technical Strategy)
    newtonDate?: string; // YYYY-MM-DD date the Newton note pertains to
    lee?: string; // Tom Lee (Fundstrat Head of Research)
    leeDate?: string; // YYYY-MM-DD date the Lee note pertains to
    // Manual "information horizon" tag for each strategist's TODAY note.
    //   "prior-close" → note reflects yesterday's close, has NOT seen the
    //                   overnight / pre-market move (Newton's common pattern).
    //   "pre-market"  → published pre-market today, already digests the
    //                   overnight tape (Tom Lee's morning note pattern).
    // The Brief uses this to down-weight a prior-close read on a material
    // overnight gap and to prefer the fresher horizon when the two conflict.
    newtonTiming?: "prior-close" | "pre-market";
    leeTiming?: "prior-close" | "pre-market";
  };
  // ── Manual breadth entry (replaces scraping after 2026-05-27) ──
  // The PM types today's % above 200/50 DMA values from StockCharts,
  // Mark Newton's note, or any other reliable source. When `date` matches
  // today (server UTC), the forward-looking bundle uses these directly
  // and persists them to pm:breadth-history (source: "manual"). When
  // missing or stale, the breadth tiles show "Not entered today" rather
  // than falling back to scraping — explicit > best-effort.
  //
  // Why this replaced the Finviz/Yahoo scrape chain: Finviz blocks our
  // Vercel IP with Cloudflare 403s consistently, and Yahoo's quote auth
  // flow is broken from Vercel's IP region (consent cookie not returned).
  // Reliable automation isn't possible without paying for a breadth API.
  breadthOverride?: {
    date?: string; // YYYY-MM-DD "as-of" date the values pertain to (the market
                   // close they reflect — typically yesterday when entered in the
                   // morning). USED when within 6 calendar days of today (see
                   // MAX_BREADTH_AGE_DAYS in forward-looking.ts); older = treated
                   // as "not entered"; future-dated = ignored. Store the CLOSE
                   // date, not today, so wk/wk + mo/mo deltas land on the right days.
    above200?: number; // % of S&P 500 trading above 200-day MA, e.g. 51.4
    above50?: number; // % of S&P 500 trading above 50-day MA
    // Broad-market breadth — universe-agnostic. PM's preferred source can
    // be Barchart $BCMM (~5,168 stocks), Russell 3000 ($RUA via StockCharts),
    // or any other broad-market measure their data feed provides. What
    // matters for the signal is "broader than S&P 500" — captures
    // small/mid-cap participation that mega-cap-heavy SPX masks. Newton
    // flags broad-vs-large-cap divergence as a classic late-cycle warning.
    broadAbove200?: number; // % above 200-day MA in the PM's broad-market universe
    broadAbove50?: number; // % above 50-day MA in the PM's broad-market universe
    // NYSE new highs / new lows raw counts. A spike in new lows is a
    // classic capitulation signal (tradable bottom often forms within
    // days); an expansion in new highs is a thrust / healthy participation
    // signal. Kept as separate counts (not net) because absolute levels
    // matter — 160 new lows is capitulation regardless of new highs.
    newHighs?: number; // NYSE 52-week new highs, daily count
    newLows?: number; // NYSE 52-week new lows, daily count
    // NYSE advancing / declining VOLUME (shares). Only the ratio matters,
    // so the PM can enter raw shares or in billions — as long as up and
    // down use the same unit. up-volume % = up / (up + down):
    //   >85-90% = breadth thrust (powerful bullish conviction signal)
    //   <10-15% (i.e. down-volume >85-90%) = capitulation
    // Nothing else in the breadth set measures conviction behind the move.
    upVolume?: number; // NYSE advancing volume (shares or billions)
    downVolume?: number; // NYSE declining volume (same unit as upVolume)
    // Per-field "last edited" timestamps (ISO). Stamped whenever the PM
    // types a value into that specific box, so the UI can show a small
    // freshness tag and flag any field that wasn't refreshed today (i.e.
    // a stale value left over from a previous session). Persisted alongside
    // the values in pm:market, so the tags survive refreshes / sync across
    // devices. Keyed by the same field names as above.
    /** A catch-up as-of date chosen in the form ("Change"), for entering an
     *  older day's numbers. Honoured only on the Eastern day in
     *  `manualDateSetOn`; otherwise the date is the most recent market close,
     *  assigned by the server (app/lib/last-close.ts). */
    manualDate?: string;
    manualDateSetOn?: string;
    editedAt?: {
      above200?: string; above50?: string;
      broadAbove200?: string; broadAbove50?: string;
      newHighs?: string; newLows?: string;
      upVolume?: string; downVolume?: string;
    };
  };
  // ── Deprecated manual fields ──
  // These were superseded by ForwardLookingData (auto-fetched). They remain
  // optional so cached briefs in Redis (pm:brief) decode without errors.
  // New briefs no longer set or read these.
  breadth?: number;
  vix?: number;
  move?: number;
  hyOas?: number;
  igOas?: number;
  nasdaqBreadth?: number;
  sp50dma?: number;
  nyseAdLine?: number;
  newHighsLows?: number;
};

// Shape matches ForwardLookingData in app/lib/forward-looking.ts
// (duplicated here to avoid server-only deps leaking into the client bundle).
export type ForwardPointStatus = "live" | "stale" | "failed" | "not-configured";

export type SparkPointBundle = { date: string; value: number };

// Mirror of TrendStats in app/lib/forward-looking.ts. Optional so older
// briefs cached in Redis still decode without errors.
export type TrendStatsBundle = {
  current: number;
  delta1w?: number | null;
  delta1m?: number | null;
  delta3m?: number | null;
  rangeLow: number;
  rangeHigh: number;
  percentile: number;
  trajectory: "falling fast" | "falling" | "stable" | "rising" | "rising fast";
};

export type ForwardPointBundle = {
  value: number | null;
  source: string;
  sourceLabel: string;
  asOf: string;
  previous?: number | null;
  note?: string;
  status: ForwardPointStatus;
  history?: SparkPointBundle[];
  trend?: TrendStatsBundle;
};

export type ForwardLookingBundle = {
  spxYtd: ForwardPointBundle;
  spxWeek: ForwardPointBundle;
  spyForwardPE: ForwardPointBundle;
  spyTrailingPE: ForwardPointBundle;
  impliedEpsGrowth: ForwardPointBundle;
  // Optional so briefs cached in Redis before this field was introduced
  // still decode without errors. New briefs populate it from SSGA.
  eps35Growth?: ForwardPointBundle;
  // Optional breadth tiles — also added post-launch, so must be optional
  // for Redis backward compatibility with existing cached briefs.
  breadth200Wk?: ForwardPointBundle;
  breadth200Mo?: ForwardPointBundle;
  breadth50Wk?: ForwardPointBundle;
  // Broad-market breadth + NYSE new H/L tiles (2026-05-27). All optional
  // so old briefs without manual entries decode without errors.
  breadthBroad_200Wk?: ForwardPointBundle;
  breadthBroad_200Mo?: ForwardPointBundle;
  breadthBroad_50Wk?: ForwardPointBundle;
  newHighsWk?: ForwardPointBundle;
  newLowsWk?: ForwardPointBundle;
  // Up-volume % = advancing volume / (advancing + declining). Single tile
  // computed from the PM's NYSE up/down volume entry. Optional.
  upVolumePct?: ForwardPointBundle;
  // Optional sentiment tiles (CNN F&G, AAII, S&P Oscillator) — added after
  // launch, must be optional for Redis-cached briefs to decode.
  fearGreed?: ForwardPointBundle;
  aaiiBullBear?: ForwardPointBundle;
  aaiiBull?: ForwardPointBundle;
  aaiiNeutral?: ForwardPointBundle;
  aaiiBear?: ForwardPointBundle;
  spOscillator?: ForwardPointBundle;
  putCallRatio?: ForwardPointBundle;
  yield10y: ForwardPointBundle;
  yield2y: ForwardPointBundle;
  yield3m: ForwardPointBundle;
  curve10y2y: ForwardPointBundle;
  curve10y3m: ForwardPointBundle;
  hyOasTrend: ForwardPointBundle;
  igOasTrend: ForwardPointBundle;
  vixWeek: ForwardPointBundle;
  moveWeek: ForwardPointBundle;
  fredEnabled: boolean;
  fetchedAt: string;
};

export type MorningBrief = {
  date: string;
  generatedAt?: string;
  marketData: MarketData;
  marketRegime?: string;
  regimeScore?: number; // Deterministic pre-classification score, -6 to +6
  regimeSignals?: string[]; // Drivers that produced the score
  /**
   * One-line verdict pinned to the bottom of the brief: the objective quant
   * regime PLUS whether the Brief's synthesized read (notes + reports + data)
   * concurs or cautions, with a terse so-what. Surfaces agreement/divergence
   * between the mechanical tape and the judgment instead of burying it in
   * prose. Optional — old briefs in pm:brief predate it and render without it.
   */
  regimeVerdict?: string;
  forwardView?: string; // Legacy single-paragraph forward view; kept for backward compat with old briefs
  /**
   * Three-horizon forward outlook. New as of Phase 3 — old briefs in
   * pm:brief predate these and the UI must tolerate `undefined` (falls
   * back to the legacy `forwardView` paragraph).
   *
   *   tacticalView   — 1-3M flow/vol/momentum read; what to do this month
   *   cyclicalView   — 3-6M sector rotation + business cycle (ISM PMI)
   *   structuralView — 6-12M trend overlay (SPX 10M MA, PMI direction)
   *
   * Each is 2-3 sentences, written to be readable in isolation but
   * intentionally interlocking — tactical sets the near-term action,
   * cyclical confirms or contests the rotation thesis, structural is
   * the don't-fight-the-tape veto.
   */
  tacticalView?: string;
  cyclicalView?: string;
  structuralView?: string;
  /**
   * One-sentence "what would invalidate this view" pointers, one per
   * horizon. Added 2026-05 so the PM can spot when their thesis is
   * actually broken without re-reading the whole brief. Optional so old
   * briefs in pm:brief render gracefully without the line.
   */
  tacticalInvalidator?: string;
  cyclicalInvalidator?: string;
  structuralInvalidator?: string;
  forwardLooking?: ForwardLookingBundle; // Automated data powering Forward View
  bottomLine: string;
  /** What materially changed since the prior brief (regime flip, call change,
   *  a signal crossing a threshold, new risk). Empty when no prior brief
   *  existed. Optional/back-compat; UI hides the strip when blank. */
  whatChanged?: string;
  compositeAnalysis: string;
  /** The single most important thing the tape/consensus appears to be
   *  under-pricing today — the non-consensus edge, distilled across all
   *  integrated sources. Optional/back-compat; empty string when nothing
   *  genuinely stands out (the UI hides the callout when blank). */
  underpriced?: string;
  creditAnalysis: string;
  volatilityAnalysis: string;
  breadthAnalysis: string;
  /** @deprecated Removed from the brief in 2026-05. Flows are
   *  inherently backward-looking and contrarianAnalysis already
   *  covers sentiment/positioning extremes — keeping flowsAnalysis
   *  was duplicative. Field kept on the type for backward compat
   *  with persisted briefs; nothing renders or generates it. */
  flowsAnalysis?: string;
  hedgingAnalysis: string;
  contrarianAnalysis: string;
  sectorRotation?: {
    summary: string;
    leading: string[];
    lagging: string[];
    pmImplication: string;
  };
  /** Live per-sector ETF day performance for the Sector Rotation tile grid
   *  (server-computed, not AI-generated). Absent on old briefs → UI falls back
   *  to the leading/lagging lists. */
  sectorPerformance?: { sector: string; etf: string; dayPct: number | null }[];
  /**
   * Forward-looking narrative for the next ~2 weeks — the model's reading of
   * the Catalyst Calendar (Phase 01), tying scheduled events (earnings, CPI,
   * FOMC, …) to this book's exposure. Optional so older briefs still render.
   */
  catalystWatch?: string;
  /**
   * Structured forward event calendar the brief was generated against
   * (server-computed, not AI). The UI renders the event strip from this;
   * `catalystWatch` is the prose interpretation. Null when the build failed;
   * absent on briefs generated before Phase 01.
   */
  catalystCalendar?: CatalystCalendar | null;
  /**
   * Forward regime-transition gauge (Phase 02) — how close the current regime
   * is to flipping + the early tells. Server-computed (heuristic) from the
   * market-regime snapshot. Null when no snapshot; absent on pre-Phase-02 briefs.
   */
  regimeTransition?: RegimeTransition | null;
  riskScan?: {
    ticker: string;
    priority: "High" | "Medium-High" | "Medium" | "Low-Medium";
    /** Short quantified driver (≤ ~14 chars) shown right-aligned on the Risk
     *  Flags row — e.g. "+1.3pp", "-7 in 21d", "diverging". Optional: briefs
     *  generated before 2026-07 lack it and the row falls back to priority. */
    metric?: string;
    summary: string;
    action: string;
  }[];
  forwardActions: {
    priority: "High" | "Medium" | "Low";
    title: string;
    detail: string;
  }[];
  /**
   * Glanceable 3–5 item executive summary of the most actionable items
   * for today. Distinct from `forwardActions` — these are imperative
   * one-liners ("Add 2% SPY 3M 7%-OTM puts") meant to be scannable in
   * < 5 seconds at the top of the brief. forwardActions remains the
   * fuller {priority, title, detail} list below.
   *
   * Optional so older briefs in pm:brief continue to render — the UI
   * hides the panel when the array is empty/undefined.
   */
  topActionsToday?: string[];
  /** Same lines as topActionsToday, in the same order, each with 0-2 short
   *  evidence chips. Optional and additive: when absent (older briefs) the UI
   *  renders topActionsToday exactly as before, with no chips. */
  topActionsDetail?: { text: string; tags?: string[] }[];
  /**
   * Structured hedging recommendation extracted from hedgingAnalysis.
   * The prose still lives in hedgingAnalysis for context; this object
   * is the scannable headline so the PM can spot the call (ADD vs HOLD
   * vs SKIP) without parsing a paragraph.
   *
   * Optional for the same backward-compat reason as topActionsToday.
   */
  hedgingCall?: {
    action: "ADD" | "HOLD" | "SKIP";
    strike?: string; // e.g. "5% OTM" or "7% OTM" — omitted on SKIP
    tenor?: string;  // e.g. "3 months"             — omitted on SKIP
    reason: string;  // 1 sentence ≤ 25 words
  };
  /** Set when the standalone hedging refresh (/api/hedging-refresh) last
   *  replaced hedgingAnalysis + hedgingCall mid-day, without regenerating
   *  the rest of the brief. Absent on a fresh full generation. */
  hedgingRefreshedAt?: string;
  /** Structured hedge-entry checklist — the exact computed evidence shown to
   *  the model when it made the hedging call (see computeHedgeChecklist in
   *  app/lib/hedging.ts). Rendered on the Hedging tile as the receipts behind
   *  ADD/HOLD/SKIP. Optional for backward compat with stored briefs. */
  hedgeChecklist?: {
    /** "risk-off" only on briefs stored before the Nov 2026 policy change. */
    items: { path: "risk-off" | "cheap" | "sentiment"; label: string; ok: boolean | null }[];
    /** The policy's sentiment window (app/lib/agents/policy.ts); ADD needs
     *  "open". Absent on older briefs. */
    sentimentGate?: { window: "open" | "closed" | "unknown"; reasons: string[]; missing: string[] };
    midOtm5Percentile: number | null;
    midOtm10Percentile: number | null;
    midSkewPercentile: number | null;
    vvix: number | null;
    sessions: number | null;
    /** Scalar inputs the checklist was scored from (regime / vol / sentiment
     *  side of the decision) — optional for briefs stored before this shipped. */
    inputs?: {
      consolidatedRegime: string;
      transitionLeaning: string | null;
      transitionLikelihood: string | null;
      riskOffSignalCount: number | null;
      fearGreed: number | null;
      oscillator: number | null;
      vix: number | null;
      termStructure: string;
    };
  };
  /** Full structured data basis behind the hedging call (live premium table,
   *  WoW/MoM trend, percentile buckets, VVIX) — mirrors HedgingDetail in
   *  app/lib/hedging.ts. Renders as the tile's expandable no-black-box panel.
   *  Null/absent when the CBOE fetch failed that run or on older briefs. */
  hedgingDetail?: {
    fetchedAt: string;
    spotPrice: number;
    anchors: {
      expiryLabel: string;
      daysToExpiry: number;
      atmStrike: number;
      atmPremium: number | null;
      atmPctOfSpot: number | null;
      otm5Strike: number;
      otm5Premium: number | null;
      otm5PctOfSpot: number | null;
      otm10Strike: number;
      otm10Premium: number | null;
      otm10PctOfSpot: number | null;
    }[];
    wow: { vsDate: string; rows: { expiryLabel: string; otm5Prior: number | null; otm5Curr: number | null; otm5DeltaPct: number | null; otm10Prior: number | null; otm10Curr: number | null; otm10DeltaPct: number | null }[] } | null;
    mom: { vsDate: string; rows: { expiryLabel: string; otm5Prior: number | null; otm5Curr: number | null; otm5DeltaPct: number | null; otm10Prior: number | null; otm10Curr: number | null; otm10DeltaPct: number | null }[] } | null;
    buckets: { bucket: string; daysToExpiry: number; otm5Pct: number | null; otm5Percentile: number | null; otm10Pct: number | null; otm10Percentile: number | null; skewRatio: number | null; skewPercentile: number | null }[];
    sessions: number;
    windowDays: number;
    /** Earliest ledger date — the honest span behind the percentiles. */
    firstDate?: string | null;
    /** Multi-regime VIX/VIX3M anchor guarding against short-window bias. */
    volAnchor?: {
      computedAt: string;
      vix: { level: number; percentile: number; years: number } | null;
      vix3m: { level: number; percentile: number; years: number } | null;
    } | null;
    vvix: number | null;
  } | null;
  /**
   * Cash Deployment Indicator — answers "is today a good day to deploy
   * monthly-installment new client cash, or should we wait a few days?"
   *
   * Inputs are blended by Claude per the rubric in the brief prompt:
   *   - Newton daily strategist notes + 30-day persistence/inflection: 40%
   *   - S&P Oscillator: 25%
   *   - Breadth (RSP/SPY, MTUM/USMV, % above 50/200-DMA): 15%
   *   - VIX state: 10%
   *   - Sentiment (Fear & Greed, AAII, put/call): 6%
   *   - Short-term momentum (5-day SPY drawdown): 4%
   *
   * Window: 1st–20th of each month is the normal deployment window.
   * Days 15-17: window-closing label appears. Days 18-20: urgency cue.
   * Day 21+: past-window label. Action remains advisory — the PM can
   * always override; this tile is a soft suggestion, not a hard gate.
   *
   * newtonPersistence captures the 30-day-history signal that's the
   * key differentiator vs eyeballing today's note in isolation —
   * e.g. "Newton calling dip-buy 5 sessions running" or "Newton flipped
   * cautious → constructive today after 3 weeks of caution".
   *
   * Optional so old briefs in pm:brief render gracefully — the UI hides
   * the card when the field is absent.
   */
  /** Deployment-window state behind the cash call's calendar backstop (app/lib/deployment-window.ts). */
  cashWindow?: { todayIso: string; inWindow: boolean; tradingDaysLeft: number | null; closesOn: string };
  /** This month's logged deployments at generation time (pm:deployments). When
   *  status is "full" the brief makes no cashDeploymentCall until the 1st. */
  cashDeployment?: { month: string; fraction: number; status: "none" | "half" | "full"; entries: { id: string; date: string; portion: "full" | "half" }[] };
  /** App-computed cash score, run in shadow beside the model's score (app/lib/cash-score.ts). */
  cashScoreComputed?: import("./cash-score").ComputedCashScore | null;
  cashDeploymentCall?: {
    action: "DEPLOY" | "DEPLOY_PARTIAL" | "WAIT";
    score: number; // 0-100; higher = better day to deploy
    window: string; // ≤ 12 words — e.g. "Deploy now" / "Wait 3-5 trading days" / "Next 1-2 sessions"
    reason: string; // 1 sentence ≤ 25 words — what tipped the call
    triggersMet: string[]; // 0-4 short bullets of what's working
    triggersMissing: string[]; // 0-4 short bullets of what's missing
    newtonPersistence?: string; // 1 line on Newton's 30-day pattern; omitted if no notes
  };
};

export type ScoreResponse = {
  ticker: string;
  name: string;
  sector: string;
  beta: number;
  scores: Partial<Scores>;
  explanations: ScoreExplanations;
  notes: string;
  healthData?: HealthData;
  technicals?: TechnicalIndicators;
  riskAlert?: RiskAlert;
};
