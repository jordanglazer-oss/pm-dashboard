import { describe, expect, it } from "vitest";
import { reminderEmail, reminderLines } from "@/app/lib/fund-report-reminder";
import { chartsWithin } from "@/app/lib/strategist-reports";

describe("Monthly fund report reminder", () => {
  const funds = [{ code: "FID5982", name: "Fidelity Global Innovators" }, { code: "DYN3361", name: "Dynamic fund" }, { code: "EDG180", name: "Edgepoint" }];
  const lines = reminderLines(funds, { "FID5982-T": { filedAt: "2026-11-29T12:00:00Z", holdingsAsOf: "2026-09-30" }, DYN3361: { filedAt: "2026-09-01T12:00:00Z" } }, "2026-12-01");
  it("a fund with no report, or one filed over 30 days ago, is due; due funds come first", () => {
    expect(lines.map((l) => [l.code, l.due])).toEqual([["DYN3361", true], ["EDG180", true], ["FID5982", false]]);
    expect(lines.find((l) => l.code === "EDG180")?.filedOn).toBeNull();
  });
  it("the email counts the due funds and says how to send one; no funds means no email", () => {
    const mail = reminderEmail(lines, "2026-12")!;
    expect(mail.subject).toBe("Fund reports due: 2 of 3 (2026-12)");
    expect(mail.text).toMatch(/no Morningstar report on file/);
    expect(mail.text).toMatch(/Analyst Report: <CODE>/);
    expect(reminderEmail([], "2026-12")).toBeNull();
  });
});

describe("Key charts", () => {
  it("a chart on a page the model was not shown is dropped", () => {
    expect(chartsWithin([{ page: 7, title: "a", takeaway: "" }, { page: 180, title: "b", takeaway: "" }], 120).map((c) => c.page)).toEqual([7]);
    expect(chartsWithin(undefined, 120)).toEqual([]);
  });
});
