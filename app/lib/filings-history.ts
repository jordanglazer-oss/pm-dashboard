/**
 * Own-history valuation computed from SEC filings and price history (Nov 30 2026).
 *
 * FactSet refuses dated requests on our account ("does not have permission to
 * use the backTestDate parameter"), so the 5-year history of three multiples is
 * rebuilt here from what companies REPORTED to the SEC (XBRL company facts) and
 * month-end prices:
 *   trailing P/E          = price ÷ diluted EPS of the last four quarters
 *   EV/EBITDA             = (price × diluted shares + debt − cash) ÷ (operating income + D&A, last four quarters)
 *   price to free cash flow = price × diluted shares ÷ (operating cash flow − capital spending, last four quarters)
 * Forward P/E needs what analysts were estimating at each past month; no filing
 * holds that, so it is NOT computed here.
 *
 * Rules:
 *   - a month uses only figures that had been FILED by that month-end;
 *   - "last four quarters" = last full year + this year to date − the same
 *     period a year earlier (every part is a figure printed in a 10-K / 10-Q);
 *   - per-share figures and share counts are restated for later stock splits,
 *     because the price history is split-adjusted;
 *   - a component that is missing leaves that month out; nothing is filled in.
 *
 * Pure: no network, no Redis. The loader is filings-history-load.ts.
 */

export type Fact = { start?: string; end: string; val: number; filed: string; form: string; accn?: string };
/** A stock split: `ratio` new shares for each old share (10 for a 10-for-1), effective on `date`. */
export type Split = { date: string; ratio: number };
export type Concepts = Record<string, { units: Record<string, Fact[]> } | undefined>;

const DAY = 86_400_000;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

/** Product of the ratios of every split that took effect AFTER `day`. */
export function splitFactorAfter(day: string, splits: Split[]): number {
  let k = 1;
  for (const s of splits) if (s.date > day && s.ratio > 0) k *= s.ratio;
  return k;
}

/** Where a figure came from, so it can be checked against the filing. */
export type Part = { label: string; tag: string; value: number; start?: string; end: string; form: string; filed: string; accn?: string };

type Period = { start: string; end: string; len: number; value: number; availableAt: string; part: Omit<Part, "label"> };
type Instant = { end: string; value: number; availableAt: string; part: Omit<Part, "label"> };
type Adjust = "none" | "perShare" | "shares";

const facts = (c: Concepts, tag: string, unit: string): Fact[] => c[tag]?.units?.[unit] ?? [];

/** The reported periods of one tag: one per (start, end), value from the LATEST filing, available from the EARLIEST. */
export function periodsOf(c: Concepts, tag: string, unit: string, splits: Split[], adjust: Adjust = "none"): Period[] {
  const by = new Map<string, { first: Fact; last: Fact }>();
  for (const f of facts(c, tag, unit)) {
    if (!f.start || !fin(f.val) || !f.end || !f.filed) continue;
    const k = `${f.start}|${f.end}`;
    const e = by.get(k);
    if (!e) by.set(k, { first: f, last: f });
    else {
      if (f.filed < e.first.filed) e.first = f;
      if (f.filed >= e.last.filed) e.last = f;
    }
  }
  return [...by.values()].map(({ first, last }) => {
    const k = adjust === "none" ? 1 : splitFactorAfter(last.filed, splits);
    const value = adjust === "perShare" ? last.val / k : adjust === "shares" ? last.val * k : last.val;
    return { start: last.start as string, end: last.end, len: days(last.start as string, last.end), value, availableAt: first.filed, part: { tag, value, start: last.start, end: last.end, form: last.form, filed: last.filed, accn: last.accn } };
  });
}

/** Balance-sheet values of one tag: one per date, value from the latest filing, available from the earliest. */
export function instantsOf(c: Concepts, tag: string, unit = "USD"): Instant[] {
  const by = new Map<string, { first: Fact; last: Fact }>();
  for (const f of facts(c, tag, unit)) {
    if (f.start || !fin(f.val) || !f.end || !f.filed) continue;
    const e = by.get(f.end);
    if (!e) by.set(f.end, { first: f, last: f });
    else {
      if (f.filed < e.first.filed) e.first = f;
      if (f.filed >= e.last.filed) e.last = f;
    }
  }
  return [...by.values()].map(({ first, last }) => ({ end: last.end, value: last.val, availableAt: first.filed, part: { tag, value: last.val, end: last.end, form: last.form, filed: last.filed, accn: last.accn } }));
}

