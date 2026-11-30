import { describe, expect, it } from "vitest";
import { cleanPoints, cleanRisks, draftFromOnFile, mergeWhy, normalizeEntry, normalizeStore, type WhyStore } from "@/app/lib/why-we-own";
import { buildFacts, factsForPrompt, fromModelDraft, liveSupport, pointsFromLines, risksFromFacts, supportFor, topicsOf, withFacts, type WhyFact } from "@/app/lib/why-facts";

const texts = (ps: { text: string }[]) => ps.map((p) => p.text);

describe("Why we own it — the store", () => {
  it("keeps at most five non-empty points, from plain strings or objects", () => {
    expect(texts(cleanPoints(["a", " ", "b", "c", "d", "e", "f"]))).toEqual(["a", "b", "c", "d", "e"]);
    expect(cleanPoints([{ text: " Cloud is growing ", pillarId: "p1", support: [{ text: "Revenue +22%", source: "FactSet alert", asOf: "2026-10-30T12:00:00Z", factId: "recap-cloud" }, { text: "no source" }] }])).toEqual([
      { text: "Cloud is growing", pillarId: "p1", support: [{ text: "Revenue +22%", source: "FactSet alert", asOf: "2026-10-30", factId: "recap-cloud" }] },
    ]);
  });
  it("keeps at most three risks", () => {
    expect(texts(cleanRisks(["a", "b", "c", "d"]))).toEqual(["a", "b", "c"]);
  });
  it("an entry saved in the earlier shape (points as plain strings) still loads, history included", () => {
    const old = { points: ["Low cost", "Broad market"], status: "approved", source: "written by hand", updatedAt: "2026-11-26T00:00:00Z", history: [{ points: ["Cheap"], status: "draft", source: "written by hand", updatedAt: "2026-11-25T00:00:00Z" }] };
    const e = normalizeEntry(old as unknown as Record<string, unknown>);
    expect(e.points).toEqual([{ text: "Low cost", support: [] }, { text: "Broad market", support: [] }]);
    expect(e.risks).toBeUndefined();
    expect(e.status).toBe("approved");
    expect(e.history?.[0].points).toEqual([{ text: "Cheap", support: [] }]);
    const store = normalizeStore({ entries: { AAA: old } } as unknown as WhyStore);
    expect(store.entries.AAA.points[0].text).toBe("Low cost");
  });
  it("drafts from thesis pillars first (each point linked to its pillar), then the fund one-pager with its risks", () => {
    const d = draftFromOnFile({ pillars: [{ id: "p1", title: "Cloud", claim: "Growing 25% a year." }] }, null);
    expect(d).toEqual({ points: [{ text: "Cloud: Growing 25% a year.", pillarId: "p1", support: [] }], risks: [], source: "from thesis" });
    const f = draftFromOnFile(null, { whyWeOwn: ["Low cost", "Broad market"], risks: ["Tracks the index down as well as up"] });
    expect(texts(f!.points)).toEqual(["Low cost", "Broad market"]);
    expect(texts(f!.risks)).toEqual(["Tracks the index down as well as up"]);
    expect(f!.source).toBe("from one-pager");
    expect(draftFromOnFile(null, null)).toBeNull();
  });
  it("saving keeps the prior version in history, leaves other holdings exactly as stored, and does not carry old risks forward", () => {
    const store = { entries: { AAA: { points: ["old"], risks: [{ text: "old risk" }], status: "draft", source: "written by hand", updatedAt: "2026-11-01T00:00:00Z" }, BBB: { points: ["keep"], status: "approved", source: "written by hand", updatedAt: "2026-11-01T00:00:00Z" } } } as unknown as WhyStore;
    const next = mergeWhy(store, "aaa", { points: [{ text: "new", support: [] }], status: "approved", source: "written by hand", updatedAt: "2026-11-30T00:00:00Z" });
    expect(texts(next.entries.AAA.points)).toEqual(["new"]);
    expect(next.entries.AAA.risks).toBeUndefined();
    expect(next.entries.AAA.history?.[0].points).toEqual(["old"]);
    expect(next.entries.AAA.history?.[0].risks).toEqual([{ text: "old risk" }]);
    expect(next.entries.BBB).toBe(store.entries.BBB);
  });
});

