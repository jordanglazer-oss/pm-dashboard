import { describe, expect, it } from "vitest";
import { cleanName, routeForFile, routeFromText } from "@/app/lib/intake-route";
import { classifySubject } from "@/app/lib/inbox-dispatch";
import { NAMING } from "@/app/lib/intake-destinations";

describe("drop box: where a file belongs, from its name", () => {
  it("places the strategist reports the team sends, by the names the firms give them", () => {
    expect(routeForFile("RBCCM_Canadian_Compass_11.27.26.pdf")?.subject).toBe("Strategy: RBC – Canadian Compass");
    expect(routeForFile("RBCCM_The_Pulse_of_the_Market_11.27.26.pdf")?.subject).toBe("Strategy: RBC – The Pulse of the Market");
    expect(routeForFile("JPM - Eye on the Market (Michael Cembalest).pdf")?.subject).toBe("Strategy: JPM – Eye on the Market");
    // A strategist's YEAR-AHEAD outlook goes to the outlooks shelf (Dec 2026); the same series without a year stays on the card.
    expect(routeForFile("JPM_US_Equity_Strategy_2027_US_Equity_Outlook_11.27.26.pdf")?.subject).toMatch(/^Outlook: JPM – /);
    expect(routeForFile("JPM_US_Equity_Strategy_Outlook.pdf")?.subject).toBe("Strategy: JPM – US Equity Strategy");
    expect(routeForFile("Outlook - RBC - Canadian Compass 2027.pdf")?.label).toMatch(/^Year-ahead outlooks/);
    expect(routeForFile("RBC Year Ahead.pdf")?.subject).toBe("Outlook: RBC – RBC Year Ahead");
    // The explicit prefix always wins.
    expect(routeForFile("Strategy - Other - BCA - 2027 Outlook.pdf")?.subject).toMatch(/^Strategy - Other/);
    expect(routeForFile("Trend & Cycle Roadmap - Nov 25.pdf")?.subject).toMatch(/^Technical: RBC – /);
    expect(routeForFile("The Long View - November 2026.pdf")?.subject).toMatch(/^Technical: RBC – /);
    expect(routeForFile("SIA Asset Class Rank.png")?.subject).toBe("Strategy: Other – SIA – Equity Action Call");
  });
  it("places stock and fund reports, the SIA and MarketEdge exports, and the lists", () => {
    expect(routeForFile("AVGO_RBC.pdf")?.subject).toBe("Analyst Report: AVGO");
    expect(routeForFile("AVGO_JPM.pdf")?.subject).toBe("Analyst Report: AVGO");
    expect(routeForFile("FID5982 - Morningstar.pdf")?.subject).toBe("Analyst Report: FID5982");
    expect(routeForFile("SIAChartsTableExport-15.csv")?.subject).toBe("SIA");
    expect(routeForFile("tableExport-21.csv")?.subject).toBe("SIA");
    expect(routeForFile("ChartScout Likes-7.csv")?.subject).toBe("MarketEdge");
    expect(routeForFile("RBC EQUATE Model Ranks - Canada All Cap - 20261127.xlsx")?.label).toBe("RBC Equate rankings");
    expect(routeForFile("Fundstrat SMID Top.png")?.label).toBe("Research list · Fundstrat SMID Top Ideas");
    expect(routeForFile("RBC Canadian Focus List.png")?.label).toBe("Research list · RBC Canadian Focus List");
    expect(routeForFile("V-List Dec.pdf")?.label).toBe("Research list · Veritas V-List");
    expect(routeForFile("Lee - 2026-09-04.pdf")?.subject).toBe("Lee - 2026-09-04");
  });
  it("does not guess: a name that says nothing has no route", () => {
    expect(routeForFile("FNDe4bea15b-6b0b-44ea-88d6-574709b0b905.pdf.pdf")).toBeNull();
    expect(routeForFile("Screenshot 2026-12-01 at 10.08.25.png")).toBeNull();
    expect(routeForFile("report.pdf")).toBeNull();
    expect(routeForFile("AVGO_RBC.png")).toBeNull(); // a stock report must be the PDF
  });
  it("reads the opening of an unnamed PDF", () => {
    expect(routeFromText("FUNDSTRAT Technical Strategy Mark L. Newton, CMT ...", "FNDx.pdf")?.subject).toBe("Newton");
    expect(routeFromText("FSInsight First Word Thomas J. Lee, CFA ...", "FNDy.pdf")?.subject).toBe("Lee");
    expect(routeFromText("RBC Capital Markets Canadian Compass Sara Mahaffy", "doc.pdf")?.subject).toBe("Strategy: RBC – Canadian Compass");
    expect(routeFromText("Quarterly letter to clients", "doc.pdf")).toBeNull();
  });
  it("cleans a file name", () => {
    expect(cleanName("RBCCM_Canadian_Compass_11.27.26.pdf")).toBe("RBCCM Canadian Compass 11.27.26");
    expect(cleanName("x.pdf.pdf")).toBe("x");
  });
});

