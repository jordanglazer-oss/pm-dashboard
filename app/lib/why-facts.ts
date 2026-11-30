/**
 * The facts on file behind a "why we own it" point (Nov 30 2026) — PURE.
 *
 * `buildFacts` turns what the dashboard already holds for ONE holding into a
 * flat list of dated, sourced facts. `supportFor` picks the facts that back a
 * plain-language point; `withFacts` fills a draft's sub-points and risks from
 * them; `fromModelDraft` turns the optional AI draft into points, keeping ONLY
 * what cites a fact that was supplied.
 *
 * A fact is a figure or a statement COPIED from a store, with its source and
 * date. Nothing here is computed opinion: no score, no rating of ours. A point
 * with nothing on file to back it gets an empty list (the page then says "no
 * data on file yet"); a figure is never filled in.
 *
 * Where each kind of fact comes from:
 *   analysts       pm:analyst-snapshots (FactSet street target, analyst count,
 *                  30-day estimate revisions; RBC / J.P. Morgan rating + target;
 *                  Morningstar stars / fair value / moat), pm:analyst-reports
 *                  (each bank's thesis bullets and reported KPIs),
 *                  pm:analyst-report-history:<TICKER> (a target or rating change)
 *   valuation /    pm:signal-fundamentals (P/E vs market and sector, EV/EBITDA,
 *   growth / etc.  net debt, interest coverage, cash-flow margin, ROIC, growth)
 *   results /      pm:street-takeaways (latest results recap lines, guidance
 *   news           changes, news flashes)
 *   thesis         pm:position-theses (a pillar's signed status and note, its
 *                  measures read across every recap; breakers → risks)
 *   fund           pm:fund-one-pagers (record, fees, role, manager, risks) and
 *                  the fund data on pm:stocks (Morningstar stars, fee)
 */

import { MAX_POINTS, MAX_RISKS, MAX_SUPPORT, cleanPoints, cleanRisks, type WhyPoint, type WhyRisk, type WhySupport } from "./why-we-own";

export type FactTopic = "analysts" | "valuation" | "growth" | "profitability" | "balance sheet" | "results" | "news" | "thesis" | "fund";

export type WhyFact = {
  /** Stable across days, so a stored sub-point can be refreshed to the current figure. */
  id: string;
  topic: FactTopic;
  text: string;
  source: string;
  asOf?: string;
  /** Set on facts that belong to one thesis pillar. */
  pillarId?: string;
  /** A fact that describes a risk (a bank's risk list, a breaker, a one-pager risk). */
  risk?: boolean;
};

// ── inputs (loose on purpose: each is a slice of a stored blob) ───────────

type Num = number | null | undefined;
type Entry = { rating?: string; target?: number; targetOriginal?: number; targetCurrency?: string; asOf?: string } | undefined;
type Report = { asOf?: string; thesis?: string[]; risks?: string[]; valuationBasis?: string; industryKpis?: { metric: string; value: string; period?: string; reported: boolean }[] } | undefined;
type HistoryEntry = { asOf?: string; recordedAt?: string; rating?: string; target?: number; targetCurrency?: string };

export type FactsInput = {
  symbol: string;
  price?: Num;
  currency?: string | null;
  isFund?: boolean;
  snapshot?: {
    rbc?: Entry;
    jpm?: Entry;
    factset?: { averageTarget?: number; analystCount?: number; revUp?: number; revDown?: number; asOf?: string };
    morningstar?: { stars?: number; fairValue?: number; moat?: string; asOf?: string };
  } | null;
  reports?: { rbc?: Report; jpm?: Report; morningstar?: Report } | null;
  reportHistory?: Partial<Record<"rbc" | "jpm" | "morningstar", HistoryEntry[]>> | null;
  fundamentals?: {
    at?: string;
    pe?: Num; peVsMarketPct?: Num; peVsSectorPct?: Num; evEbitda?: Num; netDebtEbitda?: Num; interestCoverage?: Num; noDebt?: boolean;
    fcfMargin?: Num; roic?: Num; revenueGrowth?: Num; peg?: Num; forwardPE5yAvg?: Num; ntmPe?: Num; valuationAsOf?: string | null;
  } | null;
  takeaways?: {
    kind?: string; date: string; event?: string; headline?: string;
    results?: { label: string; actual?: string; consensus?: string; yoy?: string }[];
    guidanceLines?: { period: string; metric: string; value: string; priorGuidance?: string; direction?: string }[];
  }[] | null;
  thesis?: {
    pillars?: { id?: string; title?: string; claim?: string; status?: string; statusSince?: string; statusNote?: string }[];
    killConditions?: { id?: string; kind?: string; note?: string; theme?: string; pillarId?: string; trippedAt?: string | null; describe?: string }[];
    underwrittenAt?: string;
  } | null;
  /** pillarTrends() output for this ticker: pillar id → each measure's points, newest first. */
  trends?: Record<string, { label: string; points: { date: string; event?: string; display: string }[] }[]> | null;
  pager?: { record?: string; fees?: string; role?: string; manager?: { firm?: string; team?: string; since?: string }; risks?: string[]; signedAt?: string; updatedAt?: string } | null;
  fundData?: { starRating?: number; expenseRatio?: number; holdingsAsOf?: string; morningstar?: { medalist?: string; filedAt?: string } } | null;
};

