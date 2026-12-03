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

describe("year-ahead outlooks are kept on their own, longer schedule", () => {
  const now = Date.parse("2027-03-01T00:00:00Z");
  const DAY2 = 86_400_000;
  it("the 90-day clean-up never touches an outlook's files or shortens its record", async () => {
    const { outlookFileIsStale } = await import("@/app/lib/strategist-report-prune");
    expect(fileIsStale("strategist-outlooks/2026-12-01-rbc-outlook-abc.pdf", now - 200 * DAY2, now)).toBe(false);
    expect(outlookFileIsStale("strategist-outlooks/2026-12-01-rbc-outlook-abc.pdf", now - 200 * DAY2, now)).toBe(false);
    expect(outlookFileIsStale("strategist-outlooks/2026-12-01-rbc-outlook-abc.pdf", now - 366 * DAY2, now)).toBe(false);
    expect(outlookFileIsStale("strategist-outlooks/2025-12-01-rbc-outlook-abc.pdf", now - 401 * DAY2, now)).toBe(true);
    expect(outlookFileIsStale("strategist-reports/x.pdf", now - 900 * DAY2, now)).toBe(false);
    expect(remainingSeconds({ source: "pdf", kind: "outlook", receivedAt: "2026-12-01T00:00:00Z" }, now)).toBeNull();
    expect(remainingSeconds({ source: "pdf", kind: "strategy", receivedAt: "2027-02-01T00:00:00Z" }, now)).not.toBeNull();
  });
});
