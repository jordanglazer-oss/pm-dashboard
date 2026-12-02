import { describe, expect, it } from "vitest";
import { buildFilingsDetail, detailCsv, periodsOf, sameCompany, splitFactorAfter, ttmAt, type Concepts, type Fact, type MonthPrice } from "@/app/lib/filings-history";
import { FILINGS_VERSION, dueForFilings, readsFromDetail } from "@/app/lib/filings-history-load";

const f = (start: string | undefined, end: string, val: number, filed: string, form = "10-Q"): Fact => ({ start, end, val, filed, form, accn: `0000-${filed}` });
const usd = (xs: Fact[]) => ({ units: { USD: xs } });

// A calendar-year company: FY2023, FY2024 and 2025 year to date.
const flows = (y23: number, q1_24: number, h1_24: number, m9_24: number, y24: number, q1_25: number, h1_25: number): Fact[] => [
  f("2023-01-01", "2023-12-31", y23, "2024-02-10", "10-K"),
  f("2024-01-01", "2024-03-31", q1_24, "2024-05-01"),
  f("2024-01-01", "2024-06-30", h1_24, "2024-08-01"),
  f("2024-01-01", "2024-09-30", m9_24, "2024-11-01"),
  f("2024-01-01", "2024-12-31", y24, "2025-02-10", "10-K"),
  f("2025-01-01", "2025-03-31", q1_25, "2025-05-01"),
  f("2025-01-01", "2025-06-30", h1_25, "2025-08-01"),
];

describe("splitFactorAfter", () => {
  it("multiplies only splits after the day", () => {
    const splits = [{ date: "2024-06-10", ratio: 10 }, { date: "2021-07-20", ratio: 4 }];
    expect(splitFactorAfter("2020-01-01", splits)).toBe(40);
    expect(splitFactorAfter("2023-01-01", splits)).toBe(10);
    expect(splitFactorAfter("2024-06-10", splits)).toBe(1);
  });
});

describe("ttmAt", () => {
  const c: Concepts = { X: usd(flows(100, 20, 45, 70, 120, 30, 65)) };
  const p = periodsOf(c, "X", "USD", []);
  it("uses the full year at a year end", () => {
    expect(ttmAt(p, "2024-12-31")?.value).toBe(120);
  });
  it("is last year + year to date − the same period a year earlier", () => {
    const t = ttmAt(p, "2025-06-30");
    expect(t?.value).toBe(120 + 65 - 45);
    expect(t?.parts.map((x) => x.label)).toEqual(["Last full year", "Plus this year to date", "Minus same period a year earlier"]);
    expect(t?.availableAt).toBe("2025-08-01");
  });
  it("is null when a part is missing", () => {
    expect(ttmAt(p, "2024-06-30")).toBeNull(); // no 2023 half-year on file
  });
});

describe("periodsOf", () => {
  it("restates a per-share figure for a split that came after its filing, and takes the latest filing's value", () => {
    const c: Concepts = { EPS: { units: { "USD/shares": [f("2023-01-01", "2023-12-31", 10, "2024-02-10", "10-K"), f("2023-01-01", "2023-12-31", 1, "2025-02-10", "10-K")] } } };
    const splits = [{ date: "2024-06-10", ratio: 10 }];
    const [p] = periodsOf(c, "EPS", "USD/shares", splits, "perShare");
    expect(p.value).toBe(1); // the restated comparative, filed after the split: no further adjustment
    expect(p.availableAt).toBe("2024-02-10");
    const only: Concepts = { EPS: { units: { "USD/shares": [f("2023-01-01", "2023-12-31", 10, "2024-02-10", "10-K")] } } };
    expect(periodsOf(only, "EPS", "USD/shares", splits, "perShare")[0].value).toBe(1);
  });
});

const months = (): MonthPrice[] => {
  const out: MonthPrice[] = [];
  for (let i = 0; i < 20; i++) {
    const y = 2024 + Math.floor((2 + i) / 12), m = ((2 + i) % 12) + 1;
    const month = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ month, day: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10), close: 100 });
  }
  return out;
};