describe("the naming table shown on the drop box", () => {
  const expected: Record<string, RegExp> = {
    "Sara Mahaffy · RBC Canadian Compass": /^Strategy: RBC – Canadian Compass$/,
    "Lori Calvasina · RBC The Pulse of the Market": /^Strategy: RBC – The Pulse/,
    "Michael Cembalest · J.P. Morgan": /^Strategy: JPM – Eye on the Market$/,
    "Dubravko Lakos-Bujas · J.P. Morgan": /^Strategy: JPM – US Equity Strategy$/,
    "Robert Sluymer · RBC technical and PAG": /^Technical: RBC/,
    "Bienville Capital": /^Strategy: Other – Bienville Capital – /,
    "SIA equity action call": /SIA – Equity Action Call$/,
    "Tom Lee daily note": /^Lee/,
    "Mark Newton daily note": /^Newton/,
    "RBC currency forecast": /^FX: RBC/,
    "Any other strategy report": /^Strategy - Other/,
    "Thematic outlook": /^Thematic Outlook - RBC Imagine - Physical AI$/,
    "Year-ahead outlook, named by the firm": /^Outlook: RBC – /,
    "Mark Newton's year-ahead outlook (Fundstrat)": /^Outlook - Fundstrat - Newton/,
    "Tom Lee's year-ahead outlook (Fundstrat)": /^Outlook - Fundstrat - Lee/,
    "Any other year-ahead outlook": /^Outlook - Other/,
    "Any other technical report": /^Technical - JPM/,
    "RBC report on a stock": /^Analyst Report: AVGO$/,
    "J.P. Morgan report on a stock": /^Analyst Report: AVGO$/,
    "Morningstar report on a stock or fund": /^Analyst Report: FID5982$/,
    "SIA rankings": /^SIA$/,
    "MarketEdge": /^MarketEdge$/,
  };
  it("every example is placed by the real rules, in the place the table says", () => {
    for (const g of NAMING) {
      for (const r of g.rules) {
        if (!r.example) continue; // an email, not a file
        const route = routeForFile(r.example);
        expect(route, `${r.example} was not placed`).not.toBeNull();
        if (expected[r.goesTo]) expect(route!.subject, r.example).toMatch(expected[r.goesTo]);
        // A list is placed on the list the table names.
        if (g.group === "Research lists") expect(route!.label, r.example).toBe(`Research list · ${r.goesTo}`);
        if (r.goesTo === "RBC Equate rankings") expect(route!.label).toBe("RBC Equate rankings");
      }
    }
  });
});

describe("the email subjects shown in the same guide", () => {
  it("every subject is one the email intake recognises", () => {
    for (const g of NAMING) {
      for (const r of g.rules) {
        if (r.keepSubject) continue; // forwarded as it arrived: recognised by its sender, its footer or its attachments
        expect(classifySubject(r.email), `${r.goesTo}: "${r.email}"`).not.toBe("unknown");
      }
    }
  });
  it("a row that cannot be dropped says so by having no file name", () => {
    const emailOnly = NAMING.flatMap((g) => g.rules).filter((r) => !r.example).map((r) => r.goesTo);
    expect(emailOnly).toEqual(["FactSet alerts", "News about a stock"]);
  });
});
