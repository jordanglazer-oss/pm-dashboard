/**
 * Morningstar Portfolio X-Ray reader (Dec 2026). Pure, no I/O.
 *
 * The team's call (2026-12-11): the client side of a Client Report comparison
 * comes from Morningstar, not from the dashboard's own look-through. The PM
 * builds the client's portfolio in Morningstar, prints the Portfolio X-Ray to
 * PDF and uploads it; this file reads the figures out of its text layer so
 * the report can show them in our own layout.
 *
 * The X-Ray has a clean text layer with one table row per line, so this is a
 * plain line parser: no model call, no guessing. A figure that is not found
 * stays null / absent and `checkXRay` says so. Nothing is rescaled.
 */

export type Pair = { portfolio: number | null; benchmark: number | null };
export type XRayRow = { label: string } & Pair;

export type XRayHolding = {
  name: string;
  currency: string;
  /** Ticker for a stock / ETF, Morningstar's fund id for a mutual fund. */
  code: string;
  /** ST, MF, ETF as printed. */
  type: string;
  /** Date of the fund's own portfolio, when it is a fund (ISO). */
  fundDate: string | null;
  pct: number;
  value: number | null;
};

export type XRayUnderlying = {
  name: string;
  currency: string;
  type: string;
  sector: string | null;
  country: string | null;
  pct: number;
};

export type XRayReport = {
  source: "morningstar-xray";
  /** The portfolio's name as typed in Morningstar (header line). */
  title: string;
  /** Morningstar's release date for the data (ISO), e.g. 2026-11-30. */
  asOf: string | null;
  portfolioValue: number | null;
  avgFundMer: number | null;
  avgFundFer: number | null;
  estAnnualFundExpense: number | null;
  portfolioYield: number | null;
  benchmark: string | null;
  assetAllocation: XRayRow[];
  sectors: XRayRow[];
  regions: XRayRow[];
  countries: { country: string; pct: number }[];
  equityStyle: XRayRow[];
  topUnderlying: XRayUnderlying[];
  trailingReturns: { period: string; portfolio: number | null; vsBenchmark: number | null }[];
  /** 1, 3, 5 and 10 year columns, in that order. */
  risk: { label: string; values: (number | null)[] }[];
  holdings: XRayHolding[];
  /** "Total: N Holdings" as printed. */
  holdingsStated: number | null;
};

const NUM = "(-?[\\d,]+(?:\\.\\d+)?|—|-)";