const fin = (v: Num): v is number => typeof v === "number" && Number.isFinite(v);
const day = (iso?: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : undefined);
const num = (v: number, d = 1) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(d)).replace(/\.0+$/, "");
const signed = (v: number, d = 0) => `${v >= 0 ? "+" : "-"}${num(Math.abs(v), d)}%`;
const money = (v: number, cur?: string | null) => `${cur && cur !== "USD" ? (cur === "CAD" ? "C$" : `${cur} `) : "$"}${v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : num(v, 2)}`;
const RATING: Record<string, string> = { outperform: "Outperform", neutral: "Neutral", underperform: "Underperform" };
const BANK: Record<string, string> = { rbc: "RBC", jpm: "J.P. Morgan", morningstar: "Morningstar" };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const short = (s: string, max = 240) => (s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s);

/** Which subjects a line of text is about, by keyword. Used to pair a point with facts; an unmatched point gets none. */
export function topicsOf(text: string): FactTopic[] {
  const t = text.toLowerCase();
  const out: FactTopic[] = [];
  const add = (topic: FactTopic, rx: RegExp) => rx.test(t) && out.push(topic);
  add("analysts", /analyst|estimate|target|street|consensus|rating|upgrad|downgrad|revision|expectation|morningstar|\brbc\b|j\.?p\.? ?morgan/);
  add("valuation", /valuation|cheap|expensive|multiple|p\/e|price.to.earnings|discount|premium|priced|trades at|fair value|ev\/ebitda/);
  add("growth", /grow|growth|demand|expan|revenue|sales|backlog|orders|market share|adoption|volume/);
  add("profitability", /margin|profit|return on|roic|cash flow|cash generation|earnings power|pricing power|efficien|operating leverage/);
  add("balance sheet", /balance sheet|debt|leverage|net cash|liquidity|interest cover|financial strength|credit/);
  add("results", /result|quarter|beat|miss|guidance|outlook|reported|delivered|execution/);
  add("fund", /manager|fund|fee|\bmer\b|track record|low cost|diversif|index|category|benchmark/);
  return out;
}

