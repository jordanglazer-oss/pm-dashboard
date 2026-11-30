import { describe, expect, it } from "vitest";
import { fileIsStale, isFundstratNote, remainingSeconds } from "@/app/lib/strategist-report-prune";
import { RETENTION_DAYS } from "@/app/lib/strategist-reports";

const DAY = 86_400_000;
const now = Date.parse("2027-03-01T06:00:00Z");

describe("Strategist reports are kept 90 days", () => {
  it("the window is 90 days", () => expect(RETENTION_DAYS).toBe(90));
  it("a report's text or PDF older than the window goes; a newer one stays", () => {
    expect(fileIsStale("strategist-reports/2026-11-25-rbc-technical-abc.pdf", now - 91 * DAY, now)).toBe(true);
    expect(fileIsStale("strategist-reports/2026-11-25-rbc-technical-abc.txt", now - 91 * DAY, now)).toBe(true);
    expect(fileIsStale("strategist-reports/2027-01-25-rbc-technical-abc.pdf", now - 35 * DAY, now)).toBe(false);
  });
  it("Newton and Lee daily notes, backups and other folders are never touched", () => {
    expect(isFundstratNote("strategist-reports/2026-06-01-fundstrat-newton.txt")).toBe(true);
    expect(fileIsStale("strategist-reports/2026-06-01-fundstrat-newton.txt", now - 300 * DAY, now)).toBe(false);
    expect(fileIsStale("strategist-reports/2026-06-01-fundstrat-lee.txt", now - 300 * DAY, now)).toBe(false);
    expect(fileIsStale("backups/2026-06-01.json", now - 300 * DAY, now)).toBe(false);
    expect(fileIsStale("analyst-reports/AAPL-rbc", now - 300 * DAY, now)).toBe(false);
  });
  it("a record filed under the one-year rule is given the time left to 90 days; a note or an undated record is left alone", () => {
    expect(remainingSeconds({ source: "pdf", receivedAt: new Date(now - 30 * DAY).toISOString() }, now)).toBe(61 * 86_400);
    expect(remainingSeconds({ source: "pdf", receivedAt: new Date(now - 200 * DAY).toISOString() }, now)).toBe(60);
    expect(remainingSeconds({ source: "note", receivedAt: new Date(now - 200 * DAY).toISOString() }, now)).toBeNull();
    expect(remainingSeconds({ source: "pdf" }, now)).toBeNull();
  });
});
