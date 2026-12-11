/**
 * Look-through check for the Client Report comparison (Dec 2026). Pure, no I/O.
 *
 * The comparison's look-through used to say something only when a fund
 * returned NO holdings. A fund whose feed lists ten holdings (30 to 60% of the
 * fund), old holdings, or a bond / balanced fund counted as all equity passed
 * silently. The look-through now records one fact row per fund it met; this
 * file turns those facts into what the page shows. It changes no figure in
 * the report: it only describes what the look-through did.
 */

export const LOOKTHROUGH_RULES = {
  /** At or above this share of a fund broken down, the look-through reads "good". */
  goodPct: 80,
  /** Holdings older than this many days are called out (same mark as the fund-data audit). */
  staleDays: 120,
  /** Holdings adding to more than this % are called out. */
  sumMaxPct: 105,
  /** A single holding at or above this % = the fund holds one other fund. */
  wrapperPct: 80,
};

/** Where the holdings used for a fund came from. */
export type HoldingsOrigin = "book" | "saved" | "live" | "none";

/** What the look-through recorded for one fund (weights are % of the client portfolio). */
export type FundFacts = {
  symbol: string;
  name: string;
  /** Total weight met, at any depth. */
  weight: number;
  /** Of that, the part that ended at an identified security rather than staying "the fund". */
  resolved: number;
  /** Weight held directly by the client (not inside another fund). */
  topWeight: number;
  topResolved: number;
  kind: "fund" | "bond" | "alternative";
  holdings: number;
  /** What the listed holdings add to, in % of the fund. */
  holdingsSum: number;
  origin: HoldingsOrigin;
  source?: string;
  /** Date the holdings are from, or were fetched (ISO). */
  asOf?: string;
  /** No holdings found and the equity / bond split was guessed from the fund's name. */
  guessedSplit?: boolean;
  /** The one fund this fund holds, when it is a wrapper. */
  wrapperOf?: string;
  /** Weight of bond holdings found inside the fund (counted as fixed income in the asset mix). */
  bondsInside: number;
  /** The holdings lookup did not finish (timed out or failed), so "no holdings" is not a finding. */
  lookupFailed?: boolean;
};

export type CheckStatus = "good" | "partial" | "none" | "na";

export type FundCheckRow = FundFacts & {
  /** Share of the fund broken down to securities, 0 to 100; null when not looked through at all. */
  coveredPct: number | null;
  status: CheckStatus;
  treatedAs: string;
  ageDays: number | null;
  /** Short warnings, shown beside the row. */
  flags: string[];
  /** A link saved here would be used (false for a fund held in the book: its own page owns the link). */
  canSaveLink: boolean;
};

export type CheckSummary = {
  rows: FundCheckRow[];
  /** % of the client portfolio held in funds the look-through tried to open. */
  inFunds: number;
  /** Of that, % of the portfolio broken down to securities. */
  lookedThrough: number;
  /** ...and % of the portfolio left at fund level. */
  leftAtFundLevel: number;
  /** Directly held funds that need a look: partial, none, or flagged. */
  needAttention: number;
};

