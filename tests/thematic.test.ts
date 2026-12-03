import { describe, expect, it } from "vitest";
import { parseReportSubject, shapeStocks, isShelfKind, THEMATIC_RETENTION_DAYS } from "@/app/lib/strategist-reports";
import { classifySubject } from "@/app/lib/inbox-dispatch";
import { routeForFile } from "@/app/lib/intake-route";
import { remainingSeconds, thematicFileIsStale, fileIsStale, outlookFileIsStale } from "@/app/lib/strategist-report-prune";
import { thematicMentions } from "@/app/lib/thematic-ideas";
import { buildIdeas } from "@/app/lib/ideas";

describe("thematic outlooks: naming", () => {
  it("the report name after the prefix is the block's title, firm kept in it", () => {
    expect(parseReportSubject("Thematic Outlook - RBC Imagine - Physical AI")).toEqual({ kind: "thematic", firm: "RBC", title: "RBC Imagine - Physical AI" });
    expect(parseReportSubject("Thematic Outlook: RBC TIMT - 7 Key Tech Themes for 2027")).toMatchObject({ kind: "thematic", firm: "RBC", title: "RBC TIMT - 7 Key Tech Themes for 2027" });
    expect(parseReportSubject("Thematic: JPM - Humanoids")).toMatchObject({ kind: "thematic", firm: "JPM", title: "JPM - Humanoids" });
    expect(parseReportSubject("Thematic Outlook - Goldman - Power for AI")).toMatchObject({ kind: "thematic", firm: "Other", title: "Goldman - Power for AI" });
    expect(parseReportSubject("Thematic Outlook -")).toBeNull();
  });
  it("the two sample files go to the thematic shelf, not the year-ahead outlooks", () => {
    for (const f of ["Thematic Outlook - RBC Imagine - Physical AI.pdf", "Thematic Outlook - RBC TIMT - 7 Key Tech Themes for 2027.pdf"]) {
      const r = routeForFile(f)!;
      expect(r.label).toMatch(/^Thematic outlooks/);
      expect(classifySubject(r.subject)).toBe("strategy-report");
      expect(parseReportSubject(r.subject)?.kind).toBe("thematic");
    }
    // A year-ahead outlook and a plain strategy report are unchanged.
    expect(parseReportSubject("Outlook: RBC – 2027 Global Investment Outlook")?.kind).toBe("outlook");
    expect(parseReportSubject("Strategy: RBC – Thematic ideas")?.kind).toBe("strategy");
  });
});

describe("thematic outlooks: kept two years on their own shelf", () => {
  const DAY = 86_400_000, now = Date.parse("2028-06-01T00:00:00Z");
  it("the 90-day and the outlook clean-ups never touch a thematic file; its own window is 730 days", () => {
    const p = "thematic-outlooks/2026-11-15-rbc-thematic-abc.pdf";
    expect(THEMATIC_RETENTION_DAYS).toBe(730);
    expect(fileIsStale(p, now - 500 * DAY, now)).toBe(false);
    expect(outlookFileIsStale(p, now - 500 * DAY, now)).toBe(false);
    expect(thematicFileIsStale(p, now - 500 * DAY, now)).toBe(false);
    expect(thematicFileIsStale(p, now - 731 * DAY, now)).toBe(true);
    expect(thematicFileIsStale("strategist-reports/x.pdf", now - 900 * DAY, now)).toBe(false);
    expect(remainingSeconds({ source: "pdf", kind: "thematic", receivedAt: "2026-11-15T00:00:00Z" }, now)).toBeNull();
    expect(isShelfKind("thematic") && isShelfKind("outlook") && !isShelfKind("strategy")).toBe(true);
  });
});

describe("thematic outlooks: the stocks a report names", () => {
  it("keeps ticker-shaped symbols with a known stance, each once", () => {
    const got = shapeStocks([
      { ticker: "crwd", name: "CrowdStrike", stance: "Positive", theme: "Cybersecurity", why: "A consolidator." },
      { ticker: "CRWD", name: "dup", stance: "neutral", theme: "", why: "" },
      { ticker: "SHOP.TO", name: "Shopify", stance: "neutral", theme: "Commerce", why: "" },
      { ticker: "Figure AI (private)", name: "Figure", stance: "positive", theme: "", why: "" },
      { ticker: "NVDA", name: "Nvidia", stance: "bullish", theme: "", why: "" },
    ]);
    expect(got.map((s) => `${s.ticker}:${s.stance}`)).toEqual(["CRWD:positive", "SHOP.TO:neutral"]);
    expect(shapeStocks("nope")).toEqual([]);
  });
  const reports = [
    { id: "a", date: "2026-12-02", title: "RBC TIMT - 7 Key Tech Themes for 2027", kind: "thematic", summary: { stocks: [
      { ticker: "CRWD", name: "CrowdStrike", stance: "positive", theme: "Cybersecurity", why: "" },
      { ticker: "ORCL", name: "Oracle", stance: "neutral", theme: "AI", why: "" },
      { ticker: "NVDA", name: "Nvidia", stance: "positive", theme: "Semis", why: "" },
    ] } },
    { id: "b", date: "2026-11-15", title: "RBC Imagine - Physical AI", kind: "thematic", summary: { stocks: [
      { ticker: "NVDA", name: "Nvidia", stance: "positive", theme: "Physical AI stack", why: "" },
      { ticker: "TSLA", name: "Tesla", stance: "negative", theme: "", why: "" },
    ] } },
    { id: "old", date: "2025-01-01", title: "Old", kind: "thematic", summary: { stocks: [{ ticker: "IBM", name: "IBM", stance: "positive", theme: "", why: "" }] } },
  ];
  it("only positive mentions count, one per report, inside the window", () => {
    const m = thematicMentions(reports, "2026-12-03", 365);
    expect(m.map((x) => x.ticker).sort()).toEqual(["CRWD", "NVDA"]);
    expect(m.find((x) => x.ticker === "NVDA")!.reports.map((r) => r.id)).toEqual(["a", "b"]);
  });
  it("on Ideas a mention counts like a list, adds a source tag, and skips a name we hold", () => {
    const base = { history: null, pinned: [], today: "2026-12-03", dropAfterDays: 90, ranked: [], suggested: [] };
    const thematic = thematicMentions(reports, "2026-12-03", 365);
    const ideas = buildIdeas({ ...base, watchlist: [{ ticker: "CRWD", name: "CrowdStrike Holdings" }], held: ["NVDA"], thematic });
    expect(ideas.map((i) => i.key)).toEqual(["CRWD"]);
    expect(ideas[0]).toMatchObject({ listCount: 1, sources: ["Watchlist", "Thematic"], stale: false, onWatchlist: true });
    const two = buildIdeas({ ...base, watchlist: [], thematic }).find((i) => i.key === "NVDA")!;
    expect(two.listCount).toBe(2);
    expect(two.thematic?.length).toBe(2);
  });
});
