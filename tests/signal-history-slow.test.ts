import { describe, expect, it } from "vitest";
import { classifyStatus, lastMonthEnd } from "@/app/lib/signal-history";

describe("Slow overnight history pull", () => {
  it("every request in a month uses the same end date, so a queued job is collected at the next run", () => {
    expect(lastMonthEnd(new Date("2026-12-01T07:00:00Z")).toISOString().slice(0, 10)).toBe("2026-11-30");
    expect(lastMonthEnd(new Date("2026-12-19T07:00:00Z")).toISOString().slice(0, 10)).toBe("2026-11-30");
    expect(lastMonthEnd(new Date("2027-01-02T07:00:00Z")).toISOString().slice(0, 10)).toBe("2026-12-31");
  });
  it("reads FactSet's answers: done, rate-limited, still queued, failed", () => {
    expect(classifyStatus("SUCCESS")).toBe("ok");
    expect(classifyStatus('FactSet relay returned 429: {"message":"API rate limit exceeded"}')).toBe("rate-limit");
    expect(classifyStatus("QUEUED (timed out after 75s)")).toBe("queued");
    expect(classifyStatus("no-batch-id")).toBe("failed");
  });
});

import { describeUnusable } from "@/app/lib/signal-history";

describe("describeUnusable", () => {
  it("reports per-formula errors when the answer was parsed", () => {
    const s = describeUnusable("SUCCESS", { data: [] }, { dates: null, series: { "FG_PE": { values: [], error: "error 107: Unknown expression" } } });
    expect(s).toContain("SUCCESS");
    expect(s).toContain("error 107");
  });
  it("shows the shape of an answer that could not be parsed", () => {
    const s = describeUnusable("no-batch-id", { message: "Bad Request" }, { dates: null, series: {} });
    expect(s).toContain("Bad Request");
  });
});
