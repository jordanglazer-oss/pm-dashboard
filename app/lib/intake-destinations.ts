/**
 * The choices offered on the page when a dropped file could not be placed by
 * its name. Pure (the page imports it). `subject` is the email subject the
 * file is filed under; `{T}` is the ticker or fund code the person types.
 */
export const DESTINATIONS: { id: string; label: string; subject: string; needs?: "ticker" }[] = [
  { id: "strategy-rbc", label: "Strategist report · RBC", subject: "Strategy: RBC" },
  { id: "strategy-jpm", label: "Strategist report · J.P. Morgan", subject: "Strategy: JPM" },
  { id: "strategy-other", label: "Strategist report · another firm", subject: "Strategy: Other" },
  { id: "outlook-rbc", label: "Year-ahead outlook · RBC", subject: "Outlook: RBC" },
  { id: "outlook-jpm", label: "Year-ahead outlook · J.P. Morgan", subject: "Outlook: JPM" },
  { id: "outlook-fundstrat", label: "Year-ahead outlook · Fundstrat (Newton or Lee: keep the name in the file name)", subject: "Outlook: Fundstrat" },
  { id: "outlook-other", label: "Year-ahead outlook · another firm", subject: "Outlook: Other" },
  { id: "thematic", label: "Thematic outlook (its own block; the file name is its title)", subject: "Thematic Outlook" },
  { id: "technical-rbc", label: "Technical report · RBC (Sluymer, PAG)", subject: "Technical: RBC" },
  { id: "technical-other", label: "Technical report · another firm", subject: "Technical: Other" },
  { id: "fx-rbc", label: "Currency report · RBC", subject: "FX: RBC" },
  { id: "bienville", label: "Strategist report · Bienville Capital", subject: "Strategy: Other – Bienville Capital" },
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
 * ONE guide for both ways in (Dec 2026): for each thing the dashboard takes,
 * how to NAME the file to drop it on the page, and the SUBJECT to type to
 * email it. Shown on the Inbox. Every `example` is checked by a test against
 * the real file-name rules, and every `email` against the real subject rules
 * (tests/intake-route.test.ts), so this table cannot drift from them.
 *
 * `rule` / `example` absent = it cannot be dropped (it is an email, not a file).
 * `keepSubject` = forward the email as it arrived, subject untouched.
 */
export type NamingRule = { goesTo: string; rule?: string; example?: string; email: string; keepSubject?: boolean; attach: string };
const REPORT = "PDF or screenshot";
const LIST = "Screenshot or PDF";
export const NAMING: { group: string; note?: string; rules: NamingRule[] }[] = [
  {
    group: "Strategists and technicians",
    note: "file name: the words can be anywhere",
    rules: [
      { goesTo: "Sara Mahaffy · RBC Canadian Compass", rule: "includes Canadian Compass", example: "RBCCM_Canadian_Compass_11.27.26.pdf", email: "Strategy: RBC – Canadian Compass", attach: REPORT },
      { goesTo: "Lori Calvasina · RBC The Pulse of the Market", rule: "includes Pulse of the Market", example: "RBCCM_The_Pulse_of_the_Market_11.27.26.pdf", email: "Strategy: RBC – The Pulse of the Market", attach: REPORT },
      { goesTo: "Michael Cembalest · J.P. Morgan", rule: "includes Eye on the Market", example: "JPM - Eye on the Market.pdf", email: "Strategy: JPM – Eye on the Market", attach: REPORT },
      { goesTo: "Dubravko Lakos-Bujas · J.P. Morgan", rule: "includes JPM and US Equity Strategy", example: "JPM_US_Equity_Strategy_Outlook.pdf", email: "Strategy: JPM – US Equity Strategy", attach: REPORT },
      { goesTo: "Robert Sluymer · RBC technical and PAG", rule: "includes Trend & Cycle, The Long View or Sluymer", example: "Trend & Cycle Roadmap Nov 25.pdf", email: "Technical: RBC", attach: REPORT },
      { goesTo: "Bienville Capital", rule: "includes Bienville", example: "Bienville Capital - Market Commentary.pdf", email: "Strategy: Other – Bienville Capital – Title", attach: REPORT },
      { goesTo: "SIA equity action call", rule: "includes Asset Class Rank", example: "SIA Asset Class Rank.png", email: "Strategy: Other – SIA – Equity Action Call", attach: "Screenshot of the rank table" },
      { goesTo: "Tom Lee daily note", rule: "starts with Lee, or keep Fundstrat's own name", example: "Lee 2026-12-01.pdf", email: "Lee", attach: "The note's PDF, or its text in the email" },
      { goesTo: "Mark Newton daily note", rule: "starts with Newton, or keep Fundstrat's own name", example: "Newton 2026-12-01.pdf", email: "Newton", attach: "The note's PDF, or its text in the email" },
      { goesTo: "RBC currency forecast", rule: "includes RBC and Currency", example: "RBC Currency Report Card.pdf", email: "FX: RBC", attach: REPORT },
      { goesTo: "Any other strategy report", rule: "starts with Strategy - then the firm (RBC, JPM or Other)", example: "Strategy - Other - BCA - 2027 Outlook.pdf", email: "Strategy: Other – Firm – Title", attach: REPORT },
      { goesTo: "Any other technical report", rule: "starts with Technical - then the firm", example: "Technical - JPM - Chart Book.pdf", email: "Technical: JPM – Title", attach: REPORT },
    ],
  },
  {
    group: "Thematic outlooks",
    note: "one block per report, kept two years with the whole PDF; stocks it favours show on Ideas",
    rules: [
      { goesTo: "Thematic outlook", rule: "starts with Thematic Outlook - then the report name (the block's title)", example: "Thematic Outlook - RBC Imagine - Physical AI.pdf", email: "Thematic Outlook: RBC Imagine - Physical AI", attach: "The PDF" },
    ],
  },
  {
    group: "Year-ahead outlooks",
    note: "kept a year, with the whole PDF. Two strategists at one firm: put the strategist's name after the firm, so each is compared with their own previous outlook",
    rules: [
      { goesTo: "Year-ahead outlook, named by the firm", rule: "includes the year and Outlook, or Year Ahead", example: "RBC 2027 Global Investment Outlook.pdf", email: "Outlook: RBC – 2027 Global Investment Outlook", attach: "The PDF" },
      { goesTo: "Mark Newton's year-ahead outlook (Fundstrat)", rule: "Outlook - Fundstrat - Newton - then the title", example: "Outlook - Fundstrat - Newton - 2027 Technical Outlook.pdf", email: "Outlook: Fundstrat – Newton – 2027 Technical Outlook", attach: "The PDF" },
      { goesTo: "Tom Lee's year-ahead outlook (Fundstrat)", rule: "Outlook - Fundstrat - Lee - then the title", example: "Outlook - Fundstrat - Lee - 2027 Outlook.pdf", email: "Outlook: Fundstrat – Lee – 2027 Outlook", attach: "The PDF" },
      { goesTo: "Any other year-ahead outlook", rule: "starts with Outlook - then the firm (RBC, JPM or Other)", example: "Outlook - Other - BCA - 2027.pdf", email: "Outlook: Other – Firm – Title", attach: "The PDF" },
    ],
  },
  {
    group: "Stocks and funds",
    rules: [
      { goesTo: "RBC report on a stock", rule: "TICKER_RBC", example: "AVGO_RBC.pdf", email: "Analyst Report: AVGO", attach: "PDF named as in the example" },
      { goesTo: "J.P. Morgan report on a stock", rule: "TICKER_JPM", example: "AVGO_JPM.pdf", email: "Analyst Report: AVGO", attach: "PDF named as in the example" },
      { goesTo: "Morningstar report on a stock or fund", rule: "TICKER_MORN, or CODE - Morningstar", example: "FID5982 - Morningstar.pdf", email: "Analyst Report: FID5982", attach: "PDF named as in the example" },
      { goesTo: "SIA rankings", rule: "keep SIA's own file name, or start with SIA", example: "SIAChartsTableExport-15.csv", email: "SIA", attach: "The SIA CSV exports" },
      { goesTo: "MarketEdge", rule: "keep the ChartScout file name", example: "ChartScout Likes-7.csv", email: "MarketEdge", attach: "The ChartScout Likes CSV" },
      { goesTo: "RBC Equate rankings", rule: "keep RBC's own file name", example: "RBC EQUATE Model Ranks - Canada All Cap - 20261127.xlsx", email: "RBC's weekly email", keepSubject: true, attach: "Its spreadsheets, as sent" },
      { goesTo: "FactSet alerts", email: "The alert email", keepSubject: true, attach: "Nothing: forward it unchanged" },
      { goesTo: "News about a stock", email: "News: AVGO then the headline", attach: "Nothing: paste the text; ticker in CAPITALS" },
    ],
  },
  {
    group: "Research lists",
    note: "file name: must START with these words",
    rules: [
      { goesTo: "Fundstrat Large-Cap Top Ideas", rule: "Fundstrat Top", example: "Fundstrat Top.png", email: "Fundstrat Top", attach: LIST },
      { goesTo: "Fundstrat Large-Cap Bottom Ideas", rule: "Fundstrat Bottom", example: "Fundstrat Bottom.png", email: "Fundstrat Bottom", attach: LIST },
      { goesTo: "Fundstrat SMID Top Ideas", rule: "Fundstrat SMID Top", example: "Fundstrat SMID Top.png", email: "Fundstrat SMID Top", attach: LIST },
      { goesTo: "Fundstrat SMID Bottom Ideas", rule: "Fundstrat SMID Bottom", example: "Fundstrat SMID Bottom.png", email: "Fundstrat SMID Bottom", attach: LIST },
      { goesTo: "RBC Canadian Focus List", rule: "RBC Canadian", example: "RBC Canadian Dec.png", email: "RBC Canadian", attach: LIST },
      { goesTo: "RBC US Focus List", rule: "RBC US", example: "RBC US Dec.png", email: "RBC US", attach: LIST },
      { goesTo: "RBC Canadian Small Cap Conviction List", rule: "RBC Small Cap", example: "RBC Small Cap Dec.pdf", email: "RBC Small Cap", attach: LIST },
      { goesTo: "RBCCM Canadian FEW Portfolio", rule: "RBCCM FEW", example: "RBCCM FEW.png", email: "RBCCM FEW", attach: LIST },
      { goesTo: "J.P. Morgan US Analyst Focus List", rule: "JPM Focus", example: "JPM Focus.png", email: "JPM Focus", attach: LIST },
      { goesTo: "Veritas V-List", rule: "V-List", example: "V-List Dec.pdf", email: "V-List", attach: LIST },
      { goesTo: "Seeking Alpha: Alpha Picks", rule: "Alpha Picks", example: "Alpha Picks.png", email: "Alpha Picks", attach: LIST },
    ],
  },
];