/** Every fact on file for one holding, most useful first within each kind. */
export function buildFacts(i: FactsInput): WhyFact[] {
  const out: WhyFact[] = [];
  const push = (f: WhyFact) => f.text.trim() && out.push({ ...f, text: short(f.text.trim()), ...(f.asOf ? { asOf: day(f.asOf) } : {}) });
  const cur = i.currency ?? undefined;

  // ── analysts ──
  const fs = i.snapshot?.factset;
  if (fs && fin(fs.averageTarget) && fs.averageTarget > 0) {
    const vs = fin(i.price) && i.price > 0 ? ` vs price ${money(i.price, cur)} (${signed((fs.averageTarget / i.price - 1) * 100)})` : "";
    push({ id: "street-target", topic: "analysts", text: `Street average target ${money(fs.averageTarget, cur)}${vs}${fin(fs.analystCount) ? `, ${fs.analystCount} analysts` : ""}`, source: "FactSet", asOf: fs.asOf });
  }
  if (fs && (fin(fs.revUp) || fin(fs.revDown))) {
    push({ id: "street-revisions", topic: "analysts", text: `Earnings estimates in the last 30 days: ${fs.revUp ?? 0} raised, ${fs.revDown ?? 0} lowered`, source: "FactSet", asOf: fs.asOf });
  }
  for (const b of ["rbc", "jpm"] as const) {
    const e = i.snapshot?.[b];
    if (!e || !e.rating || e.rating === "not-covered") continue;
    const target = fin(e.targetOriginal) ? money(e.targetOriginal, e.targetCurrency) : fin(e.target) ? money(e.target, cur) : null;
    push({ id: `${b}-rating`, topic: "analysts", text: `${BANK[b]}: ${RATING[e.rating] ?? e.rating}${target ? `, target ${target}` : ""}`, source: `${BANK[b]} report`, asOf: e.asOf });
  }
  const ms = i.snapshot?.morningstar;
  if (ms && (fin(ms.stars) || fin(ms.fairValue) || ms.moat)) {
    const bits = [fin(ms.stars) ? `${ms.stars} stars` : null, fin(ms.fairValue) ? `fair value ${money(ms.fairValue, cur)}` : null, ms.moat ? `${ms.moat} moat` : null].filter(Boolean);
    push({ id: "morningstar-rating", topic: "valuation", text: `Morningstar: ${bits.join(", ")}`, source: "Morningstar report", asOf: ms.asOf });
  }
  for (const b of ["rbc", "jpm", "morningstar"] as const) {
    const h = i.reportHistory?.[b];
    if (!h || h.length < 2) continue;
    const prev = h[h.length - 2], last = h[h.length - 1];
    if (fin(prev.target) && fin(last.target) && prev.target !== last.target && (prev.targetCurrency ?? "") === (last.targetCurrency ?? "")) {
      push({ id: `${b}-target-change`, topic: "analysts", text: `${BANK[b]} ${last.target > prev.target ? "raised" : "lowered"} its target from ${money(prev.target, prev.targetCurrency)} to ${money(last.target, last.targetCurrency)}`, source: `${BANK[b]} report`, asOf: last.asOf ?? last.recordedAt });
    }
    if (prev.rating && last.rating && prev.rating !== last.rating) {
      push({ id: `${b}-rating-change`, topic: "analysts", text: `${BANK[b]} moved its rating from ${RATING[prev.rating] ?? prev.rating} to ${RATING[last.rating] ?? last.rating}`, source: `${BANK[b]} report`, asOf: last.asOf ?? last.recordedAt });
    }
  }
  for (const b of ["rbc", "jpm", "morningstar"] as const) {
    const r = i.reports?.[b];
    if (!r) continue;
    (r.thesis ?? []).slice(0, 4).forEach((t, n) => push({ id: `${b}-thesis-${n}`, topic: topicsOf(t)[0] ?? "analysts", text: `${BANK[b]}: ${t}`, source: `${BANK[b]} report`, asOf: r.asOf }));
    (r.industryKpis ?? []).filter((k) => k.reported).slice(0, 4).forEach((k) => push({ id: `${b}-kpi-${slug(k.metric)}`, topic: topicsOf(k.metric)[0] ?? "results", text: `${k.metric}: ${k.value}${k.period ? ` (${k.period})` : ""}, as reported by the company`, source: `${BANK[b]} report`, asOf: r.asOf }));
    if (r.valuationBasis) push({ id: `${b}-valuation-basis`, topic: "valuation", text: `${BANK[b]} values it on ${r.valuationBasis}`, source: `${BANK[b]} report`, asOf: r.asOf });
    (r.risks ?? []).slice(0, 3).forEach((t, n) => push({ id: `${b}-risk-${n}`, topic: topicsOf(t)[0] ?? "analysts", text: t, source: `${BANK[b]} report`, asOf: r.asOf, risk: true }));
  }

  // ── FactSet fundamentals ──
  const f = i.fundamentals;
  if (f) {
    const at = f.at;
    if (fin(f.pe)) {
      const vs = [fin(f.peVsMarketPct) ? `${signed(f.peVsMarketPct)} vs the market` : null, fin(f.peVsSectorPct) ? `${signed(f.peVsSectorPct)} vs its sector` : null].filter(Boolean).join(", ");
      push({ id: "fund-pe", topic: "valuation", text: `P/E ${num(f.pe)}${vs ? ` (${vs})` : ""}`, source: "FactSet", asOf: at });
    }
    if (fin(f.ntmPe) && fin(f.forwardPE5yAvg)) push({ id: "fund-pe-history", topic: "valuation", text: `Forward P/E ${num(f.ntmPe)} vs its own 5-year average ${num(f.forwardPE5yAvg)}`, source: "FactSet alert", asOf: f.valuationAsOf ?? undefined });
    if (fin(f.evEbitda)) push({ id: "fund-ev-ebitda", topic: "valuation", text: `EV/EBITDA ${num(f.evEbitda)}`, source: "FactSet", asOf: at });
    if (fin(f.peg)) push({ id: "fund-peg", topic: "valuation", text: `P/E to growth ${num(f.peg, 2)}`, source: "FactSet", asOf: at });
    if (fin(f.revenueGrowth)) push({ id: "fund-revenue-growth", topic: "growth", text: `Revenue growth ${signed(f.revenueGrowth, 1)} over the last 12 months`, source: "FactSet", asOf: at });
    if (fin(f.roic)) push({ id: "fund-roic", topic: "profitability", text: `Return on invested capital ${num(f.roic)}%`, source: "FactSet", asOf: at });
    if (fin(f.fcfMargin)) push({ id: "fund-fcf-margin", topic: "profitability", text: `Free cash flow is ${num(f.fcfMargin)}% of sales`, source: "FactSet", asOf: at });
    if (f.noDebt) push({ id: "fund-net-debt", topic: "balance sheet", text: "No debt on file", source: "FactSet", asOf: at });
    else if (fin(f.netDebtEbitda)) push({ id: "fund-net-debt", topic: "balance sheet", text: f.netDebtEbitda < 0 ? "Net cash (more cash than debt)" : `Net debt is ${num(f.netDebtEbitda)}x EBITDA`, source: "FactSet", asOf: at });
    if (!f.noDebt && fin(f.interestCoverage)) push({ id: "fund-interest-coverage", topic: "balance sheet", text: `Operating income covers interest ${num(f.interestCoverage)} times`, source: "FactSet", asOf: at });
  }

  // ── FactSet alerts: latest results, guidance, news ──
  const all = [...(i.takeaways ?? [])].sort((a, b) => (a.date < b.date ? 1 : -1));
  const recap = all.find((t) => t.kind === "metrics" && (t.results?.length || t.guidanceLines?.length));
  if (recap) {
    const ev = recap.event ? `${recap.event}: ` : "";
    (recap.results ?? []).filter((r) => r.actual).slice(0, 6).forEach((r) =>
      push({ id: `recap-${slug(r.label)}`, topic: topicsOf(r.label)[0] ?? "results", text: `${ev}${r.label} ${r.actual}${r.consensus ? ` vs ${r.consensus} expected` : ""}${r.yoy ? ` (${r.yoy} year over year)` : ""}`, source: "FactSet alert", asOf: recap.date }));
    (recap.guidanceLines ?? []).slice(0, 3).forEach((g) =>
      push({ id: `guide-${slug(`${g.period}-${g.metric}`)}`, topic: "results", text: `Guidance for ${g.period} ${g.metric}: ${g.value}${g.priorGuidance ? ` (was ${g.priorGuidance})` : ""}${g.direction ? `, ${g.direction}` : ""}`, source: "FactSet alert", asOf: recap.date }));
  }
  all.filter((t) => t.kind === "news" && t.headline).slice(0, 2).forEach((t, n) => push({ id: `news-${n}`, topic: "news", text: t.headline!, source: "FactSet alert", asOf: t.date }));

  // ── thesis: pillars and breakers ──
  for (const p of i.thesis?.pillars ?? []) {
    if (!p?.id) continue;
    if (p.status) push({ id: `pillar-${p.id}-status`, topic: "thesis", pillarId: p.id, text: `Signed status: ${p.status}${p.statusNote ? `. ${p.statusNote}` : ""}`, source: "Thesis", asOf: p.statusSince });
    for (const tr of i.trends?.[p.id] ?? []) {
      const pts = tr.points.slice(0, 3);
      if (!pts.length) continue;
      push({ id: `pillar-${p.id}-${slug(tr.label)}`, topic: "thesis", pillarId: p.id, text: `${tr.label}: ${pts.map((x) => `${x.display}${x.event ? ` (${x.event})` : ""}`).join("; then before that ")}`, source: "FactSet alert", asOf: pts[0].date });
    }
  }
  for (const c of i.thesis?.killConditions ?? []) {
    if (!c?.id || (c.kind !== "metric" && c.kind !== "custom")) continue;
    const what = c.describe || c.note;
    if (!what) continue;
    push({ id: `breaker-${c.id}`, topic: "thesis", ...(c.pillarId ? { pillarId: c.pillarId } : {}), text: `${c.theme ? `${c.theme}: ` : ""}we would reconsider if this no longer holds: ${what}${c.trippedAt ? ` (tripped ${day(c.trippedAt) ?? ""})` : ""}`, source: "Thesis", asOf: c.trippedAt ?? i.thesis?.underwrittenAt, risk: true });
  }

  // ── funds ──
  const pg = i.pager;
  if (pg) {
    const at = pg.signedAt ?? pg.updatedAt;
    if (pg.record) push({ id: "pager-record", topic: "fund", text: pg.record, source: "Fund one-pager", asOf: at });
    if (pg.fees) push({ id: "pager-fees", topic: "fund", text: pg.fees, source: "Fund one-pager", asOf: at });
    if (pg.role) push({ id: "pager-role", topic: "fund", text: pg.role, source: "Fund one-pager", asOf: at });
    const m = pg.manager;
    if (m && (m.firm || m.team)) push({ id: "pager-manager", topic: "fund", text: `Managed by ${[m.team, m.firm].filter(Boolean).join(", ")}${m.since ? ` since ${m.since}` : ""}`, source: "Fund one-pager", asOf: at });
    (pg.risks ?? []).slice(0, 3).forEach((t, n) => push({ id: `pager-risk-${n}`, topic: "fund", text: t, source: "Fund one-pager", asOf: at, risk: true }));
  }
  const fd = i.fundData;
  if (fd && (fin(fd.starRating) || fin(fd.expenseRatio))) {
    const fromReport = Boolean(fd.morningstar);
    const bits = [fin(fd.starRating) ? `${fd.starRating} stars` : null, fd.morningstar?.medalist ? `${fd.morningstar.medalist} medalist` : null, fin(fd.expenseRatio) ? `fee ${num(fd.expenseRatio, 2)}%` : null].filter(Boolean);
    push({ id: "fund-rating", topic: "fund", text: `Morningstar: ${bits.join(", ")}`, source: fromReport ? "Morningstar report" : "Fund data", asOf: fd.morningstar?.filedAt ?? fd.holdingsAsOf });
  }
  return out;
}

