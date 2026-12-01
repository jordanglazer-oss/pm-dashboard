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