function num(s: string | undefined): number | null {
  if (s == null) return null;
  const t = s.replace(/[$,%\s]/g, "");
  if (!t || t === "—" || t === "-") return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** "11-30-2026" → "2026-11-30". */
function isoDate(mdy: string | undefined): string | null {
  const m = (mdy || "").match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

const ASSET_CLASSES = ["Cash", "Canadian Equity", "US Equity", "International Equity", "Fixed Income", "Other/Not Classified"];

/** Morningstar's sector names as printed in the underlying-holdings table. */
const FULL_SECTORS = [
  "Basic Materials", "Consumer Cyclical", "Financial Services", "Real Estate",
  "Communication Services", "Energy", "Industrials", "Technology",
  "Consumer Defensive", "Healthcare", "Utilities",
];

const SECTOR_ROWS = [
  "Cyclical", "Basic Matls", "Consumer Cycl", "Financial Svs", "Real Estate",
  "Sensitive", "Commun Svs", "Energy", "Industrials", "Technology",
  "Defensive", "Consumer Def", "Healthcare", "Utilities", "Not Classified",
];

const REGION_ROWS = [
  "Greater Europe", "United Kingdom", "Europe-Developed", "Europe-Emerging", "Africa/Middle East",
  "Greater Asia", "Japan", "Australasia", "Asia-Developed", "Asia-Emerging",
  "Americas", "Canada", "United States", "Latin America", "Not Classified",
];

const STYLE_ROWS = ["Average Market Cap ($mil)", "Price/Earnings", "Price/Book", "Price/Sales", "Price/Cash Flow"];
const RISK_ROWS = ["Standard Deviation", "Mean", "Sharpe Ratio", "Alpha", "Beta", "R-Squared", "Information Ratio", "Tracking Error"];
const PERIODS = ["3 Month", "6 Month", "1 Year", "3 Year", "5 Year", "10 Year", "YTD"];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Lines between a heading that starts with `from` and the next line starting with any of `to`. */
function between(lines: string[], from: string, to: string[]): string[] {
  const start = lines.findIndex((l) => l.startsWith(from));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (to.some((t) => lines[i].startsWith(t))) break;
    out.push(lines[i]);
  }
  return out;
}

/** Rows "<glyph?> <label> <portfolio> <benchmark>" for a known list of labels, in the order printed. */
function pairRows(lines: string[], labels: string[]): XRayRow[] {
  const out: XRayRow[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    for (const label of labels) {
      const m = l.match(new RegExp(`^(?:\\S{1,2}\\s)?${esc(label)}\\s+${NUM}\\s+${NUM}$`));
      if (m && !seen.has(label)) {
        seen.add(label);
        out.push({ label, portfolio: num(m[1]), benchmark: num(m[2]) });
        break;
      }
    }
  }
  return out;
}

export function isXRayText(pages: string[]): boolean {
  const head = (pages[0] || "").slice(0, 400);
  return /Portfolio X-Ray/i.test(head) && /Asset Allocation/i.test(pages[0] || "");
}

export function parseXRayText(pages: string[]): XRayReport {
  const pageLines = pages.map((p) => p.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean));
  const all = pageLines.flat();
  const p1 = pageLines[0] ?? [];

  const titleLine = all.find((l) => /^Portfolio X-Ray/i.test(l)) ?? "";
  const title = titleLine.replace(/^Portfolio X-Ray\S*\s*:?\s*/i, "").trim();

  // "$3,497,547.40 2.10 2.11 $57,220.31 0.82 Custom"
  const headRe = new RegExp(`^\\$?${NUM}\\s+${NUM}\\s+${NUM}\\s+\\$?${NUM}\\s+${NUM}\\s+(.+)$`);
  const hi = all.findIndex((l) => l.startsWith("Portfolio Value"));
  const head = hi >= 0 ? (all[hi + 1] || "").match(headRe) : null;

  const release = all.map((l) => l.match(/^Release date (\d{2}-\d{2}-\d{4})/)).find(Boolean);

  const assetAllocation = pairRows(between(p1, "Asset Allocation", ["Bond Analysis", "Stock Analysis"]), ASSET_CLASSES);
  const sectors = pairRows(between(p1, "Stock Sectors", ["World Regions"]), SECTOR_ROWS);
  const regions = pairRows(between(p1, "World Regions", ["Investment Style"]), REGION_ROWS);
  const equityStyle = pairRows(between(all, "Equity Style", ["Top 10 Net Underlying Holdings", "Release date"]), STYLE_ROWS);

  const topUnderlying: XRayUnderlying[] = [];
  for (const l of between(all, "Top 10 Net Underlying Holdings", ["Top 10 Countries", "Release date"])) {
    const m = l.match(new RegExp(`^(.+?) \\(([A-Z]{3})\\) ([A-Z]{1,4}) (.+) ${NUM}$`));
    if (!m) continue;
    const pct = num(m[5]);
    if (pct == null) continue;
    const rest = m[4].trim();
    const sector = FULL_SECTORS.find((s) => rest.startsWith(s + " ") || rest === s) ?? null;
    const country = sector ? rest.slice(sector.length).trim() || null : rest.replace(/^—\s*/, "").trim() || null;
    topUnderlying.push({ name: m[1].trim(), currency: m[2], type: m[3], sector, country, pct });
  }

  const countries: { country: string; pct: number }[] = [];
  for (const l of between(all, "Top 10 Countries", ["Release date", "©"])) {
    const m = l.match(new RegExp(`^(.+?) ${NUM}$`));
    const pct = m ? num(m[2]) : null;
    if (m && pct != null && !/^Country\b/.test(m[1])) countries.push({ country: m[1].trim(), pct });
  }

  // The first trailing-returns table is "<period> <portfolio> <+/- benchmark>";
  // the best / worst table beside it carries brackets and does not match.
  const trailingReturns: XRayReport["trailingReturns"] = [];
  for (const l of all) {
    for (const period of PERIODS) {
      const m = l.match(new RegExp(`^${esc(period)} ${NUM} ${NUM}$`));
      if (m && !trailingReturns.some((t) => t.period === period)) {
        trailingReturns.push({ period, portfolio: num(m[1]), vsBenchmark: num(m[2]) });
      }
    }
  }

  const risk: XRayReport["risk"] = [];
  for (const l of all) {
    for (const label of RISK_ROWS) {
      const m = l.match(new RegExp(`^${esc(label)} ${NUM} ${NUM} ${NUM} ${NUM}$`));
      if (m && !risk.some((r) => r.label === label)) risk.push({ label, values: [num(m[1]), num(m[2]), num(m[3]), num(m[4])] });
    }
  }

  // "Royal Bank of Canada(CAD,RY,ST) ST — 4.90 171,456"
  const holdings: XRayHolding[] = [];
  const holdRe = new RegExp(`^(.+?)\\(([A-Z]{3}),([^,()]*),([A-Z]{1,4})\\) ([A-Z]{1,4}) (\\d{2}-\\d{2}-\\d{4}|—|-) ${NUM}(?: \\$?${NUM})?$`);
  for (const l of all) {
    const m = l.match(holdRe);
    if (!m) continue;
    const pct = num(m[7]);
    if (pct == null) continue;
    holdings.push({
      name: m[1].trim(),
      currency: m[2],
      code: m[3].trim(),
      type: m[5],
      fundDate: isoDate(m[6]),
      pct,
      value: num(m[8]),
    });
  }
  const stated = all.map((l) => l.match(/^Total: (\d+) Holdings/)).find(Boolean);

  return {
    source: "morningstar-xray",
    title,
    asOf: release ? isoDate(release[1]) : null,
    portfolioValue: head ? num(head[1]) : null,
    avgFundMer: head ? num(head[2]) : null,
    avgFundFer: head ? num(head[3]) : null,
    estAnnualFundExpense: head ? num(head[4]) : null,
    portfolioYield: head ? num(head[5]) : null,
    benchmark: head ? head[6].trim() : null,
    assetAllocation,
    sectors,
    regions,
    countries,
    equityStyle,
    topUnderlying,
    trailingReturns,
    risk,
    holdings,
    holdingsStated: stated ? Number(stated[1]) : null,
  };
}

