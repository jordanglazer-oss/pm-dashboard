// ── PIM Model Types ──

export type PimAssetClass = "fixedIncome" | "equity" | "alternative";

export type PimHolding = {
  name: string;
  symbol: string;
  currency: "CAD" | "USD";
  assetClass: PimAssetClass;
  weightInClass: number; // weight within the asset class (e.g., 0.5 = 50% of fixed income)
  /** A PM-set weight (Review commit). The rebalance rule SKIPS a pinned stock —
   *  it keeps weightInClass instead of being re-pinned to the per-stock
   *  constant — until the pin is released. Funds never need one. */
  pinned?: { weightInClass: number; month: string; at: string };
  /** Equity bucket recorded ON the model (Stage changes apply / the re-tag
   *  tool). Read before the pm:stocks designation everywhere, so a holding's
   *  bucket can't drift with the stock list (a stale tab, a missing record). */
  bucket?: EquityBucket;
};

export type PimProfileWeights = {
  cash: number;
  fixedIncome: number;
  equity: number;
  alternatives: number;
};

export type PimProfileType = "conservative" | "balanced" | "growth" | "allEquity" | "alpha" | "core" | "thematic" | "stocks";
export type AppendixProfileType = PimProfileType;

// ── Appendix: Immutable Daily Value Ledger ──

export type AppendixDailyValue = {
  date: string;       // YYYY-MM-DD
  value: number;      // cumulative index value
  dailyReturn: number; // daily % change
  addedAt: string;    // ISO timestamp when this entry was recorded
};

export type AppendixModelLedger = {
  profile: AppendixProfileType;
  entries: AppendixDailyValue[];
};

export type AppendixData = {
  ledgers: AppendixModelLedger[];
};

export type PimModelGroup = {
  id: string;
  name: string;
  profiles: Partial<Record<PimProfileType, PimProfileWeights>>;
  cadSplit: number; // fraction of cash in CAD (0-1)
  usdSplit: number; // fraction of cash in USD (0-1)
  holdings: PimHolding[];
};

// Computed holding row for display
export type PimComputedHolding = PimHolding & {
  weightInPortfolio: number; // weightInClass × asset class allocation (target)
  cadModelWeight: number | null; // for CAD currency holdings
  usdModelWeight: number | null; // for USD currency holdings
  liveWeight?: number; // current drifted weight based on price changes
  driftBps?: number; // drift in basis points (live - target)
  currentPrice?: number; // latest price
  rebalancePrice?: number; // price at last rebalance
  // Sleeve-aggregated drifted weight: equal-weighted within each sleeve
  // (alpha vs core), where the sleeve totals scale by Alpha-Model return
  // and per-group Core-sleeve return since the group's last rebalance.
  // Equity-only; FI/alts/locked equity stay at weightInPortfolio.
  // Undefined when the group has no lastRebalance or no perf data yet.
  dynamicWeight?: number;
};

export type PimModelData = {
  groups: PimModelGroup[];
  lastUpdated?: string;
  /** Server-stamped on every write of pm:pim-models. A PUT carrying a stale
   *  revision is refused (409) so an old tab cannot overwrite a newer model. */
  revision?: number;
  /** Three-bucket equity model (Core / Thematic / Alpha), set by a Stage
   *  changes apply and adjustable the same way. Shares of the PIM equity
   *  class. While present, ongoing trades re-split the Alpha bucket: every
   *  unpinned stock = (alpha − pinned stocks) / count of PIM's unpinned stocks,
   *  in every model; Thematic funds hold; Core absorbs the rest
   *  (app/lib/sleeve-targets.ts). Absent → the old fixed 1.82% per-stock rule. */
  sleeveTargets?: SleeveTargets;
};

export type EquityBucket = "core" | "thematic" | "alpha";
export type SleeveTargets = {
  core: number;
  thematic: number;
  alpha: number;
  /** ISO time the targets took effect (the apply). */
  since: string;
};

// ── Performance Tracking ──

export type PimDailyReturn = {
  date: string; // YYYY-MM-DD
  value: number; // cumulative index value (starts at 100)
  dailyReturn: number; // daily % change
  /** When true, this entry has been pinned by an admin recompute /
   *  anchor operation and should NOT be popped or recomputed by
   *  /api/update-daily-value's recalc-window loop. Set by anchor-ytd
   *  on the last entry it writes per profile. */
  anchored?: boolean;
};

export type PimModelPerformance = {
  groupId: string;
  profile: PimProfileType;
  history: PimDailyReturn[];
  lastUpdated: string;
};

export type PimPerformanceData = {
  models: PimModelPerformance[];
  lastUpdated: string;
  /**
   * YYYY-MM-DD (ET). Set after a full 2-day recalc runs with the market open,
   * i.e. once yesterday's entry is considered finalized for the current session.
   * Used to gate same-day refreshes to a lighter "today-only" path.
   * Optional so pre-existing Redis payloads remain valid.
   */
  yesterdayFinalizedOn?: string;
};

// ── Position / Holdings Data ──

export type PimPosition = {
  symbol: string;
  units: number; // shares or fund units held
  costBasis: number; // average cost per unit in account currency
};

export type PimPortfolioPositions = {
  groupId: string;
  profile: PimProfileType;
  positions: PimPosition[];
  cashBalance: number; // cash & dividends
  lastUpdated: string;
};

// ── Portfolio State (rebalance snapshots, transactions) ──

export type PimRebalanceSnapshot = {
  date: string; // ISO date of rebalance
  prices: Record<string, number>; // symbol → price at rebalance time
};

export type PimTransaction = {
  id: string;
  date: string; // ISO datetime
  groupId: string;
  type: "rebalance" | "buy" | "sell" | "switch";
  symbol: string;
  direction: "buy" | "sell";
  price: number; // execution price entered by user
  targetWeight: number; // model target weight at time of trade
  notes?: string;
  pairedWith?: string; // for switch: the other symbol in the pair
  // Two-phase settlement for mutual funds (NAV lag)
  status?: "settled" | "pending"; // defaults to "settled" for backward compat
  targetAmount?: number; // dollar amount for pending mutual fund trades (CAD)
  profile?: PimProfileType; // which profile this transaction belongs to
  settledAt?: string; // ISO datetime when pending trade was settled
  /** A fund buy recorded at the latest price, waiting for the trade day's own
   *  price (fund-price-confirm.ts). `books` = units it added per book. */
  provisional?: { price: number; day: string; books?: { profile: string; units: number; unitsAfter: number }[]; problem?: string };
  /** The published price has replaced the estimate. */
  priceConfirmed?: { estimate: number; navDate: string; at: string; source: "feed" | "hand" };
};

export type PimModelGroupState = {
  groupId: string;
  lastRebalance: PimRebalanceSnapshot | null;
  trackingStart: PimRebalanceSnapshot | null; // for forward performance
  transactions: PimTransaction[];
};

export type PimPortfolioState = {
  groupStates: PimModelGroupState[];
  lastUpdated: string;
};