describe("Why we own it — the facts behind a point", () => {
  const facts = buildFacts({
    symbol: "GOOGL",
    price: 188,
    currency: "USD",
    snapshot: { factset: { averageTarget: 212, analystCount: 41, revUp: 12, revDown: 3, asOf: "2026-11-28" }, rbc: { rating: "outperform", target: 230, asOf: "2026-11-12" }, jpm: { rating: "not-covered" } },
    reports: { rbc: { asOf: "2026-11-12", thesis: ["Cloud margins are expanding as capacity fills"], risks: ["Regulatory remedies in search"] } },
    reportHistory: { rbc: [{ target: 210, targetCurrency: "USD", asOf: "2026-08-01" }, { target: 230, targetCurrency: "USD", asOf: "2026-11-12" }] },
    fundamentals: { at: "2026-11-29T10:00:00Z", pe: 24.3, peVsMarketPct: -5, peVsSectorPct: -12, revenueGrowth: 14, roic: 28.4, netDebtEbitda: -0.6, interestCoverage: 180 },
    takeaways: [
      { kind: "metrics", date: "2026-10-30", event: "Q3 Earnings", results: [{ label: "Cloud revenue", actual: "$15.2B", consensus: "$14.7B", yoy: "+22%" }], guidanceLines: [{ period: "FY2026", metric: "Capex", value: "$91B", priorGuidance: "$85B", direction: "raised" }] },
      { kind: "news", date: "2026-11-20", headline: "Announces new AI chip" },
    ],
    thesis: {
      underwrittenAt: "2026-09-01",
      pillars: [{ id: "p1", title: "Cloud", claim: "Cloud grows 20% a year", status: "intact", statusSince: "2026-10-31", statusNote: "Q3 cloud revenue +22%" }],
      killConditions: [{ id: "k1", kind: "custom", theme: "Search", describe: "Search share stays above 85%" }, { id: "k2", kind: "ma200", describe: "Above the 200-day" }],
    },
    trends: { p1: [{ label: "Cloud revenue", points: [{ date: "2026-10-30", event: "Q3 Earnings", display: "$15.2B (+22%)" }, { date: "2026-07-25", event: "Q2 Earnings", display: "$13.6B (+19%)" }] }] },
  });
  const byId = (id: string) => facts.find((f) => f.id === id);

  it("copies each figure with its source and date", () => {
    expect(byId("street-target")).toMatchObject({ text: "Street average target $212 vs price $188 (+13%), 41 analysts", source: "FactSet", asOf: "2026-11-28" });
    expect(byId("street-revisions")?.text).toBe("Earnings estimates in the last 30 days: 12 raised, 3 lowered");
    expect(byId("rbc-rating")).toMatchObject({ text: "RBC: Outperform, target $230", source: "RBC report", asOf: "2026-11-12" });
    expect(byId("jpm-rating")).toBeUndefined();
    expect(byId("rbc-target-change")?.text).toBe("RBC raised its target from $210 to $230");
    expect(byId("fund-pe")?.text).toBe("P/E 24.3 (-5% vs the market, -12% vs its sector)");
    expect(byId("fund-revenue-growth")).toMatchObject({ topic: "growth", source: "FactSet", asOf: "2026-11-29" });
    expect(byId("fund-net-debt")?.text).toBe("Net cash (more cash than debt)");
    expect(byId("recap-cloud-revenue")).toMatchObject({ text: "Q3 Earnings: Cloud revenue $15.2B vs $14.7B expected (+22% year over year)", source: "FactSet alert", asOf: "2026-10-30" });
    expect(byId("pillar-p1-status")).toMatchObject({ text: "Signed status: intact. Q3 cloud revenue +22%", pillarId: "p1", asOf: "2026-10-31" });
  });
  it("only long-term breakers and named risks are risk facts; a short-term condition is not a fact at all", () => {
    expect(byId("breaker-k1")?.risk).toBe(true);
    expect(byId("breaker-k2")).toBeUndefined();
    expect(byId("rbc-risk-0")).toMatchObject({ text: "Regulatory remedies in search", risk: true });
  });
  it("a pillar's point is backed by that pillar's status and measures first, then facts on its subject", () => {
    const s = supportFor("Cloud: Cloud grows 20% a year", "p1", facts);
    expect(s[0].factId).toBe("pillar-p1-status");
    expect(s[1].factId).toBe("pillar-p1-cloud-revenue");
    expect(s.every((x) => x.source && x.text)).toBe(true);
    expect(s.some((x) => x.factId?.includes("risk") || x.factId?.startsWith("breaker"))).toBe(false);
  });
  it("a point about analysts gets the analyst facts; a point about nothing on file gets none", () => {
    expect(supportFor("Analysts are still raising estimates", undefined, facts).map((x) => x.factId)).toContain("street-revisions");
    expect(supportFor("The founder is still in charge", undefined, facts)).toEqual([]);
    expect(topicsOf("The founder is still in charge")).toEqual([]);
  });
  it("a draft from the thesis is filled with sub-points and up to three risks, breakers first; wording is untouched", () => {
    const draft = draftFromOnFile({ pillars: [{ id: "p1", title: "Cloud", claim: "Cloud grows 20% a year" }] }, null)!;
    const filled = withFacts(draft, facts);
    expect(filled.points[0].text).toBe("Cloud: Cloud grows 20% a year");
    expect(filled.points[0].pillarId).toBe("p1");
    expect(filled.points[0].support.length).toBeGreaterThan(0);
    expect(filled.risks[0].text).toBe("If this stops holding: Search share stays above 85%");
    expect(filled.risks[1].text).toBe("Regulatory remedies in search");
    expect(risksFromFacts(facts).length).toBeLessThanOrEqual(3);
  });
  it("a stored sub-point shows the current figure when its fact is still on file, and stays as saved when it is gone", () => {
    const point = { text: "Analysts see upside", support: [{ text: "Street average target $200", source: "FactSet", asOf: "2026-10-01", factId: "street-target" }, { text: "An old note", source: "RBC report", asOf: "2026-05-01", factId: "gone" }] };
    const live = liveSupport(point, facts);
    expect(live[0]).toMatchObject({ text: "Street average target $212 vs price $188 (+13%), 41 analysts", asOf: "2026-11-28" });
    expect(live[1]).toEqual(point.support[1]);
    expect(liveSupport(point, null)).toBe(point.support);
    // An entry saved before sub-points existed is paired with what is on file.
    expect(liveSupport({ text: "Analysts are raising estimates", support: [] }, facts).length).toBeGreaterThan(0);
  });
  it("in the editor a line left alone keeps its data and pillar; a new line is matched to the data on file", () => {
    const prior = [{ text: "Cloud keeps growing", pillarId: "p1", support: [{ text: "x", source: "Thesis" }] }];
    const out = pointsFromLines(["Cloud keeps growing", "  The balance sheet has net cash ", "The founder is still in charge"], prior, facts);
    expect(out[0]).toEqual(prior[0]);
    expect(out[1].support.map((s) => s.factId)).toContain("fund-net-debt");
    expect(out[2]).toEqual({ text: "The founder is still in charge", support: [] });
  });
});