export type Ttm = { value: number; availableAt: string; parts: Part[] };
const isYear = (len: number) => len >= 350 && len <= 380;
const near = (a: string, b: string, tol = 10) => Math.abs(days(a, b)) <= tol;

/**
 * The last four quarters ending on `end`, from the periods a company reports:
 * a full year ending that day, else last full year + year to date − the same
 * year-to-date period one year earlier. Null when a part is missing.
 */
export function ttmAt(periods: Period[], end: string): Ttm | null {
  const ending = periods.filter((p) => near(p.end, end, 4));
  const year = ending.find((p) => isYear(p.len));
  if (year) return { value: year.value, availableAt: year.availableAt, parts: [{ label: "Full year", ...year.part }] };
  // Year to date: the longest shorter period whose start is the day after a full year ended.
  const ytds = ending.filter((p) => p.len < 350).sort((a, b) => b.len - a.len);
  for (const ytd of ytds) {
    const prevYear = periods.find((p) => isYear(p.len) && near(addDays(p.end, 1), ytd.start));
    if (!prevYear) continue;
    const prior = periods.find((p) => Math.abs(p.len - ytd.len) <= 10 && near(addDays(p.end, 365), ytd.end) && near(addDays(p.start, 365), ytd.start));
    if (!prior) continue;
    const availableAt = [prevYear.availableAt, ytd.availableAt, prior.availableAt].sort().pop() as string;
    return {
      value: prevYear.value + ytd.value - prior.value,
      availableAt,
      parts: [{ label: "Last full year", ...prevYear.part }, { label: "Plus this year to date", ...ytd.part }, { label: "Minus same period a year earlier", ...prior.part }],
    };
  }
  return null;
}

// ── Which tags hold each figure, in order of preference ─────────────