describe("buildFilingsDetail", () => {
  const c: Concepts = {
    EarningsPerShareDiluted: { units: { "USD/shares": flows(4, 1, 2.2, 3.4, 5, 1.5, 3.2) } },
    NetIncomeLoss: usd(flows(400, 100, 220, 340, 500, 150, 320)),
    OperatingIncomeLoss: usd(flows(500, 120, 260, 400, 600, 170, 360)),
    DepreciationDepletionAndAmortization: usd(flows(100, 25, 50, 75, 100, 25, 50)),
    NetCashProvidedByUsedInOperatingActivities: usd(flows(450, 100, 210, 330, 520, 130, 300)),
    PaymentsToAcquirePropertyPlantAndEquipment: usd(flows(50, 10, 20, 30, 40, 10, 20)),
    CashAndCashEquivalentsAtCarryingValue: usd([f(undefined, "2024-12-31", 200, "2025-02-10", "10-K"), f(undefined, "2025-06-30", 300, "2025-08-01")]),
    LongTermDebtNoncurrent: usd([f(undefined, "2024-12-31", 1000, "2025-02-10", "10-K"), f(undefined, "2025-06-30", 900, "2025-08-01")]),
    LongTermDebtCurrent: usd([f(undefined, "2025-06-30", 100, "2025-08-01")]),
  };
  const d = buildFilingsDetail(c, months(), []);
  const at = (m: string) => d.months.find((x) => x.month === m)!;
  it("uses a quarter only from the month it was filed", () => {
    expect(at("2025-01").quarterEnd).toBeNull(); // the 2023 year is over 200 days old; Sept 2024 has no year-earlier period on file
    expect(at("2025-02").quarterEnd).toBe("2024-12-31"); // 10-K filed Feb 10
    expect(at("2025-07").quarterEnd).toBe("2025-03-31"); // June quarter not filed until Aug 1
    expect(at("2025-08").quarterEnd).toBe("2025-06-30");
  });
  it("computes the three multiples from the reported figures", () => {
    const m = at("2025-08");
    const eps = 5 + 3.2 - 2.2; // 6.0
    expect(m.trailingPe).toBeCloseTo(100 / eps, 6);
    const shares = (500 + 320 - 220) / eps; // no share count reported: net income ÷ EPS = 100
    const ebitda = 600 + 360 - 260 + (100 + 50 - 50); // 800
    expect(m.evEbitda).toBeCloseTo((100 * shares + 1000 - 300) / ebitda, 6);
    const fcf = 520 + 300 - 210 - (40 + 20 - 20); // 570
    expect(m.pFcf).toBeCloseTo((100 * shares) / fcf, 6);
  });
  it("leaves a month out when no quarter had been filed, and never fills it in", () => {
    const early = buildFilingsDetail(c, [{ month: "2024-01", day: "2024-01-31", close: 100 }], []);
    expect(early.months[0].trailingPe).toBeNull(); // the 2023 year was not filed until February 10
    expect(at("2024-03").trailingPe).toBe(25);
  });
  it("gives no EV/EBITDA or price to free cash flow for a bank", () => {
    const b = buildFilingsDetail(c, months(), [], { financial: true });
    expect(b.months.every((m) => m.evEbitda == null && m.pFcf == null)).toBe(true);
    const r = readsFromDetail(b, true);
    expect(r.evEbitda?.pending).toMatch(/banks/);
  });
  it("needs 24 usable months before it calls it a history, and never computes forward P/E", () => {
    const r = readsFromDetail(d, false);
    expect(r.trailingPe?.stat).toBeUndefined();
    expect(r.trailingPe?.pending).toMatch(/only \d+ usable months/);
    expect(r.forwardPe?.pending).toMatch(/FactSet/);
  });
  it("writes the working as CSV", () => {
    expect(detailCsv("TEST", d)).toContain("2025-08,100.00,2025-06-30");
  });
});

describe("a company that changes label between filings", () => {
  it("reads two labels for the same figure as one series", () => {
    const a = flows(50, 10, 20, 30, 40, 10, 20);
    const c: Concepts = {
      EarningsPerShareDiluted: { units: { "USD/shares": flows(4, 1, 2.2, 3.4, 5, 1.5, 3.2) } },
      NetCashProvidedByUsedInOperatingActivities: usd(flows(450, 100, 210, 330, 520, 130, 300)),
      // Years under one label, the part-year figures under another.
      PaymentsToAcquirePropertyPlantAndEquipment: usd(a.filter((x) => x.form === "10-K")),
      PaymentsToAcquireProductiveAssets: usd(a.filter((x) => x.form !== "10-K")),
    };
    const d = buildFilingsDetail(c, [{ month: "2025-08", day: "2025-08-31", close: 100 }], []);
    expect(d.quarters[0].fcf).toBe(520 + 300 - 210 - (40 + 20 - 20));
    expect(d.notes.join(" ")).toMatch(/Newest period in the SEC data: ends 2025-06-30, filed 2025-08-01/);
  });
});

