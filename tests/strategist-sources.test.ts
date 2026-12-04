import { describe, expect, it } from "vitest";
import { STRATEGIST_SOURCES, sourceForFiling, stanceTextOf, fundstratKey, latestRead, reportsFor, resolveStance, sourceOf, stanceBucket, strategistRollup, unmatchedReports } from "@/app/lib/strategist-sources";
import type { StrategistReport } from "@/app/lib/strategist-reports";

const rep = (over: Partial<StrategistReport> & { id: string }): StrategistReport => ({
  date: "2026-11-20",
  receivedAt: "2026-11-20T15:00:00Z",
  firm: "Other",
  kind: "strategy",
  title: "Weekly",
  subject: "",
  source: "pdf",
  chars: 1000,
  ...over,
});
const withStance = (stance: string) => ({ stance, bullets: ["a"], full: [], levels: [], fx: [], topics: [], model: "m", at: "2026-11-20T15:00:00Z" });

describe("Strategist stance — read from the report's own wording", () => {
  it("maps the usual words to three buckets", () => {
    expect(stanceBucket("Constructive into year-end")).toBe("Positive");
    expect(stanceBucket("Bullish")).toBe("Positive");
    expect(stanceBucket("Overweight equities")).toBe("Positive");
    expect(stanceBucket("Cautious near term")).toBe("Negative");
    expect(stanceBucket("Defensive positioning")).toBe("Negative");
    expect(stanceBucket("Neutral")).toBe("Neutral");
    expect(stanceBucket("Mixed signals, range-bound")).toBe("Neutral");
  });
  it("the first stance word decides", () => {
    expect(stanceBucket("Cautious near term, constructive into year-end")).toBe("Negative");
    expect(stanceBucket("Constructive, though cautious on small caps")).toBe("Positive");
  });
  it("unclear or missing wording is not guessed", () => {
    expect(stanceBucket("")).toBeNull();
    expect(stanceBucket(undefined)).toBeNull();
    expect(stanceBucket("No overall stance stated")).toBeNull();
    expect(stanceBucket("Watching the Fed")).toBeNull();
    expect(stanceBucket("Buyback season")).toBeNull(); // "buy" only as a whole word
  });
  it("a hand-set stance wins and is marked", () => {
    expect(resolveStance("Cautious", "r1", { r1: { stance: "Positive", at: "x" } })).toEqual({ stance: "Positive", byHand: true });
    expect(resolveStance("Cautious", "r2", { r1: { stance: "Positive", at: "x" } })).toEqual({ stance: "Negative", byHand: false });
  });
});

describe("Strategist sources — which card a report lands on", () => {
  const sluymer = rep({ id: "s1", firm: "RBC", kind: "technical", author: "Robert Sluymer", title: "Chart book" });
  const rbcFx = rep({ id: "f1", firm: "RBC", kind: "fx", title: "Monthly forecast update" });
  const cemb = rep({ id: "c1", firm: "JPM", title: "Eye on the Market" });
  const flows = rep({ id: "j1", firm: "JPM", title: "Flows & Liquidity", author: "Nikolaos Panigirtzoglou" });
  const sia = rep({ id: "a1", firm: "Other", firmName: "SIA", title: "SIA Equity Action Call" });
  const newtonNote = rep({ id: "2026-11-20-fundstrat-newton", firm: "Fundstrat", kind: "technical", author: "Mark Newton", source: "note" });
  const bca = rep({ id: "b1", firm: "Other", firmName: "BCA Research", title: "2027 outlook" });
  const all = [sluymer, rbcFx, cemb, flows, sia, newtonNote, bca];

  it("matches by firm, type, author or title", () => {
    expect(sourceOf(sluymer)?.id).toBe("sluymer");
    expect(sourceOf(rbcFx)?.id).toBe("rbc-fx");
    expect(sourceOf(cemb)?.id).toBe("cembalest");
    expect(sourceOf(sia)?.id).toBe("sia-action");
    expect(sourceOf(newtonNote)?.id).toBe("newton");
  });
  it("a report that fits no source is kept as unmatched, not dropped", () => {
    expect(sourceOf(flows)).toBeNull();
    expect(sourceOf(bca)).toBeNull();
    expect(unmatchedReports(all).map((r) => r.id).sort()).toEqual(["b1", "j1"]);
  });
  it("lists a source's reports newest first", () => {
    const older = rep({ id: "s0", firm: "RBC", kind: "technical", date: "2026-11-01" });
    const src = STRATEGIST_SOURCES.find((s) => s.id === "sluymer")!;
    expect(reportsFor(src, [older, sluymer]).map((r) => r.id)).toEqual(["s1", "s0"]);
  });
  it("there are no economists and every source has a group", () => {
    expect(STRATEGIST_SOURCES.every((s) => s.group === "strategists" || s.group === "technicals")).toBe(true);
    expect(STRATEGIST_SOURCES.map((s) => s.id)).toEqual(["lee", "cembalest", "lakos-bujas", "calvasina", "mahaffy", "timmer", "bienville", "sia-action", "rbc-fx", "newton", "sluymer"]);
  });
  it("Newton and Lee read from the Fundstrat view, under the note's own id", () => {
    const src = STRATEGIST_SOURCES.find((s) => s.id === "newton")!;
    expect(latestRead(src, [], { newton: { stance: "neutral", date: "2026-11-25" } })).toEqual({ stanceText: "neutral", date: "2026-11-25", key: fundstratKey("newton", "2026-11-25") });
    expect(latestRead(src, [newtonNote], {})).toBeNull(); // an archived note alone carries no summary
  });
});

