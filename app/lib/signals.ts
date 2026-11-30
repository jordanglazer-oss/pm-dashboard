/**
 * The signal grid (Nov 26 2026 team session): separate reads per name
 * (Fundamentals — or, when the team's switch is on, Valuation and Quality &
 * Growth in its place — Analysts, Technicals, Relative strength), each
 * Positive / Neutral / Negative, with NO aggregate score. Pure — no I/O.
 * READ-ONLY use: nothing here is stored and nothing feeds a score, a weight
 * or a trade. Thresholds live in signal-config.ts.
 *
 * "pending" = the source is not on file; it is never counted as neutral and
 * never guessed. Every signal carries the numbers behind it (`rows`), a short
 * figure for the cell (`figure`) and the date of each input (`sources`); an
 * input older than the limit in signal-config is marked `stale` (greyed on
 * the page — it still counts, its age is simply shown).
 */

import { SIGNAL_CONFIG, type SignalConfig } from "./signal-config";

export type SignalState = "positive" | "neutral" | "negative" | "pending";
export type SignalRow = { label: string; value: string; read: SignalState; asOf?: string | null; stale?: boolean; note?: string };
/** Where a signal's inputs came from and when. `asOf` null = no date on file. */
export type SignalSource = { label: string; asOf: string | null; stale: boolean };
export type Signal = {
  state: SignalState;
  summary: string;
  rows: SignalRow[];
  asOf?: string | null;
  /** The underlying figure in a few words, shown in the cell under the read. */
  figure?: string;
  /** Analysts only: the street's average target, shown in bold in the cell. */
  target?: string;
  sources?: SignalSource[];
  /** True when any dated input is past its freshness limit. */
  stale?: boolean;
};
export type SignalKey = "fundamentals" | "valuation" | "quality" | "analysts" | "technicals" | "relStrength";
export type SignalColumn = { key: SignalKey; label: string; short: string };

const COL: Record<SignalKey, SignalColumn> = {
  fundamentals: { key: "fundamentals", label: "Fundamentals (valuation, quality and growth together)", short: "Fundamentals" },
  valuation: { key: "valuation", label: "Valuation: cheap or expensive against the market, its sector and its own history", short: "Valuation" },
  quality: { key: "quality", label: "Quality & Growth: revenue and earnings growth, margins, balance sheet", short: "Quality & Growth" },
  analysts: { key: "analysts", label: "Analysts (street target, estimate revisions, RBC, J.P. Morgan)", short: "Analysts" },
  technicals: { key: "technicals", label: "Technicals", short: "Technicals" },
  relStrength: { key: "relStrength", label: "Relative strength", short: "Rel. strength" },
};

/** The columns shown: one Fundamentals column, or Valuation + Quality & Growth when the split is on. */
export function signalColumns(split = false): SignalColumn[] {
  return split ? [COL.valuation, COL.quality, COL.analysts, COL.technicals, COL.relStrength] : [COL.fundamentals, COL.analysts, COL.technicals, COL.relStrength];
}
/** The default (unsplit) columns. */
export const SIGNAL_COLUMNS: SignalColumn[] = signalColumns(false);
export const signalColumn = (k: SignalKey): SignalColumn => COL[k];

export type HouseRating = "outperform" | "neutral" | "underperform" | "not-covered";