export const toSupport = (f: WhyFact): WhySupport => ({ text: f.text, source: f.source, ...(f.asOf ? { asOf: f.asOf } : {}), factId: f.id });

/**
 * The facts that back one point: its own pillar's facts first, then facts on
 * the subjects the point's wording is about. Risk facts never back a "why"
 * point. Empty when nothing on file matches (never padded).
 */
export function supportFor(text: string, pillarId: string | undefined, facts: WhyFact[], max = 4): WhySupport[] {
  const own = pillarId ? facts.filter((f) => !f.risk && f.pillarId === pillarId) : [];
  const topics = topicsOf(text);
  const byTopic = topics.length ? facts.filter((f) => !f.risk && !f.pillarId && topics.includes(f.topic)) : [];
  // One fact per subject first, so a point about growth and margins shows both.
  const spread: WhyFact[] = [];
  for (const t of topics) {
    const first = byTopic.find((f) => f.topic === t && !spread.includes(f));
    if (first) spread.push(first);
  }
  const rest = byTopic.filter((f) => !spread.includes(f));
  return [...own, ...spread, ...rest].slice(0, Math.min(max, MAX_SUPPORT)).map(toSupport);
}

/** Up to three risks from what is on file: thesis breakers first, then the banks' risk lists, then the one-pager's. */
export function risksFromFacts(facts: WhyFact[]): WhyRisk[] {
  const seen = new Set<string>();
  const out: WhyRisk[] = [];
  const order = (f: WhyFact) => (f.id.startsWith("breaker-") ? 0 : f.id.startsWith("pager-") ? 2 : 1);
  for (const f of facts.filter((x) => x.risk).sort((a, b) => order(a) - order(b))) {
    const k = f.text.toLowerCase().slice(0, 60);
    if (seen.has(k)) continue;
    seen.add(k);
    // The risk is stated in the source's own words; its sub-point says where it is from.
    out.push({ text: f.text.replace(/^(?:[^:]{0,40}: )?we would reconsider if this no longer holds: /i, "If this stops holding: "), support: [{ text: f.id.startsWith("breaker-") ? "A breaker written into the thesis" : "Named as a risk in the source", source: f.source, ...(f.asOf ? { asOf: f.asOf } : {}), factId: f.id }] });
    if (out.length >= MAX_RISKS) break;
  }
  return out;
}