describe("sameCompany", () => {
  it("refuses an unrelated US company that shares a Canadian ticker's letters", () => {
    expect(sameCompany("Loblaw Companies Limited", "LOEWS CORP")).toBe(false);
    expect(sameCompany("Enerflex Ltd.", "EQUIFAX INC")).toBe(false);
    expect(sameCompany("Pembina Pipeline Corporation", "PPL Corp")).toBe(false);
    expect(sameCompany("Canadian National Railway Company", "Core Natural Resources, Inc.")).toBe(false);
    expect(sameCompany("Canadian National Railway", "CANADIAN NATURAL RESOURCES LTD")).toBe(false);
    expect(sameCompany(null, "LOEWS CORP")).toBe(false);
  });
  it("accepts the same company under a slightly different legal name", () => {
    expect(sameCompany("Shopify Inc.", "SHOPIFY INC.")).toBe(true);
    expect(sameCompany("Celestica Inc", "CELESTICA INC")).toBe(true);
    expect(sameCompany("Restaurant Brands International", "Restaurant Brands International Inc.")).toBe(true);
    expect(sameCompany("Canadian Pacific Kansas City", "Canadian Pacific Kansas City Ltd/CN")).toBe(true);
    expect(sameCompany("Enbridge", "ENBRIDGE INC")).toBe(true);
    expect(sameCompany("TC Energy Corp", "TC ENERGY CORP")).toBe(true);
  });
});

describe("a company that reports in Canadian dollars", () => {
  it("reads the CAD figures when asked, and nothing when asked for US dollars", () => {
    const c: Concepts = { EarningsPerShareDiluted: { units: { "CAD/shares": flows(4, 1, 2.2, 3.4, 5, 1.5, 3.2) } }, NetCashProvidedByUsedInOperatingActivities: { units: { CAD: flows(450, 100, 210, 330, 520, 130, 300) } } };
    const px = [{ month: "2025-08", day: "2025-08-31", close: 120 }];
    expect(buildFilingsDetail(c, px, [], { currency: "CAD" }).months[0].trailingPe).toBeCloseTo(120 / 6, 6);
    expect(buildFilingsDetail(c, px, []).months[0].trailingPe).toBeNull();
  });
});

describe("year-end share count", () => {
  it("uses the last quarter's shares, not the full-year average (Apple, fiscal 2020)", () => {
    const sh = (start: string, end: string, val: number, filed: string, form = "10-Q"): Fact => f(start, end, val, filed, form);
    const c: Concepts = {
      EarningsPerShareDiluted: { units: { "USD/shares": [sh("2019-09-29", "2020-09-26", 3.28, "2020-10-30", "10-K")] } },
      WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [
        sh("2019-09-29", "2019-12-28", 17818417, "2020-10-30"), sh("2019-12-29", "2020-03-28", 17618765, "2020-10-30"),
        sh("2020-03-29", "2020-06-27", 17419154, "2020-10-30"), sh("2019-09-29", "2020-06-27", 17618779, "2020-10-30"),
        sh("2019-09-29", "2020-09-26", 17528214, "2020-10-30", "10-K"),
      ] } },
    };
    const d = buildFilingsDetail(c, [{ month: "2020-11", day: "2020-11-30", close: 100 }], []);
    expect(d.quarters[0].shares?.value).toBe(4 * 17528214 - 17818417 - 17618765 - 17419154); // 17,256,520 (reported: 17,256,521)
    // With a quarter missing, the full-year average stands.
    c.WeightedAverageNumberOfDilutedSharesOutstanding!.units.shares.shift();
    expect(buildFilingsDetail(c, [{ month: "2020-11", day: "2020-11-30", close: 100 }], []).quarters[0].shares?.value).toBe(17528214);
  });
});

describe("dueForFilings", () => {
  const t = (ticker: string) => ({ ticker, id: ticker, financial: false });
  const stat = { median: 1, average: 1, months: 30, dropped: 0, first: "a", last: "b" };
  const now = Date.parse("2026-12-01T00:00:00Z");
  it("never replaces a FactSet history; rebuilds a filings one after a week", () => {
    const store = { at: "", names: {
      FS: { at: "2026-01-01T00:00:00Z", id: "FS", tier: "full" as const, reads: { trailingPe: { stat } } },
      FSFAIL: { at: "2026-11-30T20:00:00Z", id: "x", tier: "peOnly" as const, reads: {} },
      NEW: { at: "2026-11-29T00:00:00Z", id: "x", tier: "filings" as const, v: FILINGS_VERSION, reads: { trailingPe: { stat } } },
      OLD: { at: "2026-11-20T00:00:00Z", id: "x", tier: "filings" as const, v: FILINGS_VERSION, reads: { trailingPe: { stat } } },
      OLDMETHOD: { at: "2026-11-30T23:00:00Z", id: "x", tier: "filings" as const, reads: { trailingPe: { stat } } },
    } };
    expect(dueForFilings(["FS", "FSFAIL", "NEW", "OLD", "OLDMETHOD", "NONE"].map(t), store, now).map((x) => x.ticker)).toEqual(["FSFAIL", "OLD", "OLDMETHOD", "NONE"]);
  });
});