function daysBetween(fromIso: string, todayIso: string): number | null {
  const a = Date.parse(fromIso.slice(0, 10));
  const b = Date.parse(todayIso.slice(0, 10));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

export function checkFund(f: FundFacts, today: string): FundCheckRow {
  const flags: string[] = [];
  const ageDays = f.asOf ? daysBetween(f.asOf, today) : null;

  if (f.kind !== "fund") {
    return {
      ...f,
      coveredPct: null,
      status: "na",
      treatedAs: f.kind === "bond" ? "Fixed income, not looked through" : "Alternatives, not looked through",
      ageDays,
      flags,
      canSaveLink: false,
    };
  }

  const coveredPct = f.weight > 0 ? Math.max(0, Math.min(100, (f.resolved / f.weight) * 100)) : 0;
  let status: CheckStatus;
  let treatedAs: string;
  if (!f.holdings) {
    status = "none";
    treatedAs = f.guessedSplit ? "Balanced fund, split guessed from its name" : "Equity fund, counted whole";
    flags.push(f.lookupFailed ? "Lookup did not finish: press Analyze again" : "No holdings found");
  } else {
    status = coveredPct >= LOOKTHROUGH_RULES.goodPct ? "good" : "partial";
    treatedAs = "Equity fund";
    if (status === "partial") flags.push(`${(100 - coveredPct).toFixed(0)}% left at fund level`);
    if (f.holdingsSum > LOOKTHROUGH_RULES.sumMaxPct) flags.push(`Holdings add to ${f.holdingsSum.toFixed(0)}%`);
    if (f.wrapperOf) flags.push(`Holds one fund: ${f.wrapperOf}`);
    if (f.weight > 0 && f.bondsInside / f.weight >= 0.05) {
      flags.push(`${((f.bondsInside / f.weight) * 100).toFixed(0)}% bonds inside, counted as fixed income`);
    }
    if (ageDays == null) flags.push("No date on the holdings");
    else if (ageDays > LOOKTHROUGH_RULES.staleDays) flags.push(`Holdings ${ageDays} days old`);
  }

  return { ...f, coveredPct, status, treatedAs, ageDays, flags, canSaveLink: f.origin !== "book" };
}

export function summarizeChecks(facts: FundFacts[], today: string): CheckSummary {
  const rows = facts
    .map((f) => checkFund(f, today))
    // Worst first, then largest.
    .sort((a, b) => {
      const rank = (r: FundCheckRow) => (r.status === "none" ? 0 : r.status === "partial" ? 1 : r.flags.length ? 2 : r.status === "good" ? 3 : 4);
      return rank(a) - rank(b) || b.weight - a.weight;
    });
  let inFunds = 0;
  let lookedThrough = 0;
  for (const f of facts) {
    if (f.kind !== "fund") continue;
    inFunds += f.topWeight;
    lookedThrough += Math.min(f.topResolved, f.topWeight);
  }
  return {
    rows,
    inFunds,
    lookedThrough,
    leftAtFundLevel: Math.max(0, inFunds - lookedThrough),
    // Only what the client holds directly; a fund inside another fund is detail of its parent's row.
    needAttention: rows.filter((r) => r.topWeight > 0 && r.status !== "na" && (r.status !== "good" || r.flags.length > 0)).length,
  };
}

// ── Rules the look-through itself uses (Dec 11 2026 fixes) ──────────────────

const FUND_WORD_RE = /\b(FUND|FUNDS|PORTFOLIO|POOL|TRUST|ETF|INDEX|MANDATE)\b/;

/**
 * Does a share-class suffix in the name mean "this is a fund"?
 * "Class F / I / O / D" and "Series F / I / O / A / D" are fund series.
 * "Class A" alone is ALSO how companies name their shares (Alphabet Inc
 * Class A, Meta Platforms Inc Class A, Shopify Subordinate Voting Class A,
 * Brookfield Class A), so it counts only when the name also has a fund word.
 */
export function shareClassSaysFund(name: string): boolean {
  const u = (name || "").toUpperCase();
  if (/\bCLASS\s+[FIOD]\b/.test(u)) return true;
  if (/\bSERIES\s+[FIOAD]\b/.test(u)) return true;
  if (/\bCLASS\s+A\b/.test(u)) return FUND_WORD_RE.test(u);
  return false;
}

const BOND_FUND_NAME_RE = /\b(BOND|BONDS|BD|FIXED\s*INCOME|AGGREGATE|AGGT|TREASURY|TREASURIES|INCOME\s*FUND|GOVT|GOVERNMENT|CORE\s*PLUS|DEBENTURE|MORTGAGE)\b/;

/** A FUND held inside another fund whose name says it holds bonds. */
export function nestedBondFund(name: string): boolean {
  return BOND_FUND_NAME_RE.test((name || "").toUpperCase());
}

/**
 * A single (non-fund) holding inside a fund that is not equity: an individual
 * bond or bill is fixed income, a cash-like line is cash. Null = equity.
 */
export function nonEquityLeaf(name: string): "fixedIncome" | "cash" | null {
  const u = (name || "").toUpperCase();
  if (/\b(CASH|MONEY\s*MARKET|REPO|COMMERCIAL\s*PAPER)\b/.test(u)) return "cash";
  if (/\b(TREASURY|T-BILL|BOND|GOVT|GOVERNMENT)\b/.test(u)) return "fixedIncome";
  return null;
}