describe("Strategist roll-up — the Market Brief lines", () => {
  const fundstrat = { newton: { stance: "neutral", date: "2026-11-25" }, lee: { stance: "constructive", date: "2026-11-24" } };
  it("names each read when there are three or fewer", () => {
    const sluymer = rep({ id: "s1", firm: "RBC", kind: "technical", date: "2026-11-21", summary: withStance("Positive on the trend") });
    const tech = strategistRollup(STRATEGIST_SOURCES, [sluymer], {}, fundstrat).find((g) => g.group === "technicals")!;
    expect(tech.line).toBe("Newton neutral, Sluymer positive");
    expect(tech.total).toBe(2);
    expect(tech.newest).toBe("2026-11-25");
    expect(tech.counts).toEqual({ Positive: 1, Neutral: 1, Negative: 0, notStated: 0 });
  });
  it("counts when there are more than three", () => {
    const reports = [
      rep({ id: "c1", firm: "JPM", title: "Eye on the Market", summary: withStance("Constructive") }),
      rep({ id: "r1", firm: "RBC", kind: "strategy", author: "Lori Calvasina", title: "The Pulse of the Market", summary: withStance("Bullish") }),
      rep({ id: "f1", firm: "RBC", kind: "fx", summary: withStance("Cautious on the loonie") }),
      rep({ id: "t1", firm: "Other", author: "Jurrien Timmer", summary: withStance("Watching breadth") }),
    ];
    const strat = strategistRollup(STRATEGIST_SOURCES, reports, {}, fundstrat).find((g) => g.group === "strategists")!;
    expect(strat.total).toBe(5);
    expect(strat.counts).toEqual({ Positive: 3, Neutral: 0, Negative: 1, notStated: 1 });
    expect(strat.line).toBe("Mostly positive (3 of 5)");
  });
  it("a hand-set stance changes the count", () => {
    const sluymer = rep({ id: "s1", firm: "RBC", kind: "technical", summary: withStance("Positive") });
    const tech = strategistRollup(STRATEGIST_SOURCES, [sluymer], { s1: { stance: "Negative", at: "x" } }, {}).find((g) => g.group === "technicals")!;
    expect(tech.line).toBe("Sluymer negative");
  });
  it("says so when nothing is on file", () => {
    expect(strategistRollup(STRATEGIST_SOURCES, [], {}, {}).map((g) => g.line)).toEqual(["no data yet", "no data yet"]);
  });
});

