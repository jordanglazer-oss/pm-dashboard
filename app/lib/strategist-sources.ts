/**
 * The Strategists page's source list (Nov 26 2026 team session) — PURE, no I/O.
 *
 * THIS IS THE ONE PLACE A SOURCE IS DEFINED. To add a strategist or a
 * technician, add an entry to STRATEGIST_SOURCES; the page, the stance counts
 * and the Market Brief roll-up all follow from it. No economists.
 *
 * A report on file (pm:strategist-report:<id>, read-only here) belongs to the
 * FIRST source whose `match` it satisfies; a report matching none is still
 * shown on the page under "Other reports on file".
 *
 * The three-way stance (Positive / Neutral / Negative) is READ FROM THE
 * REPORT'S OWN WORDING (`summary.stance`, a few words in the strategist's
 * terms) by keyword — it is their view, never ours — and a person can set it
 * by hand (pm:strategist-stance-overrides). Wording that fits no bucket is
 * "Not stated", never guessed.
 */

import type { ReportFirm, ReportKind, StrategistReport } from "./strategist-reports";

export type SourceGroup = "strategists" | "technicals";
/** Which market a strategist mainly writes about. Only the Strategists group is split by it on the page. */
export type SourceRegion = "us" | "canada";
export type Stance = "Positive" | "Neutral" | "Negative";

export type SourceMatch = { firm?: ReportFirm; author?: string; title?: string; kind?: ReportKind };

export type StrategistSource = {
  id: string;
  name: string;
  /** The firm as shown on the card. */
  firm: string;
  group: SourceGroup;
  region: SourceRegion;
  /** Every field given must match. `author` / `title` are case-insensitive RegExp sources. */
  match: SourceMatch;
  /** Other ways a report belongs here: it is this source's when `match` OR any of these holds. */
  alt?: SourceMatch[];
  /** Fundstrat dailies: the latest read comes from the Fundstrat notes (Newton / Lee), not an emailed report. */
  fundstrat?: "newton" | "lee";
  /** No feed yet: the reason, shown as "source pending" until a report matches. */
  pending?: string;
  /** The email subject that files a report under this source. */
  subject?: string;
};

export const STRATEGIST_SOURCES: StrategistSource[] = [
  // ── Strategists ──
  { id: "lee", name: "Tom Lee", firm: "Fundstrat", group: "strategists", region: "us", match: { firm: "Fundstrat", author: "tom\\s+lee|\\blee\\b" }, fundstrat: "lee", subject: "Lee (forward the daily note)" },
  { id: "cembalest", name: "Michael Cembalest", firm: "J.P. Morgan · Eye on the Market", group: "strategists", region: "us", match: { firm: "JPM", author: "cembalest", title: "cembalest|eye on the market" }, subject: "Strategy: JPM – Eye on the Market" },
  { id: "lakos-bujas", name: "Dubravko Lakos-Bujas", firm: "J.P. Morgan · US Equity Strategy", group: "strategists", region: "us", match: { firm: "JPM", author: "lakos", title: "us equity strategy|equity outlook|lakos" }, subject: "Strategy: JPM – US Equity Strategy" },
  { id: "calvasina", name: "Lori Calvasina", firm: "RBC Capital Markets · The Pulse of the Market", group: "strategists", region: "us", match: { firm: "RBC", author: "calvasina", title: "pulse of the market|calvasina" }, subject: "Strategy: RBC – The Pulse of the Market" },
  { id: "mahaffy", name: "Sara Mahaffy", firm: "RBC Capital Markets · Canadian Compass", group: "strategists", region: "canada", match: { firm: "RBC", author: "mahaffy", title: "canadian compass|mahaffy" }, subject: "Strategy: RBC – Canadian Compass" },
  { id: "timmer", name: "Jurrien Timmer", firm: "Fidelity", group: "strategists", region: "us", match: { author: "timmer", title: "timmer" }, pending: "no feed yet", subject: "Strategy: Other – Fidelity – Timmer" },
  // A firm, not a named person: matched by the firm's name in the subject, the title, the author line or the firm as read from the report.
  { id: "bienville", name: "Bienville Capital", firm: "Bienville Capital", group: "strategists", region: "us", match: { author: "bienville", title: "bienville" }, pending: "no report on file yet", subject: "Strategy: Other – Bienville Capital" },
  { id: "sia-action", name: "SIA equity action call", firm: "SIA Charts", group: "strategists", region: "us", match: { title: "SIA.*equity action|equity action call|asset class rank" }, pending: "no report on file yet", subject: "Strategy: Other – SIA – Equity Action Call" },
  { id: "rbc-fx", name: "RBC FX forecast", firm: "RBC · Currency Outlook", group: "strategists", region: "canada", match: { firm: "RBC", kind: "fx" }, subject: "FX: RBC – …" },
  // ── Technicals ──
  { id: "newton", name: "Mark Newton", firm: "Fundstrat", group: "technicals", region: "us", match: { firm: "Fundstrat", author: "newton" }, fundstrat: "newton", subject: "Newton (forward the daily note)" },
  // Every RBC technical report: Sluymer's own, and everything from RBC Wealth Management's Portfolio Advisory Group
  // ("Trend & Cycle" Roadmap / Technical Market Update, "The Long View") whatever type the subject gave it: the team's
  // call, 2026-12-01 (PAG had its own Strategists card before). The PAG notes print no author and are internal use only.
  { id: "sluymer", name: "Robert Sluymer", firm: "RBC · Technical strategy, incl. PAG Trend & Cycle and The Long View", group: "technicals", region: "us", match: { firm: "RBC", kind: "technical" }, alt: [{ firm: "RBC", title: "trend\\s*(?:&|and)\\s*cycle|technical market update|the long view|portfolio advisory group|\\bPAG\\b" }], subject: "Technical: RBC" },
];

