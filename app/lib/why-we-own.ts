/**
 * "Why we own it" — 3 to 5 short, plain-language points per holding, each
 * backed by SUB-POINTS (the data on file behind it), plus 2 or 3 key risks.
 * Pure types + helpers; the store is read and written only by /api/why-we-own.
 *
 * Merged with the thesis (the team's decision, 2026-11-29): when a holding has
 * a thesis, each point is LINKED to a pillar (`pillarId`) — the pillar's claim
 * is the plain-language point and its signed status and evidence are
 * sub-points. The thesis itself (pm:position-theses) is read, never written.
 *
 * Redis: pm:why-we-own
 *   { entries: { [SYMBOL]: { points: [{ text, pillarId?, support: [{ text,
 *     source, asOf?, factId? }] }], risks?: [{ text, support? }],
 *     status: "draft" | "approved", source, approvedBy?, approvedAt?,
 *     updatedAt, history: prior versions (≤ 8) } } }
 * An entry saved before 2026-11-30 holds `points` as plain strings and no
 * risks; `normalizeEntry` reads both shapes, so nothing is migrated.
 * A draft is marked "draft: needs review" until a person approves it. Saving
 * ONE symbol is a read-merge-write; a prior version is kept in `history`.
 * Nothing is deleted when a position is sold. BACKED UP.
 */

export const WHY_KEY = "pm:why-we-own";
export const MAX_POINTS = 5;
export const MAX_RISKS = 3;
export const MAX_SUPPORT = 6;
export const MAX_HISTORY = 8;

export type WhySource = "from thesis" | "from one-pager" | "from the reports" | "written by hand";
export const WHY_SOURCES: WhySource[] = ["from thesis", "from one-pager", "from the reports", "written by hand"];

/** One fact on file that backs a point: what it says, where it is from, and its date. */
export type WhySupport = { text: string; source: string; asOf?: string; /** The fact's stable id (why-facts.ts), so the figure can be refreshed. */ factId?: string };
export type WhyPoint = { text: string; /** The thesis pillar this point is (ThesisPillar.id). */ pillarId?: string; support: WhySupport[] };
export type WhyRisk = { text: string; support?: WhySupport[] };

export type WhyVersion = { points: WhyPoint[]; risks?: WhyRisk[]; status: "draft" | "approved"; source: WhySource; approvedBy?: string; approvedAt?: string; updatedAt: string };
export type WhyEntry = WhyVersion & { history?: WhyVersion[] };
export type WhyStore = { entries: Record<string, WhyEntry>; updatedAt?: string };

export const whyKey = (symbol: string) => symbol.trim().toUpperCase().replace(/\.TO$/, "-T");

const line = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s.length > max ? s.slice(0, max - 3).trimEnd() + "…" : s;
};

export function cleanSupport(raw: unknown): WhySupport[] {
  if (!Array.isArray(raw)) return [];
  const out: WhySupport[] = [];
  for (const x of raw) {
    const o = (x ?? {}) as Record<string, unknown>;
    const text = line(o.text, 300);
    const source = line(o.source, 60);
    if (!text || !source) continue;
    const asOf = typeof o.asOf === "string" && /^\d{4}-\d{2}-\d{2}/.test(o.asOf) ? o.asOf.slice(0, 10) : undefined;
    const factId = line(o.factId, 80) || undefined;
    out.push({ text, source, ...(asOf ? { asOf } : {}), ...(factId ? { factId } : {}) });
    if (out.length >= MAX_SUPPORT) break;
  }
  return out;
}

/** Points in either shape (plain strings, as stored before 2026-11-30, or objects): trimmed, blanks dropped, capped. */
export function cleanPoints(raw: unknown): WhyPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: WhyPoint[] = [];
  for (const x of raw) {
    const o = typeof x === "string" ? { text: x } : ((x ?? {}) as Record<string, unknown>);
    const text = line((o as { text?: unknown }).text, 320);
    if (!text) continue;
    const pillarId = line((o as { pillarId?: unknown }).pillarId, 60) || undefined;
    out.push({ text, ...(pillarId ? { pillarId } : {}), support: cleanSupport((o as { support?: unknown }).support) });
    if (out.length >= MAX_POINTS) break;
  }
  return out;
}