export type SignalInput = {
  price?: number | null;
  /** Today (YYYY-MM-DD, Eastern) — only used to judge how old each input is. */
  today?: string | null;
  // Fundamentals (percent values are percents: 12 = 12%)
  peg?: number | null;
  fcfMargin?: number | null;
  roic?: number | null;
  revenueGrowth?: number | null;
  epsGrowth?: number | null;
  operMargin?: number | null;
  /** Trailing 12-month P/E and the company's own 5-year median of it (monthly history). */
  trailingPE?: number | null;
  trailingPe5yMedian?: number | null;
  trailingPe5yAsOf?: string | null;
  /** Forward (next 12 months) P/E and FactSet's own 5-year average of it (from an analyst round-up email). */
  forwardPE?: number | null;
  forwardPE5yAvg?: number | null;
  forwardPeNote?: string | null;
  evEbitda?: number | null;
  evEbitda5yAvg?: number | null;
  /** Date of the analyst round-up the 5-year averages came from. */
  valuationAsOf?: string | null;
  /** From the FactSet pull: % vs the market / sector median P/E, coverage and leverage. */
  peVsMarketPct?: number | null;
  /** Which market it was read against ("S&P 500" / "TSX 60"). */
  marketLabel?: string | null;
  peVsSectorPct?: number | null;
  sector?: string | null;
  /** Companies behind the sector median (a large number = a broad comparison). */
  sectorNames?: number | null;
  interestCoverage?: number | null;
  netDebtEbitda?: number | null;
  /** No debt on file: coverage and leverage both read well. */
  noDebt?: boolean;
  /** Day the FactSet figures were pulled. */
  fundamentalsAsOf?: string | null;
  // Street
  avgTarget?: number | null;
  analystCount?: number | null;
  revUp?: number | null;
  revDown?: number | null;
  streetAsOf?: string | null;
  // House
  rbc?: { rating?: HouseRating; target?: number | null; asOf?: string | null } | null;
  jpm?: { rating?: HouseRating; target?: number | null; asOf?: string | null } | null;
  // Technicals
  sma50?: number | null;
  sma200?: number | null;
  rsi14?: number | null;
  week52High?: number | null;
  /** Day the price and technical readings were last refreshed (null = no date on file). */
  technicalsAsOf?: string | null;
  marketEdgeOpinion?: "long" | "neutral" | "avoid" | null;
  /** MarketEdge's own "opinion date": the day the opinion last changed (not an upload date). */
  marketEdgeSince?: string | null;
  // Relative strength
  sia?: number | null;
  /** Day the SIA reading was last uploaded. */
  siaAsOf?: string | null;
};

