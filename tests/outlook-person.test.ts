import { describe, it, expect } from "vitest";
import { outlookPerson, priorOutlookFor } from "@/app/lib/strategist-sources";
import { parseReportSubject, type StrategistReport } from "@/app/lib/strategist-reports";
import { routeForFile } from "@/app/lib/intake-route";

const outlook = (id: string, date: string, over: Partial<StrategistReport>): StrategistReport => ({
  id, date, receivedAt: `${date}T15:00:00Z`, firm: "Fundstrat", kind: "outlook", title: "2026 Outlook", subject: "Outlook: Fundstrat", source: "pdf", chars: 1000,
  summary: { stance: "Positive", bullets: [], full: [], levels: [], fx: [], topics: [] },
  ...over,
} as StrategistReport);

describe("two strategists at one firm (Newton and Lee at Fundstrat)", () => {
  const all = [
    outlook("lee-26", "2025-12-10", { author: "Tom Lee", title: "2026 Outlook" }),
    outlook("newton-26", "2025-12-12", { author: "Mark Newton", title: "2026 Technical Outlook" }),
    outlook("house-26", "2025-12-15", { title: "Fundstrat 2026 Year Ahead" }),
  ];

  it("names the person from the title, else from the opening of the text", () => {
    expect(outlookPerson({ firm: "Fundstrat", title: "Newton - 2027 Technical Outlook" })?.id).toBe("newton");
    expect(outlookPerson({ firm: "Fundstrat", title: "Lee - 2027 Outlook" })?.id).toBe("lee");
    expect(outlookPerson({ firm: "Fundstrat", title: "2027 Outlook" }, "By Thomas J. Lee, CFA. Tom Lee is Head of Research")?.id).toBe("lee");
    // Both names in the opening and none in the title: not guessed.
    expect(outlookPerson({ firm: "Fundstrat", title: "2027 Outlook" }, "Tom Lee and Mark Newton")).toBeNull();
    // The title wins over the text.
    expect(outlookPerson({ firm: "Fundstrat", title: "Lee - 2027 Outlook" }, "technical appendix by Mark Newton")?.id).toBe("lee");
  });

  it("compares an outlook with the same person's previous one, never a colleague's", () => {
    expect(priorOutlookFor({ firm: "Fundstrat", title: "Newton - 2027 Technical Outlook" }, "", all)?.id).toBe("newton-26");
    expect(priorOutlookFor({ firm: "Fundstrat", title: "Lee - 2027 Outlook" }, "", all)?.id).toBe("lee-26");
    // No name anywhere: only the firm's unnamed outlook.
    expect(priorOutlookFor({ firm: "Fundstrat", title: "2027 Year Ahead" }, "", all)?.id).toBe("house-26");
    // A named person with no earlier outlook on file: no comparison.
    expect(priorOutlookFor({ firm: "Fundstrat", title: "Newton - 2027" }, "", all.filter((r) => r.id !== "newton-26"))).toBeNull();
  });

  it("the file names route to the outlooks shelf under Fundstrat with the name kept in the title", () => {
    const a = parseReportSubject("Outlook - Fundstrat - Newton - 2027 Technical Outlook");
    expect(a).toMatchObject({ kind: "outlook", firm: "Fundstrat", title: "Newton - 2027 Technical Outlook" });
    expect(routeForFile("Outlook - Fundstrat - Lee - 2027 Outlook.pdf")?.label).toMatch(/^Year-ahead outlooks/);
    expect(routeForFile("Newton 2027 Technical Outlook.pdf")?.subject).toBe("Outlook: Fundstrat – Newton 2027 Technical Outlook");
    expect(routeForFile("Tom Lee 2027 Year Ahead.pdf")?.subject).toMatch(/^Outlook: Fundstrat – /);
  });
});