export function cleanRisks(raw: unknown): WhyRisk[] {
  if (!Array.isArray(raw)) return [];
  const out: WhyRisk[] = [];
  for (const x of raw) {
    const o = typeof x === "string" ? { text: x } : ((x ?? {}) as Record<string, unknown>);
    const text = line((o as { text?: unknown }).text, 320);
    if (!text) continue;
    const support = cleanSupport((o as { support?: unknown }).support);
    out.push({ text, ...(support.length ? { support } : {}) });
    if (out.length >= MAX_RISKS) break;
  }
  return out;
}

/** One stored version in the current shape, whichever shape it was saved in. Unknown fields are kept. */
export function normalizeVersion<T extends Record<string, unknown>>(v: T): T & { points: WhyPoint[]; risks?: WhyRisk[] } {
  const risks = cleanRisks((v as { risks?: unknown }).risks);
  const out = { ...v, points: cleanPoints((v as { points?: unknown }).points) } as T & { points: WhyPoint[]; risks?: WhyRisk[] };
  if (risks.length) out.risks = risks;
  else delete (out as { risks?: unknown }).risks;
  return out;
}

/** A stored entry (and its history) in the current shape. Reading only: nothing is written back. */
export function normalizeEntry(e: WhyEntry | Record<string, unknown>): WhyEntry {
  const v = normalizeVersion(e as Record<string, unknown>) as unknown as WhyEntry;
  const history = Array.isArray((e as { history?: unknown }).history) ? ((e as { history: Record<string, unknown>[] }).history.map((h) => normalizeVersion(h)) as unknown as WhyVersion[]) : undefined;
  return history ? { ...v, history } : v;
}

export function normalizeStore(s: WhyStore): WhyStore {
  return { ...s, entries: Object.fromEntries(Object.entries(s.entries ?? {}).map(([k, e]) => [k, normalizeEntry(e)])) };
}

type ThesisLite = { why?: string; pillars?: unknown[]; killConditions?: unknown[] };
type PagerLite = { whyWeOwn?: string[]; headline?: string; risks?: string[] };

/**
 * A first draft from what is already on file, with NO model call: the thesis
 * pillars (stocks) or the one-pager's reasons (funds). Each pillar becomes a
 * point linked to it (`pillarId`); the sub-points and risks are added by
 * `withFacts` in why-facts.ts once the facts on file are loaded.
 */
export function draftFromOnFile(thesis: ThesisLite | null | undefined, pager: PagerLite | null | undefined): { points: WhyPoint[]; risks: WhyRisk[]; source: WhySource } | null {
  const pillars = (thesis?.pillars ?? []).filter((p): p is { id?: string; title?: string; claim?: string } => Boolean(p) && typeof p === "object");
  const fromPillars = cleanPoints(pillars.map((p) => ({ text: [p.title, p.claim].filter(Boolean).join(": "), pillarId: p.id })));
  if (fromPillars.length) return { points: fromPillars, risks: [], source: "from thesis" };
  const fromPager = cleanPoints(pager?.whyWeOwn ?? []);
  if (fromPager.length) return { points: fromPager, risks: cleanRisks(pager?.risks ?? []), source: "from one-pager" };
  const why = (thesis?.why ?? "").trim();
  if (why) {
    const sentences = cleanPoints(why.split(/(?<=[.!?])\s+|\n+/));
    if (sentences.length) return { points: sentences, risks: [], source: "from thesis" };
  }
  return null;
}

/** Merge one saved entry into the store, keeping the prior version in history. */
export function mergeWhy(store: WhyStore, symbol: string, next: WhyVersion): WhyStore {
  const k = whyKey(symbol);
  const prior = store.entries?.[k];
  const history = prior
    ? [...(prior.history ?? []), { points: prior.points, ...(prior.risks ? { risks: prior.risks } : {}), status: prior.status, source: prior.source, approvedBy: prior.approvedBy, approvedAt: prior.approvedAt, updatedAt: prior.updatedAt }].slice(-MAX_HISTORY)
    : [];
  // A version saved without risks must not inherit the prior version's.
  const { risks: _priorRisks, ...priorRest } = (prior ?? {}) as WhyEntry;
  void _priorRisks;
  return { ...store, entries: { ...(store.entries ?? {}), [k]: { ...priorRest, ...next, history } as WhyEntry }, updatedAt: next.updatedAt };
}