/** Fill a draft's sub-points (and its risks, when it has none) from the facts on file. Text is never changed. */
export function withFacts(draft: { points: WhyPoint[]; risks?: WhyRisk[] }, facts: WhyFact[]): { points: WhyPoint[]; risks: WhyRisk[] } {
  const points = draft.points.map((p) => (p.support.length ? p : { ...p, support: supportFor(p.text, p.pillarId, facts) }));
  const risks = draft.risks?.length ? draft.risks : risksFromFacts(facts);
  return { points, risks };
}

/**
 * What to show under a point: a stored sub-point whose fact is still on file
 * shows the CURRENT figure and date; one whose fact has gone is shown as
 * stored; a point stored with none (an entry saved before sub-points existed)
 * is paired with the facts on file.
 */
export function liveSupport(point: WhyPoint, facts: WhyFact[] | null | undefined): WhySupport[] {
  if (!facts) return point.support;
  const byId = new Map(facts.map((f) => [f.id, f]));
  if (!point.support.length) return supportFor(point.text, point.pillarId, facts);
  return point.support.map((s) => (s.factId && byId.has(s.factId) ? toSupport(byId.get(s.factId)!) : s));
}

/**
 * Lines typed in the editor back into points: a line left as it was keeps its
 * pillar link and sub-points; a new or reworded line is paired with the facts
 * on file (none when nothing matches).
 */
