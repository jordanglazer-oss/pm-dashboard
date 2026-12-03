/**
 * Signal grid settings (Nov 26 2026 team session) — THE ONE PLACE the team
 * tunes. Every threshold and metric list used by the Holdings and Ideas
 * signal grid is here; nothing is hard-coded in the calculation or the page.
 *
 * Nov 27 2026: figures shown in every cell, a neutral band on comparisons,
 * freshness limits, the Valuation / Quality & Growth split and 52-week bands.
 *
 * All values are PLACEHOLDERS until the team confirms them (see
 * docs/background-systems-record.md). Changing a number here changes the
 * Positive / Neutral / Negative shown, nothing else: the grid is read-only,
 * stores nothing, and never feeds a score, a weight or a trade.
 */

export const SIGNAL_CONFIG = {
  /** Street target vs price (a row inside Analysts): positive above, negative below. */
  upside: { positiveAbovePct: 10, negativeBelowPct: 0 },

  /** Estimate revisions (a row inside Analysts): 30-day revisions, net (up − down) as a share of the analyst count. */
  analyst: { positiveAboveShare: 0.1, negativeBelowShare: -0.1, minAnalysts: 3 },

  /** Analysts (one signal): street target vs price, revision trend, RBC, J.P. Morgan — counted like fundamentals. */
  analysts: { minChecks: 2, netForPositive: 2, netForNegative: -2 },

  /** Relative strength: SIA SMAX, 0 to 10. */
  relStrength: { positiveAtOrAbove: 7, negativeAtOrBelow: 3 },

  /**
   * Comparisons (a multiple against the market, the sector or the company's
   * own average): within this band either side reads NEUTRAL; cheaper than
   * the band reads positive, dearer reads negative.
   */
  neutralBandPct: 10,

  /**
   * Freshness: an input older than this many days is greyed and labelled with
   * its date. Analyst reports (RBC, J.P. Morgan) are issued about quarterly,
   * so they use their own, longer limit.
   */
  staleAfterDays: 7,
  reportStaleAfterDays: 120,

  /**
   * Forward P/E = price ÷ consensus EPS for the next 12 months. It is left out
   * when it is outside this range of the trailing P/E, which usually means the
   * price and the estimates are in different currencies.
   */
  forwardPeSanity: { minOfTrailing: 0.4, maxOfTrailing: 1.6 },

  /**
   * Own history: every "vs its own 5-year average" row is computed by the
   * dashboard from a monthly FactSet history, the same way for every name.
   * A month outside these limits (a loss, or a near-zero denominator) is left
   * out of the median and the average; a comparison needs `minMonths` usable
   * months. Histories are monthly data, so each name's is pulled again every
   * `refreshDays`; `minDistinct` rejects a "history" that is the same value at
   * every date (a formula that ignored the date).
   */
  history: {
    /**
     * OFF (2026-11-30): the automatic 5-year history pull is switched off. On the
     * preview FactSet left every time-series request QUEUED past 20 s and the
     * relay answered 429 "API rate limit exceeded" once several ran side by
     * side; the same relay and credentials serve the live site's scoring and
     * nightly estimates. Turn it back on only after /api/admin/signal-history-check
     * shows a request completing, and keep it to one request at a time.
     */
    autoFill: false,
    /**
     * OFF (2026-12-02): FactSet refuses every dated request on our account ("does not have permission
     * to use the backTestDate parameter"). While false the nightly job skips its FactSet step, so the
     * shared relay is not sent requests that are certain to be refused; the SEC-filings history still
     * runs. Turn on when FactSet confirms the permission (the admin run link works either way).
     */
    factsetDatedAllowed: false,
    years: 5,
    minMonths: 24,
    /** From this many usable months up to `minMonths` the comparison is shown marked "short history"; under it there is none. A starting value. */
    shortMinMonths: 12,
    refreshDays: 7,
    minDistinct: 3,
    limits: {
      trailingPe: { above: 0, below: 150 },
      forwardPe: { above: 0, below: 150 },
      evEbitda: { above: 0, below: 100 },
      pFcf: { above: 0, below: 200 },
    },
  },

  /**
   * Currency. USD and CAD figures are converted at the day's USD/CAD; any other
   * pair reads "source pending". `priceCheckPct`: when the price on file and
   * FactSet's price for the same listing differ by more than this, the
   * difference is shown beside the street-target row.
   */
  currency: { priceCheckPct: 10 },

  /**
   * Fundamentals: each metric reads positive / negative / neutral on its own;
   * the signal is positive when (positives − negatives) ≥ `netForPositive`,
   * negative when ≤ `netForNegative`, and "No data" when fewer than
   * `minMetrics` have data. `better` says which direction is good.
   * `group` is where the metric sits when Fundamentals is SPLIT in two
   * (Valuation / Quality & Growth). `band: true` = a comparison judged by
   * `neutralBandPct` above instead of its own thresholds.
   */
  fundamentals: {
    minMetrics: 4,
    netForPositive: 2,
    netForNegative: -2,
    /** The two signals shown when the split is switched on. */
    split: {
      valuation: { minMetrics: 2, netForPositive: 2, netForNegative: -2 },
      quality: { minMetrics: 3, netForPositive: 2, netForNegative: -2 },
    },
    metrics: [
      // Valuation
      { id: "peVsMarket", group: "valuation", label: "Trailing P/E vs the market", better: "lower", band: true, positive: 0, negative: 0, unit: "% vs market" },
      { id: "peVsIndustry", group: "valuation", label: "Trailing P/E vs its sector median", better: "lower", band: true, positive: 0, negative: 0, unit: "% vs sector" },
      { id: "trailingPeVsOwn5y", group: "valuation", label: "Trailing P/E vs its own 5-year average", better: "lower", band: true, positive: 0, negative: 0, unit: "% vs own" },
      { id: "peVsOwn5y", group: "valuation", label: "Forward P/E vs its own 5-year average", better: "lower", band: true, positive: 0, negative: 0, unit: "% vs own" },
      { id: "evEbitdaVsOwn5y", group: "valuation", label: "EV/EBITDA vs its own 5-year average", better: "lower", band: true, positive: 0, negative: 0, unit: "% vs own" },
      { id: "pFcfVsOwn5y", group: "valuation", label: "Price to free cash flow vs its own 5-year average", better: "lower", band: true, positive: 0, negative: 0, unit: "% vs own" },
      { id: "peg", group: "valuation", label: "PEG ratio", better: "lower", band: false, positive: 1.5, negative: 3, unit: "x" },
      // Quality & Growth
      { id: "revenueGrowth", group: "quality", label: "Revenue growth, last 12 months", better: "higher", band: false, positive: 8, negative: 0, unit: "%" },
      { id: "epsGrowth", group: "quality", label: "Earnings growth, next 12 months (consensus)", better: "higher", band: false, positive: 8, negative: 0, unit: "%" },
      { id: "operMargin", group: "quality", label: "Operating margin", better: "higher", band: false, positive: 15, negative: 5, unit: "%" },
      { id: "fcfMargin", group: "quality", label: "Free cash flow margin", better: "higher", band: false, positive: 10, negative: 0, unit: "%" },
      { id: "roic", group: "quality", label: "Return on invested capital", better: "higher", band: false, positive: 12, negative: 6, unit: "%" },
      { id: "interestCoverage", group: "quality", label: "Interest coverage (operating income ÷ interest)", better: "higher", band: false, positive: 6, negative: 2, unit: "x" },
      { id: "leverage", group: "quality", label: "Net debt ÷ EBITDA", better: "lower", band: false, positive: 1.5, negative: 3.5, unit: "x" },
    ],
  },

  /**
   * Medians: fewest usable P/Es needed to form one (S&P 500, TSX 60, a
   * sector). A sector median built from `broadSectorNames` or more companies
   * is called "broad" on the page (Quanta against every industrial).
   */
  medians: { minUs: 100, minCanada: 30, minSector: 8, broadSectorNames: 40 },

  /** Technicals: same counting rule as fundamentals. */
  technicals: {
    minChecks: 3,
    netForPositive: 2,
    netForNegative: -2,
    rsi: { overbought: 70, oversold: 30 },
    /** Distance below the 52-week high, in %: within the first = positive, beyond the second = negative, between = neutral. */
    high52: { positiveWithinPct: 10, negativeBeyondPct: 30 },
    /** MarketEdge opinion. */
    marketEdge: { positive: "long", negative: "avoid" },
  },

  /** Ideas: a name off every source list for this many days leaves the active view (unless pinned). */
  /** `thematicDays`: a thematic outlook's positive mention counts on Ideas for this long after the report's date (a starting value). */
  ideas: { dropAfterDays: 90, thematicDays: 365 },
} as const;

export type SignalConfig = typeof SIGNAL_CONFIG;
