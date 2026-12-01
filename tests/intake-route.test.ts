import { describe, expect, it } from "vitest";
import { cleanName, routeForFile, routeFromText } from "@/app/lib/intake-route";

describe("drop box: where a file belongs, from its name", () => {
  it("places the strategist reports the team sends, by the names the firms give them", () => {
    expect(routeForFile("RBCCM_Canadian_Compass_11.27.26.pdf")?.subject).toBe("Strategy: RBC – Canadian Compass");
    expect(routeForFile("RBCCM_The_Pulse_of_the_Market_11.27.26.pdf")?.subject).toBe("Strategy: RBC – The Pulse of the Market");
    expect(routeForFile("JPM - Eye on the Market (Michael Cembalest).pdf")?.subject).toBe("Strategy: JPM – Eye on the Market");
    expect(routeForFile("JPM_US_Equity_Strategy_2027_US_Equity_Outlook_11.27.26.pdf")?.subject).toBe("Strategy: JPM – US Equity Strategy");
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