export const GROUP_LABEL: Record<SourceGroup, string> = { strategists: "Strategists", technicals: "Technicals" };
export const REGION_LABEL: Record<SourceRegion, string> = { us: "United States", canada: "Canada" };

const re = (src: string) => new RegExp(src, "i");

/**
 * Does this report belong to this source? `firm` and `kind` must both hold
 * when given. `author` and `title` are alternatives: when either is given, at
 * least one of them must match (a report names its author in one place or the
 * other, rarely both).
 */
export function matchesSource(source: StrategistSource, r: Pick<StrategistReport, "firm" | "firmName" | "kind" | "author" | "title" | "subject">): boolean {
  return matchesOne(source.match, r) || (source.alt ?? []).some((m) => matchesOne(m, r));
}

function matchesOne(m: SourceMatch, r: Pick<StrategistReport, "firm" | "firmName" | "kind" | "author" | "title" | "subject">): boolean {
  if (m.firm && r.firm !== m.firm) return false;
  if (m.kind && r.kind !== m.kind) return false;
  if (m.author || m.title) {
    const byAuthor = m.author ? re(m.author).test(r.author ?? "") : false;
    // The firm as written ("Other" firms only) counts with the title: a source can be a firm, not a person.
    const byTitle = m.title ? re(m.title).test(`${r.title} ${r.subject ?? ""} ${r.firmName ?? ""}`) : false;
    if (!byAuthor && !byTitle) return false;
  }
  return Boolean(m.firm || m.kind || m.author || m.title);
}

