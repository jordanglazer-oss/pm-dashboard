import { describe, expect, it } from "vitest";
import { fileStorageLine, reportFilingLine } from "@/app/lib/health-report";

describe("Health check — file storage and report filing", () => {
  it("totals file storage and lists the largest folders first", () => {
    const line = fileStorageLine([
      { pathname: "backups/a.json", size: 14 * 1024 ** 2 },
      { pathname: "backups/b.json", size: 14 * 1024 ** 2 },
      { pathname: "strategist-reports/x.pdf", size: 7 * 1024 ** 2 },
    ]);
    expect(line.status).toBe("green");
    expect(line.summary).toMatch(/^35 MB in 3 files\./);
    expect(line.details?.[0]).toBe("backups: 28 MB in 2 files");
  });
  it("goes amber then red as storage grows", () => {
    expect(fileStorageLine([{ pathname: "a/b", size: 2.5 * 1024 ** 3 }]).status).toBe("amber");
    expect(fileStorageLine([{ pathname: "a/b", size: 5 * 1024 ** 3 }]).status).toBe("red");
  });
  const now = new Date("2026-12-07T12:00:00Z");
  const rep = (o: Record<string, unknown>) => ({ id: "x", date: "2026-12-01", receivedAt: "2026-12-01T15:00:00Z", title: "T", source: "pdf", firm: "RBC", ...o });
  it("a recent report stored without a summary is flagged; daily notes are not counted", () => {
    const line = reportFilingLine([rep({ summary: {} }), rep({ id: "y", summaryError: "Monthly agents budget reached" }), rep({ id: "n", source: "note" })], now);
    expect(line.status).toBe("amber");
    expect(line.summary).toMatch(/2 filed in the last 14 days; 1 stored WITHOUT a summary/);
    expect(line.details?.[0]).toMatch(/Monthly agents budget reached/);
  });
  it("all read is green; nothing recent says so without alarm", () => {
    expect(reportFilingLine([rep({ summary: {} })], now).status).toBe("green");
    const quiet = reportFilingLine([rep({ summary: {}, receivedAt: "2026-10-01T15:00:00Z" })], now);
    expect(quiet.status).toBe("green");
    expect(quiet.summary).toMatch(/None filed in the last 14 days/);
  });
});