export type XRayProblem = { severity: "refuse" | "check"; what: string };

const sum = (xs: (number | null)[]) => xs.reduce<number>((a, v) => a + (v ?? 0), 0);

/** What is wrong or missing in a parsed report. "refuse" = do not use it. */
export function checkXRay(r: XRayReport): XRayProblem[] {
  const out: XRayProblem[] = [];
  if (!r.assetAllocation.length) out.push({ severity: "refuse", what: "No asset allocation table was found. Is this a Morningstar Portfolio X-Ray?" });
  else {
    const t = sum(r.assetAllocation.map((a) => a.portfolio));
    if (t < 97 || t > 103) out.push({ severity: "refuse", what: `The asset allocation adds to ${t.toFixed(1)}%, not 100%.` });
  }
  if (!r.holdings.length) out.push({ severity: "refuse", what: "No Portfolio Holdings page was found. Print the X-Ray with its holdings page." });
  else {
    if (r.holdingsStated != null && r.holdingsStated !== r.holdings.length) {
      out.push({ severity: "refuse", what: `The report says ${r.holdingsStated} holdings but ${r.holdings.length} were read.` });
    }
    const t = sum(r.holdings.map((h) => h.pct));
    if (t < 97 || t > 103) out.push({ severity: "check", what: `The holdings add to ${t.toFixed(1)}%.` });
    const v = sum(r.holdings.map((h) => h.value));
    if (r.portfolioValue && v > 0 && Math.abs(v - r.portfolioValue) / r.portfolioValue > 0.01) {
      out.push({ severity: "check", what: `Holdings add to $${Math.round(v).toLocaleString("en-CA")}, the report's total is $${Math.round(r.portfolioValue).toLocaleString("en-CA")}.` });
    }
  }
  if (r.portfolioValue == null) out.push({ severity: "check", what: "No portfolio value was read, so no dollar fee figure." });
  if (!r.topUnderlying.length) out.push({ severity: "check", what: "No top underlying holdings were read." });
  if (r.avgFundMer == null && r.estAnnualFundExpense == null) out.push({ severity: "check", what: "No fund fee figure was read." });
  if (!r.asOf) out.push({ severity: "check", what: "No release date was read." });
  return out;
}