describe("Why we own it — the AI draft", () => {
  const facts: WhyFact[] = [
    { id: "street-revisions", topic: "analysts", text: "Earnings estimates in the last 30 days: 12 raised, 3 lowered", source: "FactSet", asOf: "2026-11-28" },
    { id: "pillar-p1-status", topic: "thesis", pillarId: "p1", text: "Signed status: intact", source: "Thesis", asOf: "2026-10-31" },
    { id: "rbc-risk-0", topic: "analysts", text: "Regulatory remedies in search", source: "RBC report", asOf: "2026-11-12", risk: true },
  ];
  it("the model sees a numbered list and nothing else", () => {
    expect(factsForPrompt(facts).split("\n")).toEqual([
      "[1] Earnings estimates in the last 30 days: 12 raised, 3 lowered | source: FactSet, 2026-11-28",
      "[2] Signed status: intact | source: Thesis, 2026-10-31",
      "[3] (risk) Regulatory remedies in search | source: RBC report, 2026-11-12",
    ]);
  });
  it("sub-points are built from the cited facts; a line citing nothing supplied is dropped", () => {
    const d = fromModelDraft(
      {
        points: [
          { text: "Analysts keep raising their estimates.", facts: [1] },
          { text: "The cloud business is on track.", facts: ["[2]"] },
          { text: "It will double next year.", facts: [] },
          { text: "It has a great brand.", facts: [9] },
          { text: "Regulation is a tailwind.", facts: [3] },
        ],
        risks: [{ text: "Regulators could force changes to search.", facts: [3] }, { text: "Something vague.", facts: [] }],
      },
      facts,
    );
    expect(texts(d.points)).toEqual(["Analysts keep raising their estimates.", "The cloud business is on track."]);
    expect(d.points[0].support).toEqual([{ text: facts[0].text, source: "FactSet", asOf: "2026-11-28", factId: "street-revisions" }]);
    expect(d.points[1].pillarId).toBe("p1");
    expect(texts(d.risks)).toEqual(["Regulators could force changes to search."]);
    expect(d.dropped).toBe(4);
  });
  it("an unreadable or empty answer gives an empty draft", () => {
    expect(fromModelDraft(null, facts)).toEqual({ points: [], risks: [], dropped: 0 });
    expect(fromModelDraft({ points: "nope" }, facts).points).toEqual([]);
  });
});