/** The source a report belongs to: the most specific match (author / title beats firm + kind alone), else null. */
export function sourceOf(r: StrategistReport, sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistSource | null {
  // A report a person moved by hand stays where it was put ("none" = on no card).
  if (r.sourceId === PLACE_OTHER) return null;
  if (r.sourceId) {
    const set = sources.find((s) => s.id === r.sourceId);
    if (set) return set;
  }
  const hits = sources.filter((s) => matchesSource(s, r));
  return hits.find((s) => s.match.author || s.match.title) ?? hits[0] ?? null;
}

// ── Moving a filed report to another area (by hand) ───────────────

/** "On no card" (the Other reports list). Stored as the report's `sourceId`. */
export const PLACE_OTHER = "none";
export type Place = { id: string; label: string };

/** Every area a filed report can sit in: each card, Other reports, and the two shelves. */
export function places(sources: StrategistSource[] = STRATEGIST_SOURCES): Place[] {
  return [
    ...sources.map((s) => ({ id: s.id, label: s.firm.split(" · ")[0] === s.name ? s.name : `${s.name} (${s.firm.split(" · ")[0]})` })),
    { id: PLACE_OTHER, label: "Other reports (no card)" },
    { id: "outlook", label: "Year-ahead outlooks" },
    { id: "thematic", label: "Thematic outlooks" },
  ];
}

/** Where a report sits now, as one of `places()`. */
export function placeOf(r: StrategistReport, sources: StrategistSource[] = STRATEGIST_SOURCES): string {
  if (r.kind === "outlook" || r.kind === "thematic") return r.kind;
  return sourceOf(r, sources)?.id ?? PLACE_OTHER;
}

export type MovePlan = { kind: ReportKind; firm: ReportFirm; sourceId?: string };

/**
 * What changes on a report when it is moved to `to`. Pure. Null when `to` is
 * not a place or is where the report already sits. A card sets the report's
 * type to the card's own (a technical card → technical) and pins it there;
 * a shelf sets the type and drops the pin.
 */
export function planMove(r: StrategistReport, to: string, sources: StrategistSource[] = STRATEGIST_SOURCES): MovePlan | null {
  if (!places(sources).some((p) => p.id === to) || placeOf(r, sources) === to) return null;
  if (to === "outlook" || to === "thematic") return { kind: to, firm: r.firm };
  const shelf = r.kind === "outlook" || r.kind === "thematic";
  if (to === PLACE_OTHER) return { kind: shelf ? "strategy" : r.kind, firm: r.firm, sourceId: PLACE_OTHER };
  const s = sources.find((x) => x.id === to)!;
  const kind: ReportKind = s.match.kind ?? (s.group === "technicals" ? "technical" : shelf || r.kind === "technical" ? "strategy" : r.kind);
  return { kind, firm: s.match.firm ?? r.firm, sourceId: s.id };
}

// ── Tiles on the two shelves (Year-ahead outlooks, Thematic outlooks) ──

/** The tile a shelf report sits in: the tile it was put in by hand, else a tile of its own named by its title. */
export const tileName = (r: Pick<StrategistReport, "tile" | "title">): string => r.tile?.trim() || r.title;
const tileKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
/** Do two tile names mean the same tile (case and spacing ignored)? */
export const sameTile = (a: string, b: string): boolean => tileKey(a) === tileKey(b);

/**
 * Who wrote a report, for the line under its tile's title: the author read from the report (or typed by hand),
 * else a strategist we know named in its title or subject. Null when neither says: shown as "Author not stated".
 */
export function authorOf(r: StrategistReport, sources: StrategistSource[] = STRATEGIST_SOURCES): string | null {
  return r.author?.trim() || outlookPerson(r, "", sources)?.name || null;
}

export type ShelfTile = { name: string; reports: StrategistReport[] };

/**
 * A shelf's reports as tiles. Reports sharing a tile name sit in one tile,
 * newest first; every other report is a tile of its own. Tiles are ordered by
 * their newest report. Pure.
 */
export function shelfTiles(reports: StrategistReport[]): ShelfTile[] {
  const newestFirst = (a: StrategistReport, b: StrategistReport) => b.date.localeCompare(a.date) || (b.receivedAt || "").localeCompare(a.receivedAt || "");
  const by = new Map<string, ShelfTile & { named: boolean }>();
  for (const r of [...reports].sort(newestFirst)) {
    const name = tileName(r).replace(/\s+/g, " ");
    const k = tileKey(name);
    const given = Boolean(r.tile?.trim());
    const t = by.get(k);
    if (!t) by.set(k, { name, reports: [r], named: given });
    else {
      t.reports.push(r);
      // A name given by hand wins over a report's own title; among hand-given spellings the newest report's stands.
      if (given && !t.named) {
        t.name = name;
        t.named = true;
      }
    }
  }
  return [...by.values()].map(({ name, reports: rs }) => ({ name, reports: rs }));
}

/** A source's reports, newest first. */
export function reportsFor(source: StrategistSource, reports: StrategistReport[], sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistReport[] {
  return reports.filter((r) => sourceOf(r, sources)?.id === source.id).sort((a, b) => b.date.localeCompare(a.date) || b.receivedAt.localeCompare(a.receivedAt));
}

/** Reports that match no configured source (still shown, so nothing disappears). */
export function unmatchedReports(reports: StrategistReport[], sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistReport[] {
  return reports.filter((r) => !sourceOf(r, sources)).sort((a, b) => b.date.localeCompare(a.date));
}

// ── Stance ────────────────────────────────────────────────────────

const POSITIVE = /\b(bullish|constructive|positive|overweight|buy|upbeat|optimistic|risk[- ]on|favou?rable)\b/i;
const NEGATIVE = /\b(cautious|caution|bearish|negative|defensive|underweight|sell|pessimistic|risk[- ]off|wary)\b/i;
const NEUTRAL = /\b(neutral|mixed|balanced|range[- ]?bound|range|sideways|market[- ]weight|hold)\b/i;
const NONE = /no overall stance|no stance|not stated/i;

/**
 * The strategist's own wording → one of three buckets, by keyword. The FIRST
 * keyword in the text decides, so "Cautious near term, constructive into
 * year-end" reads Negative (their lead view). Null = "Not stated".
 */
export function stanceBucket(text: string | null | undefined): Stance | null {
  const t = (text ?? "").trim();
  if (!t || NONE.test(t)) return null;
  const at = (rx: RegExp) => {
    const i = t.search(rx);
    return i < 0 ? Infinity : i;
  };
  const p = at(POSITIVE), n = at(NEGATIVE), u = at(NEUTRAL);
  const first = Math.min(p, n, u);
  if (first === Infinity) return null;
  return first === p ? "Positive" : first === n ? "Negative" : "Neutral";
}

export type StanceOverride = { stance: Stance; by?: string; at: string };
export type StanceOverrides = Record<string, StanceOverride>;

/** The stance shown for a read: a hand-set one wins over the wording. */
export function resolveStance(text: string | null | undefined, key: string | null | undefined, overrides: StanceOverrides = {}): { stance: Stance | null; byHand: boolean } {
  const o = key ? overrides[key] : undefined;
  if (o) return { stance: o.stance, byHand: true };
  return { stance: stanceBucket(text), byHand: false };
}

// ── Latest read per source, and the roll-up ───────────────────────

/**
 * The text a report's stance is read from: the fixed view set when the report
 * was filed (Nov 27 2026 on), else the author's own stance wording.
 */
export function stanceTextOf(r: Pick<StrategistReport, "summary"> | null | undefined): string {
  const v = r?.summary?.view;
  return v ? v : (r?.summary?.stance ?? "");
}

/** The latest thing a source said. `key` is what a hand-set stance is stored under. */
export type SourceRead = { stanceText: string; date: string; key: string };
/** Fundstrat views from /api/fundstrat-view (their stance word, their date). */
export type FundstratReads = { newton?: { stance: string; date: string } | null; lee?: { stance: string; date: string } | null };

/** The override key for a Fundstrat daily read — the archived note's own id. */
export const fundstratKey = (who: "newton" | "lee", date: string) => `${date}-fundstrat-${who}`;

/** The latest read for a source: the Fundstrat view for Newton / Lee, else the newest emailed report with a summary. */
export function latestRead(source: StrategistSource, reports: StrategistReport[], fundstrat: FundstratReads = {}, sources: StrategistSource[] = STRATEGIST_SOURCES): SourceRead | null {
  if (source.fundstrat) {
    const v = fundstrat[source.fundstrat];
    if (v) return { stanceText: v.stance, date: v.date, key: fundstratKey(source.fundstrat, v.date) };
  }
  const r = reportsFor(source, reports, sources).find((x) => x.source !== "note");
  return r ? { stanceText: stanceTextOf(r), date: r.date, key: r.id } : null;
}

export type GroupRollup = {
  group: SourceGroup;
  counts: { Positive: number; Neutral: number; Negative: number; notStated: number };
  /** Sources with a read on file. */
  total: number;
  /** Date of the newest read in the group. */
  newest: string | null;
  /** One line for the Market Brief, e.g. "Mostly positive (5 of 7)" or "Newton neutral, Sluymer positive". */
  line: string;
};

/** A person is named by surname; a desk or product ("RBC strategist", "SIA equity action call") keeps its full name. */
const lastName = (name: string) => (/^(RBC|SIA|J\.P\.|JPM|Fidelity|Fundstrat|Bienville)\b/i.test(name) ? name : (name.split(/\s+/).pop() ?? name));

/** Which source a report being filed belongs to, from its subject and the opening of its text (the author is not known until it is read). Null = none; never guessed. */
export function sourceForFiling(firm: ReportFirm, kind: ReportKind, subjectTitle: string, textHead: string, sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistSource | null {
  const probe = { firm, kind, title: `${subjectTitle} ${textHead}`, subject: "", author: undefined };
  const hits = sources.filter((s) => !s.fundstrat && matchesSource(s, probe));
  return hits.find((s) => s.match.author || s.match.title) ?? hits[0] ?? null;
}

/**
 * The named strategist a text points to (Newton, Lee, Calvasina …), by the name patterns in the source list and
 * the firm. Null when no name is found or more than one is: never guessed.
 */
export function personIn(firm: ReportFirm, text: string, sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistSource | null {
  const hits = sources.filter((s) => s.match.author && (!s.match.firm || s.match.firm === firm) && re(s.match.author).test(text));
  return hits.length === 1 ? hits[0] : null;
}

type OutlookLike = { firm: ReportFirm; firmName?: string; author?: string; title: string; subject?: string };

/** Whose year-ahead outlook this is: the name in its author / title / subject first, else in the opening of its text. */
export function outlookPerson(r: OutlookLike, textHead = "", sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistSource | null {
  return personIn(r.firm, `${r.author ?? ""} ${r.title} ${r.subject ?? ""}`, sources) ?? (textHead ? personIn(r.firm, textHead, sources) : null);
}

/**
 * The outlook a new one is compared with ("what changed"): the SAME PERSON'S previous outlook when the new one
 * names a strategist we know (two people at one firm, Newton and Lee at Fundstrat, are never compared with each
 * other); otherwise the same firm's previous outlook that names nobody either. Null when there is none.
 */
export function priorOutlookFor(next: OutlookLike, textHead: string, all: StrategistReport[], notId?: string, sources: StrategistSource[] = STRATEGIST_SOURCES): StrategistReport | null {
  const who = outlookPerson(next, textHead, sources)?.id ?? null;
  const sameFirm = (r: StrategistReport) => r.firm === next.firm && (next.firm !== "Other" || (Boolean(next.firmName) && r.firmName === next.firmName));
  const pool = all.filter((r) => r.id !== notId && r.kind === "outlook" && r.summary && sameFirm(r) && (outlookPerson(r, "", sources)?.id ?? null) === who);
  return pool.sort((a, b) => b.date.localeCompare(a.date) || b.receivedAt.localeCompare(a.receivedAt))[0] ?? null;
}

/**
 * One line per group for the Market Brief roll-up. Counts only sources with a
 * read on file. Three or fewer reads are named one by one ("Newton neutral,
 * Sluymer positive"); more are counted ("Mostly positive (5 of 7)").
 */
export function strategistRollup(sources: StrategistSource[], reports: StrategistReport[], overrides: StanceOverrides = {}, fundstrat: FundstratReads = {}): GroupRollup[] {
  return (["strategists", "technicals"] as SourceGroup[]).map((group) => {
    const counts = { Positive: 0, Neutral: 0, Negative: 0, notStated: 0 };
    const named: string[] = [];
    let newest: string | null = null;
    let total = 0;
    for (const s of sources.filter((x) => x.group === group)) {
      const read = latestRead(s, reports, fundstrat, sources);
      if (!read) continue;
      total++;
      if (!newest || read.date > newest) newest = read.date;
      const { stance } = resolveStance(read.stanceText, read.key, overrides);
      if (stance) counts[stance]++;
      else counts.notStated++;
      named.push(`${lastName(s.name)} ${stance ? stance.toLowerCase() : "not stated"}`);
    }
    let line: string;
    if (!total) line = "no data yet";
    else if (total <= 3) line = named.join(", ");
    else {
      const stated = total - counts.notStated;
      const order: Stance[] = ["Positive", "Neutral", "Negative"];
      const top = order.reduce((a, b) => (counts[b] > counts[a] ? b : a));
      const tie = order.filter((k) => counts[k] === counts[top]).length > 1;
      if (!stated) line = `Not stated (${total} on file)`;
      else if (tie) line = `Mixed (${counts.Positive} positive, ${counts.Neutral} neutral, ${counts.Negative} negative)`;
      else line = `${counts[top] === stated ? "All" : counts[top] > stated / 2 ? "Mostly" : "Leaning"} ${top.toLowerCase()} (${counts[top]} of ${total})`;
    }
    return { group, counts, total, newest, line };
  });
}