// ── What the Client Report shows from it ─────────────────────────────────────

export type AllocKey = "cash" | "canadianEquity" | "usEquity" | "globalEquity" | "fixedIncome" | "alternatives";

const ALLOC_MAP: Record<string, { key: AllocKey; label: string }> = {
  Cash: { key: "cash", label: "Cash" },
  "Canadian Equity": { key: "canadianEquity", label: "Canadian Equity" },
  "US Equity": { key: "usEquity", label: "US Equity" },
  "International Equity": { key: "globalEquity", label: "Global Equity" },
  "Fixed Income": { key: "fixedIncome", label: "Fixed Income" },
  "Other/Not Classified": { key: "alternatives", label: "Other" },
};

const isFundType = (t: string) => t === "MF" || t === "ETF";
const normName = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

/** The ticker we show: a Toronto listing for a CAD stock / ETF, the code as printed otherwise. */
export function holdingTicker(h: { code: string; currency: string; type: string }): string {
  if (!h.code) return "";
  if (h.type === "MF") return h.code;
  return h.currency === "CAD" && !/\./.test(h.code) ? `${h.code}.TO` : h.code;
}

/**
 * Fund fees as a share of the WHOLE portfolio. Morningstar's "Avg. Fund MER"
 * is an average over the funds only (stocks are left out), so it is not the
 * figure to set beside our model's blended fee. Estimated annual fund expense
 * ÷ portfolio value is; when either is missing, the average MER × the weight
 * held in funds.
 */
export function portfolioFeePct(r: XRayReport): { pct: number | null; basis: "expense" | "average" | null; fundWeight: number } {
  const fundWeight = sum(r.holdings.filter((h) => isFundType(h.type)).map((h) => h.pct));
  if (r.estAnnualFundExpense != null && r.portfolioValue) {
    return { pct: (r.estAnnualFundExpense / r.portfolioValue) * 100, basis: "expense", fundWeight };
  }
  if (r.avgFundMer != null) return { pct: (r.avgFundMer * fundWeight) / 100, basis: "average", fundWeight };
  return { pct: null, basis: null, fundWeight };
}

export type XRayClientSide = {
  positions: { ticker: string; name: string; weight: number; marketValue: number; isFund: boolean }[];
  totalValue: number;
  cashWeight: number;
  allocation: { key: AllocKey; label: string; weight: number }[];
  /** Morningstar's top net underlying holdings (direct + inside funds). */
  xray: { symbol: string; name: string; weight: number; direct: number; lookThrough: number }[];
  /** Fund fees as % of the whole portfolio, and the fee to show per fund row so the rows add up to it. */
  feePct: number | null;
  perFundFeePct: number | null;
};

export function xrayClientSide(r: XRayReport): XRayClientSide {
  const positions = r.holdings.map((h) => ({
    ticker: holdingTicker(h) || h.name,
    name: h.name,
    weight: h.pct,
    marketValue: h.value ?? 0,
    isFund: isFundType(h.type),
  }));

  const allocation = r.assetAllocation
    .map((a) => ({ ...(ALLOC_MAP[a.label] ?? { key: "alternatives" as AllocKey, label: a.label }), weight: a.portfolio ?? 0 }))
    .filter((a) => a.weight > 0.05)
    .sort((a, b) => b.weight - a.weight);

  const direct = new Map(r.holdings.map((h) => [normName(h.name), h]));
  const xray = r.topUnderlying.map((u) => {
    const own = direct.get(normName(u.name));
    const d = own ? Math.min(own.pct, u.pct) : 0;
    return {
      // No ticker is printed in this table: use the direct holding's when the
      // client also holds the name outright, else the name itself.
      symbol: own ? holdingTicker(own) || u.name : u.name,
      name: u.name,
      weight: u.pct,
      direct: d,
      lookThrough: Math.max(0, u.pct - d),
    };
  });

  const fee = portfolioFeePct(r);
  return {
    positions,
    totalValue: r.portfolioValue ?? 0,
    cashWeight: r.assetAllocation.find((a) => a.label === "Cash")?.portfolio ?? 0,
    allocation,
    xray,
    feePct: fee.pct,
    perFundFeePct: fee.pct != null && fee.fundWeight > 0 ? (fee.pct / fee.fundWeight) * 100 : null,
  };
}
