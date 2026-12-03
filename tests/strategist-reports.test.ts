import { describe, expect, it } from "vitest";
import { parseReportSubject } from "@/app/lib/strategist-reports";
import { classifySubject } from "@/app/lib/inbox-dispatch";

describe("parseReportSubject", () => {
  it("reads kind, firm and title", () => {
    expect(parseReportSubject("Strategy: RBC – Calvasina weekly")).toMatchObject({ kind: "strategy", firm: "RBC", title: "Calvasina weekly" });
    expect(parseReportSubject("Technical: JPM - chart book 2026-11-20")).toMatchObject({ kind: "technical", firm: "JPM", date: "2026-11-20" });
    expect(parseReportSubject("FX: J.P. Morgan – FX markets weekly")).toMatchObject({ kind: "fx", firm: "JPM" });
    expect(parseReportSubject("Currency: RBC Capital Markets: monthly forecasts")).toMatchObject({ kind: "fx", firm: "RBC", title: "monthly forecasts" });
  });
  it("files anything else under Other, with the firm when named", () => {
    expect(parseReportSubject("Strategy: Other – BCA Research – 2027 outlook")).toMatchObject({ firm: "Other", firmName: "BCA Research" });
    expect(parseReportSubject("Strategy: Yardeni morning briefing")).toMatchObject({ firm: "Other", title: "Yardeni morning briefing" });
  });
  it("does not mistake RBC-prefixed words or other subjects", () => {
    expect(parseReportSubject("Strategy: RBCX note")?.firm).toBe("Other");
    expect(parseReportSubject("Strategist deck")).toBeNull();
    expect(parseReportSubject("FYI: thanks")).toBeNull();
    expect(parseReportSubject("Newton 2026-11-24")).toBeNull();
  });
});

describe("classifySubject", () => {
  it("routes the new report subjects, including forwards", () => {
    expect(classifySubject("FW: Strategy: RBC – weekly")).toBe("strategy-report");
    expect(classifySubject("FX: RBC – monthly forecasts")).toBe("strategy-report");
    expect(classifySubject("Technical: Other – chart pack")).toBe("strategy-report");
  });
  it("leaves the existing conventions alone", () => {
    expect(classifySubject("Strategist note from Newton")).toBe("strategist");
    expect(classifySubject("Newton 2026-11-24")).toBe("newton-note");
    expect(classifySubject("Lee - daily")).toBe("lee-note");
    expect(classifySubject("RBC Canadian Focus List")).toEqual({ kind: "research", source: "rbc-focus" });
    expect(classifySubject("News: AVGO raises guidance")).toBe("street-takeaways");
    expect(classifySubject("SIA weekly")).toBe("sia");
  });
});

describe("a report that is a ranked list (SIA's Asset Class Rank)", () => {
  it("keeps every row in order with its move in rank", async () => {
    const { shapeRanks } = await import("@/app/lib/strategist-reports");
    const rows = shapeRanks([
      { rank: 2, name: "U.S. Equity", change: -1 },
      { rank: 1, name: "Cash", change: 1 },
      { rank: 3, name: "Intl Equity", change: -2 },
      { rank: 6, name: "Bond", change: 0 },
      { rank: 7, name: "Commodities" },
    ]);
    expect(rows.map((r) => r.name)).toEqual(["Cash", "U.S. Equity", "Intl Equity", "Bond", "Commodities"]);
    expect(rows[0]).toEqual({ rank: 1, name: "Cash", change: 1 });
    expect(rows[3]).toEqual({ rank: 6, name: "Bond" }); // no change is left out, never shown as a move
  });
  it("is empty for anything that is not a list", async () => {
    const { shapeRanks } = await import("@/app/lib/strategist-reports");
    expect(shapeRanks(undefined)).toEqual([]);
    expect(shapeRanks([{ rank: 1, name: "Only one" }])).toEqual([]);
    expect(shapeRanks([{ rank: 1, name: "A" }, { rank: 1, name: "Dup" }, { rank: "x", name: "B" }])).toEqual([]);
  });
});

describe("year-ahead outlooks", () => {
  it("an Outlook: subject is its own kind, with the firm read the same way", () => {
    expect(parseReportSubject("Outlook: RBC – 2027 Global Investment Outlook")).toMatchObject({ kind: "outlook", firm: "RBC", title: "2027 Global Investment Outlook" });
    expect(parseReportSubject("Outlook - JPM - 2027 Year Ahead")).toMatchObject({ kind: "outlook", firm: "JPM" });
    expect(parseReportSubject("Outlook: Other – BCA Research – 2027")).toMatchObject({ kind: "outlook", firm: "Other", firmName: "BCA Research" });
    // A strategy report that merely mentions an outlook is unchanged.
    expect(parseReportSubject("Strategy: JPM – US Equity Strategy Outlook")).toMatchObject({ kind: "strategy" });
    // "Outlook" with no separator after it is not one of ours.
    expect(parseReportSubject("Outlook calendar invite")).toBeNull();
  });
});