export function pointsFromLines(lines: string[], prior: WhyPoint[], facts: WhyFact[] | null | undefined): WhyPoint[] {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  return cleanPoints(
    lines.map(norm).filter(Boolean).map((text) => {
      const same = prior.find((p) => norm(p.text) === text);
      if (same) return same.support.length || !facts ? same : { ...same, support: supportFor(text, same.pillarId, facts) };
      return { text, support: facts ? supportFor(text, undefined, facts) : [] };
    }),
  );
}

export function risksFromLines(lines: string[], prior: WhyRisk[]): WhyRisk[] {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  return cleanRisks(lines.map(norm).filter(Boolean).map((text) => prior.find((r) => norm(r.text) === text) ?? { text }));
}

// ── the optional AI draft ─────────────────────────────────────────────────

/** The numbered fact list the model is shown. It may cite a fact only by its number. */
export function factsForPrompt(facts: WhyFact[]): string {
  return facts.map((f, n) => `[${n + 1}] ${f.risk ? "(risk) " : ""}${f.text} | source: ${f.source}${f.asOf ? `, ${f.asOf}` : ""}`).join("\n");
}

type ModelItem = { text?: unknown; facts?: unknown };

/**
 * The model's answer → a draft. Each point and risk must cite at least one
 * fact BY NUMBER from the list it was shown; the sub-points are then built by
 * code from those facts (the model's wording never becomes a sub-point). A
 * point citing nothing, or only numbers that were not in the list, is DROPPED.
 */
export function fromModelDraft(answer: { points?: unknown; risks?: unknown } | null | undefined, facts: WhyFact[]): { points: WhyPoint[]; risks: WhyRisk[]; dropped: number } {
  let dropped = 0;
  const cited = (item: ModelItem): WhyFact[] => {
    const ids = Array.isArray(item.facts) ? item.facts : [];
    const seen = new Set<number>();
    const out: WhyFact[] = [];
    for (const raw of ids) {
      const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[^\d]/g, ""));
      if (!Number.isInteger(n) || n < 1 || n > facts.length || seen.has(n)) continue;
      seen.add(n);
      out.push(facts[n - 1]);
    }
    return out;
  };
  const points: WhyPoint[] = [];
  for (const raw of Array.isArray(answer?.points) ? (answer!.points as ModelItem[]) : []) {
    const text = typeof raw?.text === "string" ? raw.text.replace(/\s+/g, " ").trim() : "";
    const backing = raw ? cited(raw).filter((f) => !f.risk) : [];
    if (!text || !backing.length) {
      dropped++;
      continue;
    }
    const pillarId = backing.find((f) => f.pillarId)?.pillarId;
    points.push({ text, ...(pillarId ? { pillarId } : {}), support: backing.slice(0, MAX_SUPPORT).map(toSupport) });
  }
  const risks: WhyRisk[] = [];
  for (const raw of Array.isArray(answer?.risks) ? (answer!.risks as ModelItem[]) : []) {
    const text = typeof raw?.text === "string" ? raw.text.replace(/\s+/g, " ").trim() : "";
    const backing = raw ? cited(raw) : [];
    if (!text || !backing.length) {
      dropped++;
      continue;
    }
    risks.push({ text, support: backing.slice(0, MAX_SUPPORT).map(toSupport) });
  }
  return { points: cleanPoints(points.slice(0, MAX_POINTS)), risks: cleanRisks(risks.slice(0, MAX_RISKS)), dropped };
}