export const TAGS = {
  eps: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted", "IncomeLossFromContinuingOperationsPerDilutedShare"],
  netIncome: ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"],
  shares: ["WeightedAverageNumberOfDilutedSharesOutstanding"],
  operatingIncome: ["OperatingIncomeLoss"],
  da: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet"],
  daSplit: ["Depreciation", "AmortizationOfIntangibleAssets"],
  ocf: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherPropertyPlantAndEquipment"],
  cash: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash"],
  shortInvestments: ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
  debtCombined: ["DebtLongtermAndShorttermCombinedAmount"],
  debtNoncurrent: ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations"],
  debtCurrentAll: ["DebtCurrent"],
  debtCurrentLong: ["LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent"],
  debtShort: ["ShortTermBorrowings", "CommercialPaper"],
  debtLongTotal: ["LongTermDebt", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"],
} as const;
const ALL_DEBT_TAGS = [...TAGS.debtCombined, ...TAGS.debtNoncurrent, ...TAGS.debtCurrentAll, ...TAGS.debtCurrentLong, ...TAGS.debtShort, ...TAGS.debtLongTotal];

export type Sum = { value: number; availableAt: string; parts: Part[] };
export type QuarterDetail = {
  end: string;
  /** The day the last figure for this quarter was filed; months before it do not use it. */
  availableAt: string;
  eps: Ttm | null;
  shares: { value: number; basis: string; part?: Part } | null;
  operatingIncome: Ttm | null;
  da: Ttm | null;
  ebitda: number | null;
  ocf: Ttm | null;
  capex: Ttm | null;
  fcf: number | null;
  debt: Sum | null;
  cash: Sum | null;
};
export type MonthDetail = { month: string; price: number; quarterEnd: string | null; marketCap: number | null; trailingPe: number | null; evEbitda: number | null; pFcf: number | null };
export type FilingsDetail = { quarters: QuarterDetail[]; months: MonthDetail[]; splits: Split[]; notes: string[] };

/** Month-end prices, oldest first; `day` is the last trading day in the month (today for the current month). */
export type MonthPrice = { month: string; day: string; close: number };

/** Quarters older than this many days are not used for a month (a company that stopped filing). */
export const MAX_QUARTER_AGE_DAYS = 200;

export function buildFilingsDetail(c: Concepts, prices: MonthPrice[], splits: Split[], opts: { financial?: boolean; /** The currency the company reports in; the prices must be in the same one. */ currency?: "USD" | "CAD" } = {}): FilingsDetail {
  const CUR = opts.currency ?? "USD";
  const notes: string[] = [];
  const flow = (tags: readonly string[], unit: string = CUR, adjust: Adjust = "none") => tags.map((t) => periodsOf(c, t, unit, splits, adjust));
  // Labels that mean the same thing are read as ONE series (a company that changes label between
  // filings would otherwise have no year-earlier figure); where two report the same period, the first wins.
  const same = (tags: readonly string[], unit: string = CUR, adjust: Adjust = "none"): Period[][] => {
    const by = new Map<string, Period>();
    for (const l of flow(tags, unit, adjust)) for (const x of l) if (!by.has(`${x.start}|${x.end}`)) by.set(`${x.start}|${x.end}`, x);
    return [[...by.values()]];
  };
  const inst = (tags: readonly string[]) => tags.map((t) => instantsOf(c, t, CUR));
  const P = {
    eps: same(TAGS.eps, `${CUR}/shares`, "perShare"),
    netIncome: flow(TAGS.netIncome),
    shares: flow(TAGS.shares, "shares", "shares"),
    operatingIncome: flow(TAGS.operatingIncome),
    da: same(TAGS.da),
    daSplit: flow(TAGS.daSplit),
    ocf: same(TAGS.ocf),
    capex: same(TAGS.capex),
  };
  const I = {
    cash: inst(TAGS.cash), shortInvestments: inst(TAGS.shortInvestments), debtCombined: inst(TAGS.debtCombined), debtNoncurrent: inst(TAGS.debtNoncurrent),
    debtCurrentAll: inst(TAGS.debtCurrentAll), debtCurrentLong: inst(TAGS.debtCurrentLong), debtShort: inst(TAGS.debtShort), debtLongTotal: inst(TAGS.debtLongTotal),
  };
  const everDebt = ALL_DEBT_TAGS.some((t) => instantsOf(c, t, CUR).length > 0);
  if (!everDebt) notes.push("No debt has ever been reported under the standard labels; debt is taken as zero.");

  // The first tag in the list that has the figure for this quarter end.
  const firstTtm = (lists: Period[][], end: string): Ttm | null => {
    for (const l of lists) {
      const t = ttmAt(l, end);
      if (t) return t;
    }
    return null;
  };
  const firstInst = (lists: Instant[][], end: string, label: string): Sum | null => {
    for (const l of lists) {
      const x = l.find((i) => i.end === end);
      if (x) return { value: x.value, availableAt: x.availableAt, parts: [{ label, ...x.part }] };
    }
    return null;
  };
  const add = (...xs: (Sum | null)[]): Sum | null => {
    const got = xs.filter((x): x is Sum => !!x);
    if (!got.length) return null;
    return { value: got.reduce((a, x) => a + x.value, 0), availableAt: got.map((x) => x.availableAt).sort().pop() as string, parts: got.flatMap((x) => x.parts) };
  };

  // Quarter ends = every date an EPS or operating-cash-flow period ends on.
  const ends = [...new Set([...P.eps.flat(), ...P.ocf.flat()].map((p) => p.end))].sort();
  const firstPrice = prices[0]?.day ?? "9999";
  const quarters: QuarterDetail[] = [];
  for (const end of ends) {
    if (addDays(end, 400) < firstPrice) continue; // long before the window
    const eps = firstTtm(P.eps, end);
    const ni = firstTtm(P.netIncome, end);
    // Diluted shares: as reported for the latest period ending this day (shortest period = the quarter), else net income ÷ EPS.
    let shares: QuarterDetail["shares"] = null;
    const sh = P.shares.flat().filter((p) => p.end === end).sort((a, b) => a.len - b.len)[0];
    if (sh && sh.value > 0) {
      shares = { value: sh.value, basis: "reported diluted shares (restated for later splits)", part: { label: "Diluted shares", ...sh.part } };
      // At a year end only the FULL-YEAR average is reported. The last quarter's own average follows from it:
      // 4 × the year's average − the three earlier quarters' averages. Used only when all three are on file
      // and the answer is believable; otherwise the full-year average stands.
      if (isYear(sh.len)) {
        const earlier = P.shares.flat().filter((p) => p.len >= 80 && p.len <= 100 && p.start >= addDays(sh.start, -6) && p.end < sh.end);
        const byEnd = new Map(earlier.map((p) => [p.end, p.value]));
        const q4 = 4 * sh.value - [...byEnd.values()].reduce((a, b) => a + b, 0);
        if (byEnd.size === 3 && q4 > 0 && Math.abs(q4 / sh.value - 1) <= 0.15) shares = { value: q4, basis: "last quarter's diluted shares: 4 × the full-year average − the three earlier quarters (restated for later splits)", part: { label: "Diluted shares, full-year average", ...sh.part } };
      }
    }
    else if (eps && ni && Math.abs(eps.value) >= 0.05 && ni.value / eps.value > 0) shares = { value: ni.value / eps.value, basis: "net income ÷ diluted EPS (no share count reported)" };
    const operatingIncome = firstTtm(P.operatingIncome, end);
    let da = firstTtm(P.da, end);
    if (!da) {
      const dep = ttmAt(P.daSplit[0], end), am = ttmAt(P.daSplit[1], end);
      if (dep) da = { value: dep.value + (am?.value ?? 0), availableAt: [dep.availableAt, am?.availableAt ?? ""].sort().pop() as string, parts: [...dep.parts, ...(am?.parts ?? [])] };
    }
    const ocf = firstTtm(P.ocf, end);
    const capex = firstTtm(P.capex, end);
    const cashBase = firstInst(I.cash, end, "Cash");
    const cash = cashBase ? add(cashBase, firstInst(I.shortInvestments, end, "Short-term investments")) : null;
    let debt: Sum | null = null;
    const combined = firstInst(I.debtCombined, end, "Total debt");
    const nonCurrent = firstInst(I.debtNoncurrent, end, "Long-term debt");
    if (combined) debt = combined;
    else if (nonCurrent) debt = add(nonCurrent, firstInst(I.debtCurrentAll, end, "Debt due within a year") ?? add(firstInst(I.debtCurrentLong, end, "Long-term debt due within a year"), firstInst(I.debtShort, end, "Short-term borrowings")));
    else {
      const total = firstInst(I.debtLongTotal, end, "Long-term debt (incl. current part)");
      if (total) debt = add(total, firstInst(I.debtShort, end, "Short-term borrowings"));
      else if (!everDebt && cashBase) debt = { value: 0, availableAt: cashBase.availableAt, parts: [] };
    }
    const availableAt = [eps?.availableAt, ocf?.availableAt, operatingIncome?.availableAt, cash?.availableAt].filter((x): x is string => !!x).sort().pop();
    if (!availableAt) continue;
    quarters.push({
      end, availableAt, eps, shares, operatingIncome, da,
      ebitda: operatingIncome && da ? operatingIncome.value + da.value : null,
      ocf, capex,
      fcf: ocf && capex ? ocf.value - Math.abs(capex.value) : null,
      debt, cash,
    });
  }

  const months: MonthDetail[] = prices.map((p) => {
    // The latest quarter whose figures had been filed by this month-end.
    const latest = quarters.filter((x) => x.availableAt <= p.day && x.end <= p.day).sort((a, b) => b.end.localeCompare(a.end))[0];
    const q: QuarterDetail | null = latest && days(latest.end, p.day) <= MAX_QUARTER_AGE_DAYS ? latest : null;
    const cap = q?.shares ? p.close * q.shares.value : null;
    const pe = q?.eps && q.eps.value !== 0 ? p.close / q.eps.value : null;
    const ev = !opts.financial && fin(cap) && q?.debt && q.cash && fin(q.ebitda) && q.ebitda !== 0 ? (cap + q.debt.value - q.cash.value) / q.ebitda : null;
    const pf = !opts.financial && fin(cap) && fin(q?.fcf) && q.fcf !== 0 ? cap / q.fcf : null;
    return { month: p.month, price: p.close, quarterEnd: q?.end ?? null, marketCap: cap, trailingPe: pe, evEbitda: ev, pFcf: pf };
  });
  // Only the quarters a month actually used are kept for checking.
  const used = new Set(months.map((m) => m.quarterEnd));
  // What the SEC data holds, so a figure that looks behind can be told from one that is missing.
  const newest = P.eps.flat().sort((a, b) => b.end.localeCompare(a.end))[0];
  const lastUsed = months[months.length - 1]?.quarterEnd ?? null;
  if (newest) {
    if (lastUsed && newest.end > lastUsed) notes.push(`The period ending ${newest.end} (filed ${newest.availableAt}) is in the SEC data but could not be used: a figure it needs from a year earlier is missing. The latest quarter used ends ${lastUsed}.`);
    else notes.push(`Newest period in the SEC data: ends ${newest.end}, filed ${newest.availableAt}. Results announced since then are not counted until the 10-Q or 10-K is filed.`);
  }
  const kept = quarters.filter((q) => used.has(q.end));
  const invAt = (end: string) => I.shortInvestments.some((l) => l.some((i) => i.end === end));
  for (let i = 1; i < kept.length; i++) {
    if (invAt(kept[i - 1].end) && !invAt(kept[i].end)) notes.push(`Short-term investments are not in the SEC data for the quarter ending ${kept[i].end} (they were the quarter before); cash is understated from then, which lifts EV/EBITDA slightly.`);
  }
  return { quarters: kept, months, splits, notes };
}

/** Link to the filing a figure came from. */
export function filingUrl(cik: number, accn?: string): string | null {
  return accn ? `https://www.sec.gov/Archives/edgar/data/${cik}/${accn.replace(/-/g, "")}/` : null;
}

/** The whole working as CSV: one line per month, then one line per quarter used. */
export function detailCsv(ticker: string, d: FilingsDetail): string {
  const n = (v: number | null | undefined, dp = 2) => (fin(v) ? v.toFixed(dp) : "");
  const rows: string[] = [`Valuation history for ${ticker} (SEC filings + month-end prices; computed by the dashboard)`, "", "Month,Price,Quarter used,Trailing P/E,EV/EBITDA,Price to free cash flow,Market value"];
  for (const m of d.months) rows.push([m.month, n(m.price), m.quarterEnd ?? "", n(m.trailingPe, 1), n(m.evEbitda, 1), n(m.pFcf, 1), n(m.marketCap, 0)].join(","));
  rows.push("", "Quarter end,Filed by,EPS last 4 quarters,Diluted shares,Operating income L4Q,D&A L4Q,EBITDA L4Q,Operating cash flow L4Q,Capital spending L4Q,Free cash flow L4Q,Debt,Cash");
  for (const q of d.quarters) rows.push([q.end, q.availableAt, n(q.eps?.value), n(q.shares?.value, 0), n(q.operatingIncome?.value, 0), n(q.da?.value, 0), n(q.ebitda, 0), n(q.ocf?.value, 0), n(q.capex?.value, 0), n(q.fcf, 0), n(q.debt?.value, 0), n(q.cash?.value, 0)].join(","));
  return rows.join("\n");
}

const NAME_NOISE = new Set(["INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "COMPANIES", "LTD", "LIMITED", "PLC", "LP", "LLC", "SA", "NV", "AG", "THE", "CLASS", "A", "B", "CN", "CAN", "DE", "NEW", "HOLDINGS", "HOLDING", "GROUP", "TRUST"]);
const nameTokens = (s: string) => s.toUpperCase().replace(/&/g, " AND ").replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !NAME_NOISE.has(w));

/**
 * Are these two names the same company? Used before trusting an SEC filer found
 * by dropping a Canadian ticker's suffix: "L" is Loblaw in Toronto and Loews in
 * New York. The leading words (two, when both names have two) must be equal.
 * Strict on purpose: a miss reads "source pending", a false match shows another
 * company's valuation.
 */
export function sameCompany(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = nameTokens(a ?? ""), y = nameTokens(b ?? "");
  if (!x.length || !y.length) return false;
  const n = Math.min(2, x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
  return true;
}
