/**
 * The choices offered on the page when a dropped file could not be placed by
 * its name. Pure (the page imports it). `subject` is the email subject the
 * file is filed under; `{T}` is the ticker or fund code the person types.
 */
export const DESTINATIONS: { id: string; label: string; subject: string; needs?: "ticker" }[] = [
  { id: "strategy-rbc", label: "Strategist report · RBC", subject: "Strategy: RBC" },
  { id: "strategy-jpm", label: "Strategist report · J.P. Morgan", subject: "Strategy: JPM" },
  { id: "strategy-other", label: "Strategist report · another firm", subject: "Strategy: Other" },
  { id: "technical-rbc", label: "Technical report · RBC (Sluymer, PAG)", subject: "Technical: RBC" },
  { id: "technical-other", label: "Technical report · another firm", subject: "Technical: Other" },
  { id: "fx-rbc", label: "Currency report · RBC", subject: "FX: RBC" },
  { id: "sia-action", label: "SIA equity action call (asset class ranks)", subject: "Strategy: Other – SIA – Equity Action Call" },
  { id: "newton", label: "Mark Newton daily note", subject: "Newton" },
  { id: "lee", label: "Tom Lee daily note", subject: "Lee" },
  { id: "analyst-rbc", label: "RBC report on a stock", subject: "Analyst Report: {T} RBC", needs: "ticker" },
  { id: "analyst-jpm", label: "J.P. Morgan report on a stock", subject: "Analyst Report: {T} JPM", needs: "ticker" },
  { id: "analyst-morningstar", label: "Morningstar report on a stock or fund", subject: "Analyst Report: {T} MORNINGSTAR", needs: "ticker" },
  { id: "sia", label: "SIA rankings", subject: "SIA" },
  { id: "marketedge", label: "MarketEdge", subject: "MarketEdge" },
  { id: "fundstrat-top", label: "List · Fundstrat Large-Cap Top Ideas", subject: "Fundstrat Top" },
  { id: "fundstrat-bottom", label: "List · Fundstrat Large-Cap Bottom Ideas", subject: "Fundstrat Bottom" },
  { id: "fundstrat-smid-top", label: "List · Fundstrat SMID Top Ideas", subject: "Fundstrat SMID Top" },
  { id: "fundstrat-smid-bottom", label: "List · Fundstrat SMID Bottom Ideas", subject: "Fundstrat SMID Bottom" },
  { id: "rbc-canadian", label: "List · RBC Canadian Focus List", subject: "RBC Canadian" },
  { id: "rbc-us", label: "List · RBC US Focus List", subject: "RBC US" },
  { id: "rbc-smallcap", label: "List · RBC Canadian Small Cap Conviction List", subject: "RBC Small Cap" },
  { id: "rbccm-few", label: "List · RBCCM Canadian FEW Portfolio", subject: "RBCCM FEW" },
  { id: "jpm-focus", label: "List · J.P. Morgan US Analyst Focus List", subject: "JPM Focus" },
  { id: "vlist", label: "List · Veritas V-List", subject: "V-List" },
  { id: "alpha-picks", label: "List · Seeking Alpha: Alpha Picks", subject: "Alpha Picks" },
];

/**
 * How to name a file so the drop box places it without asking. Shown on the
 * page, and every `example` is checked by a test against the real rules
 * (tests/intake-route.test.ts), so this table cannot drift from them.
 */