describe("Strategist intake — Nov 27 2026 sources and the fixed view", () => {
  it("each sample series lands on its own card", () => {
    const r = (o: Partial<StrategistReport>) => rep({ id: "x", ...o });
    expect(sourceOf(r({ firm: "JPM", kind: "strategy", author: "Dubravko Lakos-Bujas", title: "2027 US Equity Outlook" }))?.id).toBe("lakos-bujas");
    expect(sourceOf(r({ firm: "JPM", kind: "strategy", author: "Michael Cembalest", title: "The Icarus Files" }))?.id).toBe("cembalest");
    expect(sourceOf(r({ firm: "RBC", kind: "strategy", author: "Lori Calvasina", title: "Higher Ground, Harder Climb" }))?.id).toBe("calvasina");
    expect(sourceOf(r({ firm: "RBC", kind: "strategy", author: "Sara Mahaffy, CFA", title: "TSX Valuations Getting Close To Compelling" }))?.id).toBe("mahaffy");
    expect(sourceOf(r({ firm: "RBC", kind: "technical", title: "Trend & Cycle Roadmap - November 25th, 2026" }))?.id).toBe("sluymer");
    expect(sourceOf(r({ firm: "RBC", kind: "technical", title: "The Long View - November 2026" }))?.id).toBe("sluymer");
  });
  it("at filing, the source is read from the subject or the opening text; an unknown RBC strategy report matches none", () => {
    expect(sourceForFiling("RBC", "strategy", "RBC strategy report", "INVESTMENT STRATEGY RESEARCH The Pulse of the Market Lori Calvasina")?.id).toBe("calvasina");
    expect(sourceForFiling("RBC", "strategy", "Canadian Compass", "")?.id).toBe("mahaffy");
    expect(sourceForFiling("JPM", "strategy", "JPM strategy report", "Global Markets Strategy US Equity Strategy 2027 US Equity Outlook")?.id).toBe("lakos-bujas");
    expect(sourceForFiling("RBC", "strategy", "RBC strategy report", "Some other desk note")).toBeNull();
    expect(sourceForFiling("RBC", "technical", "RBC technical report", "CHART CORNER")?.id).toBe("sluymer");
  });
  it("the fixed view set at filing decides the tag; older reports fall back to the wording", () => {
    const withView = rep({ id: "v", summary: { ...withStance("Bleak backdrop, but the supercycle is intact"), view: "positive" } });
    expect(stanceTextOf(withView)).toBe("positive");
    expect(stanceBucket(stanceTextOf(withView))).toBe("Positive");
    expect(stanceBucket(stanceTextOf(rep({ id: "n", summary: { ...withStance("whatever"), view: "not stated" } })))).toBeNull();
    expect(stanceTextOf(rep({ id: "o", summary: withStance("Cautious near term") }))).toBe("Cautious near term");
  });
});

describe("Strategists — RBC PAG and the US / Canada split (Nov 29 2026)", () => {
  it("everything from RBC PAG (Trend & Cycle, The Long View) sits on Sluymer's card whatever type it was sent as", () => {
    const r = (o: Partial<StrategistReport>) => rep({ id: "x", ...o });
    expect(sourceOf(r({ firm: "RBC", kind: "strategy", title: "The Long View - November 2026" }))?.id).toBe("sluymer");
    expect(sourceOf(r({ firm: "RBC", kind: "technical", title: "The Long View - November 2026" }))?.id).toBe("sluymer");
    expect(sourceOf(r({ firm: "RBC", kind: "strategy", title: "Trend & Cycle Roadmap" }))?.id).toBe("sluymer");
    expect(sourceOf(r({ firm: "RBC", kind: "technical", title: "Technical Market Update", subject: "Technical: RBC – PAG" }))?.id).toBe("sluymer");
    expect(sourceForFiling("RBC", "technical", "RBC technical report", "RBC Wealth Management Portfolio Advisory Group Trend & Cycle")?.id).toBe("sluymer");
    expect(sourceForFiling("RBC", "strategy", "RBC strategy report", "Portfolio Advisory Group The Long View")?.id).toBe("sluymer");
    expect(sourceOf(r({ firm: "RBC", kind: "technical", author: "Robert Sluymer", title: "Chart book" }))?.id).toBe("sluymer");
    // A strategist's own report is not taken for a PAG note.
    expect(sourceOf(r({ firm: "RBC", kind: "strategy", author: "Lori Calvasina", title: "The Pulse of the Market" }))?.id).toBe("calvasina");
    expect(sourceOf(r({ firm: "RBC", kind: "strategy", author: "Sara Mahaffy", title: "Canadian Compass" }))?.id).toBe("mahaffy");
    expect(STRATEGIST_SOURCES.some((s) => s.id === "rbc-pag")).toBe(false);
  });
  it("every source has a region; Mahaffy and the RBC FX forecast are Canada", () => {
    expect(STRATEGIST_SOURCES.every((s) => s.region === "us" || s.region === "canada")).toBe(true);
    expect(STRATEGIST_SOURCES.filter((s) => s.region === "canada").map((s) => s.id)).toEqual(["mahaffy", "rbc-fx"]);
  });
});