const num = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const fmt = (v: number, d = 1) => v.toFixed(d);
const signed = (v: number, d = 1) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}`;
const pctVs = (a: number, b: number) => (a / b - 1) * 100;
const day = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** Whole days from `asOf` to `today`; null when either date is missing. */
export function ageDays(asOf: string | null | undefined, today: string | null | undefined): number | null {
  const a = day(asOf), t = day(today);
  if (!a || !t) return null;
  return Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
/** Older than the limit? A missing date is never called stale (it is shown as "no date on file"). */
export function isStale(asOf: string | null | undefined, today: string | null | undefined, limitDays: number): boolean {
  const age = ageDays(asOf, today);
  return age != null && age > limitDays;
}

const source = (label: string, asOf: string | null | undefined, today: string | null | undefined, limit: number): SignalSource => ({ label, asOf: day(asOf), stale: isStale(asOf, today, limit) });
const anyStale = (sources: SignalSource[]) => sources.some((s) => s.stale);

/** positives − negatives over the rows that have data → the signal. */
function tally(rows: SignalRow[], min: number, pos: number, neg: number): { state: SignalState; summary: string } {
  const live = rows.filter((r) => r.read !== "pending");
  const p = live.filter((r) => r.read === "positive").length;
  const n = live.filter((r) => r.read === "negative").length;
  if (live.length < min) return { state: "pending", summary: `${live.length} of ${rows.length} checks have data` };
  const net = p - n;
  return { state: net >= pos ? "positive" : net <= neg ? "negative" : "neutral", summary: `${p} positive, ${n} negative of ${live.length} with data` };
}

type Metric = SignalConfig["fundamentals"]["metrics"][number];

/** One metric → positive / neutral / negative. A comparison uses the neutral band; the rest use their own thresholds. */
export function metricRead(value: number, m: { better: string; band?: boolean; positive: number; negative: number }, bandPct: number = SIGNAL_CONFIG.neutralBandPct): SignalState {
  if (m.band) return value <= -bandPct ? "positive" : value >= bandPct ? "negative" : "neutral";
  if (m.better === "higher") return value >= m.positive ? "positive" : value <= m.negative ? "negative" : "neutral";
  return value <= m.positive ? "positive" : value >= m.negative ? "negative" : "neutral";
}

type MetricRow = SignalRow & { id: string; group: "valuation" | "quality"; v: number | null };

function metricRows(i: SignalInput, cfg: SignalConfig): MetricRow[] {
  const slowLimit = cfg.reportStaleAfterDays;
  const fundStale = isStale(i.fundamentalsAsOf, i.today, cfg.staleAfterDays);
  const x = (v: number | null | undefined, d = 1) => (num(v) ? `${fmt(v, d)}x` : "");
  // Each metric: its value, the words shown beside it, and the date of the input it rests on.
  const m: Record<string, { v: number | null; text?: string; asOf?: string | null; stale?: boolean; note?: string; pendingText?: string }> = {
    peVsMarket: {
      v: num(i.peVsMarketPct) ? i.peVsMarketPct : null,
      text: num(i.peVsMarketPct) ? `${signed(i.peVsMarketPct)}% vs ${i.marketLabel ?? "market"} median${num(i.trailingPE) ? ` (P/E ${x(i.trailingPE)})` : ""}` : undefined,
      asOf: i.fundamentalsAsOf, stale: fundStale,
    },
    peVsIndustry: {
      v: num(i.peVsSectorPct) ? i.peVsSectorPct : null,
      text: num(i.peVsSectorPct) ? `${signed(i.peVsSectorPct)}% vs ${i.sector ?? "sector"} median` : undefined,
      asOf: i.fundamentalsAsOf, stale: fundStale,
      note: num(i.sectorNames) && i.sectorNames >= cfg.medians.broadSectorNames ? `Broad comparison: all ${i.sectorNames} ${i.sector ?? "sector"} companies in the S&P 500 and TSX 60, not a close peer group.` : undefined,
    },
    trailingPeVsOwn5y: {
      v: num(i.trailingPE) && num(i.trailingPe5yMedian) && i.trailingPe5yMedian > 0 ? pctVs(i.trailingPE, i.trailingPe5yMedian) : null,
      text: num(i.trailingPE) && num(i.trailingPe5yMedian) && i.trailingPe5yMedian > 0 ? `${signed(pctVs(i.trailingPE, i.trailingPe5yMedian))}% (${x(i.trailingPE)} vs ${x(i.trailingPe5yMedian)})` : undefined,
      asOf: i.trailingPe5yAsOf, stale: isStale(i.trailingPe5yAsOf, i.today, slowLimit),
      pendingText: "source pending: needs the 5-year monthly P/E history, pulled when the stock is scored",
    },
    peVsOwn5y: {
      v: num(i.forwardPE) && num(i.forwardPE5yAvg) && i.forwardPE5yAvg > 0 ? pctVs(i.forwardPE, i.forwardPE5yAvg) : null,
      text: num(i.forwardPE) && num(i.forwardPE5yAvg) && i.forwardPE5yAvg > 0 ? `${signed(pctVs(i.forwardPE, i.forwardPE5yAvg))}% (${x(i.forwardPE)} vs ${x(i.forwardPE5yAvg)})` : undefined,
      asOf: i.valuationAsOf, stale: isStale(i.valuationAsOf, i.today, slowLimit),
      note: i.forwardPeNote ?? undefined,
      pendingText: num(i.forwardPE) ? `${x(i.forwardPE)} now; source pending: the 5-year average comes from a FactSet analyst round-up email, none on file` : "source pending: needs a FactSet analyst round-up email for this name",
    },
    evEbitdaVsOwn5y: {
      v: num(i.evEbitda) && num(i.evEbitda5yAvg) && i.evEbitda5yAvg > 0 ? pctVs(i.evEbitda, i.evEbitda5yAvg) : null,
      text: num(i.evEbitda) && num(i.evEbitda5yAvg) && i.evEbitda5yAvg > 0 ? `${signed(pctVs(i.evEbitda, i.evEbitda5yAvg))}% (${x(i.evEbitda)} vs ${x(i.evEbitda5yAvg)})` : undefined,
      asOf: i.valuationAsOf, stale: isStale(i.valuationAsOf, i.today, slowLimit),
      pendingText: "source pending: needs a FactSet analyst round-up email for this name",
    },
    peg: { v: num(i.peg) && i.peg > 0 ? i.peg : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    revenueGrowth: { v: num(i.revenueGrowth) ? i.revenueGrowth : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    epsGrowth: { v: num(i.epsGrowth) ? i.epsGrowth : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    operMargin: { v: num(i.operMargin) ? i.operMargin : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    fcfMargin: { v: num(i.fcfMargin) ? i.fcfMargin : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    roic: { v: num(i.roic) ? i.roic : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    interestCoverage: { v: num(i.interestCoverage) ? i.interestCoverage : null, asOf: i.fundamentalsAsOf, stale: fundStale },
    leverage: { v: num(i.netDebtEbitda) ? i.netDebtEbitda : null, asOf: i.fundamentalsAsOf, stale: fundStale },
  };
  return cfg.fundamentals.metrics.map((def: Metric): MetricRow => {
    const e = m[def.id] ?? { v: null };
    const base = { id: def.id, group: def.group, label: def.label, asOf: day(e.asOf), ...(e.note ? { note: e.note } : {}) };
    if (e.v == null && i.noDebt && (def.id === "interestCoverage" || def.id === "leverage")) return { ...base, v: null, value: "no debt", read: "positive", stale: Boolean(e.stale) };
    if (e.v == null) return { ...base, v: null, asOf: null, value: e.pendingText ?? "no data", read: "pending" };
    const plain = `${def.unit.startsWith("%") ? signedIfGrowth(def.id, e.v) + "%" : fmt(e.v, def.id === "peg" || def.id === "leverage" ? 2 : 1) + "x"}`;
    return { ...base, v: e.v, value: e.text ?? plain, read: metricRead(e.v, def, cfg.neutralBandPct), stale: Boolean(e.stale) };
  });
}

/** Growth figures carry their sign; margins and returns do not need one. */
function signedIfGrowth(id: string, v: number): string {
  return id === "revenueGrowth" || id === "epsGrowth" ? signed(v) : fmt(v);
}

const strip = (r: MetricRow): SignalRow => ({ label: r.label, value: r.value, read: r.read, ...(r.asOf ? { asOf: r.asOf } : {}), ...(r.stale ? { stale: true } : {}), ...(r.note ? { note: r.note } : {}) });

function valuationFigure(rows: MetricRow[]): string | undefined {
  const pick = (id: string) => rows.find((r) => r.id === id && r.v != null);
  const s = pick("peVsIndustry"), mk = pick("peVsMarket"), own = pick("peVsOwn5y") ?? pick("trailingPeVsOwn5y");
  const parts: string[] = [];
  if (mk) parts.push(`P/E ${signed(mk.v as number, 0)}% vs market`);
  if (s) parts.push(`${signed(s.v as number, 0)}% vs sector`);
  if (!parts.length && own) parts.push(`P/E ${signed(own.v as number, 0)}% vs own avg`);
  if (!parts.length) {
    const peg = pick("peg");
    if (peg) parts.push(`PEG ${fmt(peg.v as number, 1)}x`);
  }
  return parts.length ? parts.join("; ") : undefined;
}

function qualityFigure(rows: MetricRow[], noDebt?: boolean): string | undefined {
  const pick = (id: string) => rows.find((r) => r.id === id && r.v != null);
  const parts: string[] = [];
  const rev = pick("revenueGrowth"), roic = pick("roic"), lev = pick("leverage"), eps = pick("epsGrowth");
  if (rev) parts.push(`Rev ${signed(rev.v as number, 0)}%`);
  else if (eps) parts.push(`EPS ${signed(eps.v as number, 0)}%`);
  if (roic) parts.push(`ROIC ${fmt(roic.v as number, 0)}%`);
  else if (lev) parts.push(`debt ${fmt(lev.v as number, 1)}x`);
  else if (noDebt) parts.push("no debt");
  return parts.length ? parts.join("; ") : undefined;
}

function fundamentalSources(i: SignalInput, cfg: SignalConfig, group?: "valuation" | "quality"): SignalSource[] {
  const out: SignalSource[] = [source("FactSet figures", i.fundamentalsAsOf, i.today, cfg.staleAfterDays)];
  if (group !== "quality") {
    if (num(i.forwardPE5yAvg) || num(i.evEbitda5yAvg)) out.push(source("FactSet analyst round-up (5-year averages)", i.valuationAsOf, i.today, cfg.reportStaleAfterDays));
    if (num(i.trailingPe5yMedian)) out.push(source("5-year P/E history", i.trailingPe5yAsOf, i.today, cfg.reportStaleAfterDays));
  }
  return out;
}

/** Fundamentals as ONE signal: every valuation and quality metric together (the default). */
export function fundamentalsSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  const rows = metricRows(i, cfg);
  const f = cfg.fundamentals;
  const sources = fundamentalSources(i, cfg);
  return { ...tally(rows, f.minMetrics, f.netForPositive, f.netForNegative), rows: rows.map(strip), figure: valuationFigure(rows) ?? qualityFigure(rows, i.noDebt), asOf: day(i.fundamentalsAsOf), sources, stale: anyStale(sources) };
}

/** Valuation on its own (the split view): cheap or expensive against the market, the sector and its own history. */
export function valuationSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  const rows = metricRows(i, cfg).filter((r) => r.group === "valuation");
  const t = cfg.fundamentals.split.valuation;
  const sources = fundamentalSources(i, cfg, "valuation");
  return { ...tally(rows, t.minMetrics, t.netForPositive, t.netForNegative), rows: rows.map(strip), figure: valuationFigure(rows), asOf: day(i.fundamentalsAsOf), sources, stale: anyStale(sources) };
}

/** Quality & Growth on its own (the split view): growth, margins, returns and the balance sheet. */
export function qualitySignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  const rows = metricRows(i, cfg).filter((r) => r.group === "quality");
  const t = cfg.fundamentals.split.quality;
  const sources = fundamentalSources(i, cfg, "quality");
  return { ...tally(rows, t.minMetrics, t.netForPositive, t.netForNegative), rows: rows.map(strip), figure: qualityFigure(rows, i.noDebt), asOf: day(i.fundamentalsAsOf), sources, stale: anyStale(sources) };
}

export function analystSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  const rows: SignalRow[] = [{ label: "Average rating", value: "source pending", read: "pending" }];
  const up = num(i.revUp) ? i.revUp : null;
  const down = num(i.revDown) ? i.revDown : null;
  const count = num(i.analystCount) ? i.analystCount : null;
  if (up == null || down == null) {
    rows.push({ label: "Estimate revisions, 30 days", value: "no data", read: "pending" });
    return { state: "pending", summary: "No revision data on file", rows, asOf: i.streetAsOf };
  }
  const base = count != null && count >= cfg.analyst.minAnalysts ? count : Math.max(up + down, 1);
  const share = (up - down) / base;
  const read: SignalState = share >= cfg.analyst.positiveAboveShare ? "positive" : share <= cfg.analyst.negativeBelowShare ? "negative" : "neutral";
  rows.push({ label: "Estimate revisions, 30 days", value: `${up} up, ${down} down${count != null ? ` of ${count} analysts` : ""}`, read });
  return { state: read, summary: read === "positive" ? "Estimates rising ▲" : read === "negative" ? "Estimates falling ▼" : "Estimates flat", rows, asOf: i.streetAsOf };
}

/** ▲ / ▼ / "" for the revision trend, for the grid cell. */
export function revisionArrow(s: Signal): string {
  return s.state === "positive" ? "▲" : s.state === "negative" ? "▼" : s.state === "neutral" ? "→" : "";
}

export function upsideSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  if (!num(i.avgTarget) || !num(i.price) || !(i.price > 0) || !(i.avgTarget > 0)) return { state: "pending", summary: "No street target or price on file", rows: [{ label: "Average street target", value: num(i.avgTarget) ? fmt(i.avgTarget, 2) : "no data", read: "pending" }], asOf: i.streetAsOf };
  const up = pctVs(i.avgTarget, i.price);
  const read: SignalState = up > cfg.upside.positiveAbovePct ? "positive" : up < cfg.upside.negativeBelowPct ? "negative" : "neutral";
  return {
    state: read,
    summary: `${up >= 0 ? "+" : ""}${fmt(up)}% to target`,
    rows: [
      { label: "Average street target", value: fmt(i.avgTarget, 2), read },
      { label: "Price", value: fmt(i.price, 2), read: "neutral" },
      { label: "Upside", value: `${up >= 0 ? "+" : ""}${fmt(up)}%`, read },
    ],
    asOf: i.streetAsOf,
  };
}

const houseRead = (r: HouseRating | undefined): SignalState => (r === "outperform" ? "positive" : r === "underperform" ? "negative" : r === "neutral" ? "neutral" : "pending");
const houseLabel = (r: HouseRating | undefined) => (r === "outperform" ? "Outperform" : r === "underperform" ? "Underperform" : r === "neutral" ? "Neutral" : r === "not-covered" ? "Not covered" : "No report on file");

/** Positive only when BOTH rate it positively; negative when both negative; neutral when mixed or one is missing; pending when neither is on file. */
export function houseSignal(i: SignalInput): Signal {
  const a = houseRead(i.rbc?.rating);
  const b = houseRead(i.jpm?.rating);
  const row = (name: string, e: SignalInput["rbc"], read: SignalState): SignalRow => ({ label: name, value: `${houseLabel(e?.rating)}${num(e?.target) ? ` · target ${fmt(e!.target as number, 2)}` : ""}${e?.asOf ? ` · ${e.asOf}` : ""}`, read });
  const rows = [row("RBC", i.rbc, a), row("J.P. Morgan", i.jpm, b)];
  if (a === "pending" && b === "pending") return { state: "pending", summary: "No RBC or J.P. Morgan rating on file", rows };
  const state: SignalState = a === "positive" && b === "positive" ? "positive" : a === "negative" && b === "negative" ? "negative" : "neutral";
  return { state, summary: state === "positive" ? "Both rate it positively" : state === "negative" ? "Both rate it negatively" : a === "pending" || b === "pending" ? "One rating missing" : "Mixed", rows };
}

export function technicalsSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  const t = cfg.technicals;
  const rows: SignalRow[] = [];
  const techAsOf = day(i.technicalsAsOf);
  const techStale = isStale(i.technicalsAsOf, i.today, cfg.staleAfterDays);
  const dated = (r: SignalRow): SignalRow => (r.read === "pending" ? r : { ...r, ...(techAsOf ? { asOf: techAsOf } : {}), ...(techStale ? { stale: true } : {}) });
  const vs = (label: string, avg: number | null | undefined) => {
    if (!num(i.price) || !num(avg) || !(avg > 0)) return rows.push({ label, value: "no data", read: "pending" });
    const d = pctVs(i.price, avg);
    rows.push(dated({ label, value: `${d >= 0 ? "+" : ""}${fmt(d)}%`, read: d >= 0 ? "positive" : "negative" }));
  };
  vs("Price vs 50-day average", i.sma50);
  vs("Price vs 200-day average", i.sma200);
  if (num(i.rsi14)) rows.push(dated({ label: "RSI (14-day)", value: fmt(i.rsi14, 0), read: i.rsi14 >= t.rsi.overbought ? "negative" : i.rsi14 <= t.rsi.oversold ? "negative" : i.rsi14 >= 50 ? "positive" : "neutral" }));
  else rows.push({ label: "RSI (14-day)", value: "no data", read: "pending" });
  let figure: string | undefined;
  if (num(i.price) && num(i.week52High) && i.week52High > 0) {
    // Bands: within the first = positive, beyond the second = negative, between = neutral.
    // Rounded to a tenth first, so exactly 30% below does not tip over on floating-point noise.
    const below = Math.round(Math.max(-pctVs(i.price, i.week52High), 0) * 10) / 10;
    rows.push(dated({ label: "Below 52-week high", value: `${fmt(below)}%`, read: below <= t.high52.positiveWithinPct ? "positive" : below > t.high52.negativeBeyondPct ? "negative" : "neutral" }));
    figure = `${fmt(below, 0)}% below high`;
  } else rows.push({ label: "Below 52-week high", value: "no data", read: "pending" });
  const me = i.marketEdgeOpinion;
  rows.push({ label: "Market Edge opinion", value: me ? `${me.charAt(0).toUpperCase() + me.slice(1)}${day(i.marketEdgeSince) ? ` · since ${day(i.marketEdgeSince)}` : ""}` : "no data", read: !me ? "pending" : me === t.marketEdge.positive ? "positive" : me === t.marketEdge.negative ? "negative" : "neutral" });
  rows.push({ label: "On-balance volume", value: "source pending", read: "pending" });
  if (!figure && num(i.price) && num(i.sma200) && i.sma200 > 0) figure = `${signed(pctVs(i.price, i.sma200), 0)}% vs 200-day`;
  const sources: SignalSource[] = [source("Price and technical readings", i.technicalsAsOf, i.today, cfg.staleAfterDays)];
  if (me) sources.push({ label: "Market Edge opinion (manual upload; date the opinion last changed)", asOf: day(i.marketEdgeSince), stale: false });
  return { ...tally(rows, t.minChecks, t.netForPositive, t.netForNegative), rows, figure, asOf: techAsOf, sources, stale: anyStale(sources) };
}

export function relStrengthSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  if (!num(i.sia)) return { state: "pending", summary: "No SIA reading on file", rows: [{ label: "SIA SMAX (0 to 10)", value: "no data", read: "pending" }] };
  const read: SignalState = i.sia >= cfg.relStrength.positiveAtOrAbove ? "positive" : i.sia <= cfg.relStrength.negativeAtOrBelow ? "negative" : "neutral";
  const src = source("SIA reading (manual upload)", i.siaAsOf, i.today, cfg.staleAfterDays);
  return { state: read, summary: `SMAX ${fmt(i.sia, 0)} of 10`, rows: [{ label: "SIA SMAX (0 to 10)", value: fmt(i.sia, 0), read, ...(src.asOf ? { asOf: src.asOf } : {}), ...(src.stale ? { stale: true } : {}) }], figure: `SMAX ${fmt(i.sia, 0)}`, asOf: src.asOf, sources: [src], stale: src.stale };
}

/**
 * Analysts — ONE signal (team's call, Nov 26 2026): the street's average
 * target against the price (this IS the consensus read; FactSet supplies no
 * rating on our plan), the 30-day trend in estimate revisions, and the two
 * house views (RBC, J.P. Morgan). Each reads on its own; the signal is
 * positive when at least `netForPositive` more read well than poorly.
 * The targets sit behind the cell: `target` is the street's, shown in bold.
 */
export function analystsSignal(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG): Signal {
  const up = upsideSignal(i, cfg);
  const rev = analystSignal(i, cfg);
  const a = houseRead(i.rbc?.rating);
  const b = houseRead(i.jpm?.rating);
  const streetStale = isStale(i.streetAsOf, i.today, cfg.staleAfterDays);
  const streetDate = day(i.streetAsOf);
  const house = (name: string, e: SignalInput["rbc"], read: SignalState): SignalRow => ({
    label: name,
    value: `${houseLabel(e?.rating)}${num(e?.target) ? ` · target ${fmt(e!.target as number, 2)}` : ""}${e?.asOf ? ` · ${e.asOf}` : ""}`,
    read,
    ...(day(e?.asOf) ? { asOf: day(e?.asOf) } : {}),
    ...(read !== "pending" && isStale(e?.asOf, i.today, cfg.reportStaleAfterDays) ? { stale: true } : {}),
  });
  const revRow = rev.rows.find((r) => r.label.startsWith("Estimate revisions")) ?? { label: "Estimate revisions, 30 days", value: "no data", read: "pending" as const };
  const street = (r: SignalRow): SignalRow => (r.read === "pending" ? r : { ...r, ...(streetDate ? { asOf: streetDate } : {}), ...(streetStale ? { stale: true } : {}) });
  const rows: SignalRow[] = [
    street({ label: "Street target vs price", value: up.state === "pending" ? "no data" : `${up.summary}${num(i.avgTarget) ? ` (target ${fmt(i.avgTarget, 2)}${num(i.analystCount) ? `, ${i.analystCount} analysts` : ""})` : ""}`, read: up.state }),
    street({ label: "Estimate revisions, 30 days", value: `${revRow.value}${rev.state === "pending" ? "" : ` ${revisionArrow(rev)}`}`, read: rev.state }),
    house("RBC", i.rbc, a),
    house("J.P. Morgan", i.jpm, b),
  ];
  const t = cfg.analysts;
  const sources: SignalSource[] = [source("Street estimates (FactSet)", i.streetAsOf, i.today, cfg.staleAfterDays)];
  if (a !== "pending") sources.push(source("RBC report (manual upload)", i.rbc?.asOf, i.today, cfg.reportStaleAfterDays));
  if (b !== "pending") sources.push(source("J.P. Morgan report (manual upload)", i.jpm?.asOf, i.today, cfg.reportStaleAfterDays));
  return {
    ...tally(rows, t.minChecks, t.netForPositive, t.netForNegative),
    rows,
    asOf: i.streetAsOf,
    ...(num(i.avgTarget) && i.avgTarget > 0 ? { target: fmt(i.avgTarget, 2) } : {}),
    ...(up.state !== "pending" ? { figure: up.summary.replace(" to target", "") } : {}),
    sources,
    stale: anyStale(sources),
  };
}

export type SignalSet = Record<SignalKey, Signal> & { positives: number; withData: number; split: boolean };

/**
 * Every signal for one name, plus the count of positives (a count, not a
 * score). The count covers the columns in view: Fundamentals, or Valuation
 * and Quality & Growth when the split is on.
 */
export function computeSignals(i: SignalInput, cfg: SignalConfig = SIGNAL_CONFIG, opts: { split?: boolean } = {}): SignalSet {
  const split = Boolean(opts.split);
  const s: Record<SignalKey, Signal> = {
    fundamentals: fundamentalsSignal(i, cfg),
    valuation: valuationSignal(i, cfg),
    quality: qualitySignal(i, cfg),
    analysts: analystsSignal(i, cfg),
    technicals: technicalsSignal(i, cfg),
    relStrength: relStrengthSignal(i, cfg),
  };
  const shown = signalColumns(split).map((c) => s[c.key]);
  return { ...s, positives: shown.filter((x) => x.state === "positive").length, withData: shown.filter((x) => x.state !== "pending").length, split };
}