export type NamingRule = { goesTo: string; rule: string; example: string };
export const NAMING: { group: string; note?: string; rules: NamingRule[] }[] = [
  {
    group: "Strategists and technicians",
    note: "the words can be anywhere in the name",
    rules: [
      { goesTo: "Sara Mahaffy · RBC Canadian Compass", rule: "includes Canadian Compass", example: "RBCCM_Canadian_Compass_11.27.26.pdf" },
      { goesTo: "Lori Calvasina · RBC The Pulse of the Market", rule: "includes Pulse of the Market", example: "RBCCM_The_Pulse_of_the_Market_11.27.26.pdf" },
      { goesTo: "Michael Cembalest · J.P. Morgan", rule: "includes Eye on the Market", example: "JPM - Eye on the Market.pdf" },
      { goesTo: "Dubravko Lakos-Bujas · J.P. Morgan", rule: "includes JPM and US Equity Strategy", example: "JPM_US_Equity_Strategy_Outlook.pdf" },
      { goesTo: "Robert Sluymer · RBC technical and PAG", rule: "includes Trend & Cycle, The Long View or Sluymer", example: "Trend & Cycle Roadmap Nov 25.pdf" },
      { goesTo: "SIA equity action call", rule: "includes Asset Class Rank", example: "SIA Asset Class Rank.png" },
      { goesTo: "Tom Lee daily note", rule: "starts with Lee, or keep Fundstrat's own name", example: "Lee 2026-12-01.pdf" },
      { goesTo: "Mark Newton daily note", rule: "starts with Newton, or keep Fundstrat's own name", example: "Newton 2026-12-01.pdf" },
      { goesTo: "RBC currency forecast", rule: "includes RBC and Currency", example: "RBC Currency Report Card.pdf" },
      { goesTo: "Any other strategy report", rule: "starts with Strategy - then the firm (RBC, JPM or Other)", example: "Strategy - Other - BCA - 2027 Outlook.pdf" },
      { goesTo: "Any other technical report", rule: "starts with Technical - then the firm", example: "Technical - JPM - Chart Book.pdf" },
    ],
  },
  {
    group: "Stocks and funds",
    rules: [
      { goesTo: "RBC report on a stock", rule: "TICKER_RBC", example: "AVGO_RBC.pdf" },
      { goesTo: "J.P. Morgan report on a stock", rule: "TICKER_JPM", example: "AVGO_JPM.pdf" },
      { goesTo: "Morningstar report on a stock or fund", rule: "TICKER_MORN, or CODE - Morningstar", example: "FID5982 - Morningstar.pdf" },
      { goesTo: "SIA rankings", rule: "keep SIA's own file name, or start with SIA", example: "SIAChartsTableExport-15.csv" },
      { goesTo: "MarketEdge", rule: "keep the ChartScout file name", example: "ChartScout Likes-7.csv" },
      { goesTo: "RBC Equate rankings", rule: "keep RBC's own file name", example: "RBC EQUATE Model Ranks - Canada All Cap - 20261127.xlsx" },
    ],
  },
  {
    group: "Research lists",
    note: "the name must START with these words",
    rules: [
      { goesTo: "Fundstrat Large-Cap Top Ideas", rule: "Fundstrat Top", example: "Fundstrat Top.png" },
      { goesTo: "Fundstrat Large-Cap Bottom Ideas", rule: "Fundstrat Bottom", example: "Fundstrat Bottom.png" },
      { goesTo: "Fundstrat SMID Top Ideas", rule: "Fundstrat SMID Top", example: "Fundstrat SMID Top.png" },
      { goesTo: "Fundstrat SMID Bottom Ideas", rule: "Fundstrat SMID Bottom", example: "Fundstrat SMID Bottom.png" },
      { goesTo: "RBC Canadian Focus List", rule: "RBC Canadian", example: "RBC Canadian Dec.png" },
      { goesTo: "RBC US Focus List", rule: "RBC US", example: "RBC US Dec.png" },
      { goesTo: "RBC Canadian Small Cap Conviction List", rule: "RBC Small Cap", example: "RBC Small Cap Dec.pdf" },
      { goesTo: "RBCCM Canadian FEW Portfolio", rule: "RBCCM FEW", example: "RBCCM FEW.png" },
      { goesTo: "J.P. Morgan US Analyst Focus List", rule: "JPM Focus", example: "JPM Focus.png" },
      { goesTo: "Veritas V-List", rule: "V-List", example: "V-List Dec.pdf" },
      { goesTo: "Seeking Alpha: Alpha Picks", rule: "Alpha Picks", example: "Alpha Picks.png" },
    ],
  },
];
