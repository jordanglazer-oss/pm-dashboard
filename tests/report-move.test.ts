import { describe, it, expect } from "vitest";
import { PLACE_OTHER, authorOf, placeOf, places, planMove, sameTile, shelfTiles, sourceOf, tileName } from "@/app/lib/strategist-sources";
import { cleanTitle, parseReportSubject, type StrategistReport } from "@/app/lib/strategist-reports";
import { routeForFile } from "@/app/lib/intake-route";

const rep = (over: Partial<StrategistReport>): StrategistReport => ({
  id: "2026-12-01-rbc-strategy-abc", date: "2026-12-01", receivedAt: "2026-12-01T15:00:00Z", firm: "RBC", kind: "strategy", title: "The Pulse of the Market", subject: "Strategy: RBC", source: "pdf", chars: 1000,
  ...over,
} as StrategistReport);

describe("moving a filed report to another area", () => {
  it("lists every card, Other reports and the two shelves", () => {
    const ids = places().map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(["calvasina", "sluymer", "newton", "lee", PLACE_OTHER, "outlook", "thematic"]));
  });

  it("knows where a report sits now", () => {
    expect(placeOf(rep({}))).toBe("calvasina");
    expect(placeOf(rep({ kind: "thematic" }))).toBe("thematic");
    expect(placeOf(rep({ firm: "Other", title: "Something else" }))).toBe(PLACE_OTHER);
  });

  it("a card pins the report there and takes the card's type", () => {
    expect(planMove(rep({}), "mahaffy")).toEqual({ kind: "strategy", firm: "RBC", sourceId: "mahaffy" });
    expect(planMove(rep({}), "sluymer")).toEqual({ kind: "technical", firm: "RBC", sourceId: "sluymer" });
    // Off a shelf onto a strategist's card: an ordinary strategy report again.
    expect(planMove(rep({ kind: "thematic", firm: "Other" }), "lakos-bujas")).toEqual({ kind: "strategy", firm: "JPM", sourceId: "lakos-bujas" });
    // A pinned report shows on that card whatever its title says, and "none" keeps it off every card.
    expect(sourceOf(rep({ sourceId: "mahaffy" }))?.id).toBe("mahaffy");
    expect(sourceOf(rep({ sourceId: PLACE_OTHER }))).toBeNull();
  });

  it("a shelf sets the type and drops the pin; Other reports keeps it off every card", () => {
    expect(planMove(rep({ sourceId: "mahaffy" }), "thematic")).toEqual({ kind: "thematic", firm: "RBC" });
    expect(planMove(rep({}), "outlook")).toEqual({ kind: "outlook", firm: "RBC" });
    expect(planMove(rep({ kind: "outlook" }), PLACE_OTHER)).toEqual({ kind: "strategy", firm: "RBC", sourceId: PLACE_OTHER });
  });

  it("refuses the place it is already in, and a place that does not exist", () => {
    expect(planMove(rep({}), "calvasina")).toBeNull();
    expect(planMove(rep({ kind: "thematic" }), "thematic")).toBeNull();
    expect(planMove(rep({}), "nowhere")).toBeNull();
  });

  it("a typed title is tidied, and an empty one is refused", () => {
    expect(cleanTitle("  AI  capex:\n who pays? ")).toBe("AI capex: who pays?");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle(undefined)).toBeNull();
    expect(cleanTitle("x".repeat(300))?.length).toBe(200);
  });

  it("on a shelf a report is a tile of its own, or shares a tile it was put in", () => {
    const a = rep({ id: "a", kind: "outlook", title: "Newton 2027 Technical Outlook", date: "2026-12-01" });
    const b = rep({ id: "b", kind: "outlook", title: "Lee 2027 Outlook", date: "2026-12-02", tile: "Fundstrat 2027" });
    const c = rep({ id: "c", kind: "outlook", title: "Fundstrat crypto outlook", date: "2026-11-20", tile: "fundstrat  2027" });
    // Added to the tile another report's own title names: that report is not touched.
    const d = rep({ id: "d", kind: "outlook", title: "Appendix", date: "2026-11-30", tile: "Newton 2027 Technical Outlook" });
    const tiles = shelfTiles([a, b, c, d]);
    expect(tiles.map((t) => [t.name, t.reports.map((r) => r.id)])).toEqual([
      ["Fundstrat 2027", ["b", "c"]],
      ["Newton 2027 Technical Outlook", ["a", "d"]],
    ]);
    expect(tileName(a)).toBe("Newton 2027 Technical Outlook");
    expect(sameTile("Fundstrat 2027", " fundstrat  2027 ")).toBe(true);
    expect(shelfTiles([a]).map((t) => t.reports.length)).toEqual([1]);
  });

  it("the author shown is the one on the report, else a strategist named in its title, else none", () => {
    expect(authorOf(rep({ author: "Lori Calvasina" }))).toBe("Lori Calvasina");
    expect(authorOf(rep({ firm: "Fundstrat", kind: "outlook", title: "Newton - 2027 Technical Outlook" }))).toBe("Mark Newton");
    expect(authorOf(rep({ firm: "Other", title: "Global outlook 2027" }))).toBeNull();
  });

  it("Bienville Capital has its own card: by file name, by subject, or by the firm read from the report", () => {
    const subject = routeForFile("Bienville Capital - Market Commentary Q4.pdf")?.subject ?? "";
    expect(subject).toBe("Strategy: Other – Bienville Capital – Bienville Capital - Market Commentary Q4");
    const parsed = parseReportSubject(subject)!;
    expect(parsed).toMatchObject({ kind: "strategy", firm: "Other", firmName: "Bienville Capital" });
    expect(sourceOf(rep({ firm: "Other", firmName: "Bienville Capital", title: "Market Commentary", subject }))?.id).toBe("bienville");
    // The firm as the reader wrote it is enough, whatever the subject said.
    expect(sourceOf(rep({ firm: "Other", firmName: "Bienville Capital Management", title: "Quarterly letter", subject: "Strategy: Other" }))?.id).toBe("bienville");
    expect(sourceOf(rep({ firm: "Other", firmName: "BCA Research", title: "Quarterly letter", subject: "Strategy: Other" }))).toBeNull();
    expect(places().find((p) => p.id === "bienville")?.label).toBe("Bienville Capital");
  });
});
