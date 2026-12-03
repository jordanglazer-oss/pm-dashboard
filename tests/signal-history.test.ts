import { describe, expect, it } from "vitest";
import {
  HISTORY_BLOCKS,
  HISTORY_RATIOS,
  computeNameHistory,
  currencyBasis,
  deriveFundamentals,
  forwardPeOf,
  fxFactor,
  historyFormulas,
  historyStat,
  isPointInTime,
  monthLabels,
  parseHistoryPayload,
  priceCheck,
  vsOwnHistory,
  type ParsedHistory,
  type Series,
} from "@/app/lib/signal-fundamentals-shared";
import { analystsSignal, technicalsSignal, valuationSignal } from "@/app/lib/signals";
import { dueForHistory, type HistoryStore, type HistoryTarget } from "@/app/lib/signal-history";

const B = HISTORY_BLOCKS;
/** 60 monthly values that move a little each month. */
const walk = (start: number, step: number, n = 60): Series => Array.from({ length: n }, (_, i) => start + step * i);
const flat = (v: number, n = 60): Series => Array.from({ length: n }, () => v);
const parsed = (series: Record<string, Series>): ParsedHistory => ({ dates: null, series: Object.fromEntries(Object.entries(series).map(([k, values]) => [k, { values }])) });

describe("5-year history — the summary", () => {
  const labels = monthLabels("2026-11-30", 60);
  it("labels sixty months ending in the month of the end date", () => {
    expect(labels[0]).toBe("2021-12");
    expect(labels[59]).toBe("2026-11");
    expect(monthLabels("2026-01-15", 3)).toEqual(["2025-11", "2025-12", "2026-01"]);
  });
  it("gives the median and the average of the usable months and says how many were left out", () => {
    const values: Series = [...walk(20, 0.1, 56), -12, 400, null, 25.5];
    const r = historyStat(values, labels, { above: 0, below: 150 });
    // The 400x month counts in the median (58 months) but not in the average; the loss and the blank are left out.
    expect(r.stat).toMatchObject({ months: 58, dropped: 2, high: 1, first: "2021-12", last: "2026-11" });
    expect(r.stat?.median).toBeGreaterThan(22.7);
    expect(r.stat?.median).toBeLessThan(23);
    expect(r.stat?.average).toBeCloseTo(22.8, 1);
  });
  it("many very high months lift the median instead of being dropped (Tesla)", () => {
    const values: Series = [...flat(300, 25), ...walk(60, 0.5, 35)];
    const r = historyStat(values, labels, { above: 0, below: 150 });
    expect(r.stat).toMatchObject({ months: 60, dropped: 0, high: 25 });
    expect(r.stat?.median).toBeGreaterThan(74); // was 68.5 when the 25 high months were left out
    expect(r.stat?.average).toBeLessThan(70);
  });
  it("a spike moves the average, not the median", () => {
    const values: Series = [...flat(20, 30), ...flat(140, 6), ...walk(20, 0.01, 24)];
    const r = historyStat(values, labels, { above: 0, below: 150 });
    expect(r.stat?.median).toBeLessThan(20.5);
    expect(r.stat?.average).toBeGreaterThan(30);
  });
  it("under 12 usable months is not a history; 12 to 23 is shown marked short", () => {
    expect(historyStat(walk(20, 0.1, 11), labels, { above: 0, below: 150 })).toEqual({ pending: "source pending: only 11 usable months of history (12 needed)" });
    // 12 to 23 usable months: shown, marked short.
    const short = historyStat(walk(20, 0.1, 22), labels, { above: 0, below: 150 });
    expect(short.stat?.months).toBe(22);
    expect(short.stat?.short).toBe(true);
    expect(vsOwnHistory(25, short)?.text).toMatch(/22-month median .*short history/);
    expect(historyStat([...flat(-5, 50), ...walk(20, 0.1, 10)], labels, { above: 0, below: 150 }).pending).toMatch(/only 10 usable months/);
    expect(historyStat([], labels, { above: 0, below: 150 }).pending).toMatch(/no monthly history/);
  });
  it("only the last five years count", () => {
    const r = historyStat([...flat(90, 60), ...walk(20, 0.1, 60)], monthLabels("2026-11-30", 120), { above: 0, below: 150 });
    expect(r.stat?.months).toBe(60);
    expect(r.stat?.first).toBe("2021-12");
    expect(r.stat?.median).toBeLessThan(30);
  });
  it("the comparison shown is against the median, with the average and the months beside it", () => {
    expect(vsOwnHistory(30, { stat: { median: 24, average: 26.3, months: 58, dropped: 0, first: "2022-01", last: "2026-11" } })).toEqual({ pct: 25, text: "+25.0% (30.0x vs 5-year median 24.0x, average 26.3x, 58 months)" });
    expect(vsOwnHistory(null, { stat: { median: 24, average: 26, months: 58, dropped: 0, first: "", last: "" } })).toBeNull();
    expect(vsOwnHistory(30, { pending: "x" })).toBeNull();
  });
});

describe("5-year history — reading FactSet's answer", () => {
  it("one data item per formula, in the order asked; the request id and a date item are not formulas", () => {
    const p = parseHistoryPayload(
      {
        data: [
          { dataItemName: "requestId", result: ["AAPL-US"] },
          { dataItemName: "date", result: ["2026-10-31", "2026-11-30"] },
          { dataItemName: "FG_PE", error: 0, result: [28.1, 29.4] },
          { dataItemName: "P_PRICE", error: 0, result: [[210, null]] },
          { dataItemName: "BAD", error: 107, errorMessage: "Unknown expression", result: [] },
        ],
      },
      ["FG_PE", "P_PRICE", "BAD"],
    );
    expect(p.dates).toEqual(["2026-10-31", "2026-11-30"]);
    expect(p.series.FG_PE.values).toEqual([28.1, 29.4]);
    expect(p.series.P_PRICE.values).toEqual([210, null]);
    expect(p.series.BAD).toEqual({ values: [], error: "error 107: Unknown expression" });
  });
  it("an unfinished or empty answer gives nothing, never a throw", () => {
    expect(parseHistoryPayload({ data: { status: "EXECUTING" } }, ["FG_PE"]).series).toEqual({});
    expect(parseHistoryPayload(null, ["FG_PE"]).series).toEqual({});
  });
  it("a formula that returns the same value at every date did not walk back through time", () => {
    expect(isPointInTime(flat(7.5))).toBe(false);
    expect(isPointInTime(walk(7, 0.1))).toBe(true);
    expect(isPointInTime(walk(7, 0.1, 10))).toBe(false);
    // A value that steps once a year (annual debt) still counts.
    expect(isPointInTime([...flat(100, 12), ...flat(120, 12), ...flat(90, 12), ...flat(95, 12), ...flat(130, 12)])).toBe(true);
  });
  it("the smaller requests ask for fewer formulas; trailing P/E is in every one", () => {
    expect(historyFormulas("peOnly")).toEqual(["FG_PE"]);
    expect(historyFormulas("blocks")).not.toContain(HISTORY_RATIOS.pFcf);
    expect(historyFormulas("full")).toContain(HISTORY_RATIOS.evEbitda);
    for (const t of ["full", "blocks", "peOnly"] as const) expect(historyFormulas(t)).toContain("FG_PE");
  });
});

describe("5-year history — the four reads and which formula produced each", () => {
  const blocks = {
    [B.pe]: walk(20, 0.1),
    [B.price]: walk(100, 1),
    [B.epsNtm]: walk(5, 0.02),
    [B.mktVal]: walk(1000, 10),
    [B.ebitda]: walk(80, 0.5),
    [B.debt]: [...flat(300, 12), ...flat(280, 12), ...flat(260, 12), ...flat(240, 12), ...flat(220, 12)],
    [B.cash]: [...flat(100, 12), ...flat(110, 12), ...flat(120, 12), ...flat(130, 12), ...flat(140, 12)],
    [B.fcf]: walk(50, 0.3),
  };
  it("builds each history the way today's figure is built, and records the formula", () => {
    const r = computeNameHistory({ parsed: parsed(blocks), endDay: "2026-11-30", financial: false });
    expect(r.trailingPe).toMatchObject({ source: "FG_PE", stat: { months: 60 } });
    expect(r.forwardPe?.source).toBe(`${B.price} ÷ ${B.epsNtm}`);
    expect(r.forwardPe?.stat?.median).toBeCloseTo(23.2, 0);
    expect(r.evEbitda?.source).toBe(`(${B.mktVal} + ${B.debt} − ${B.cash}) ÷ ${B.ebitda}`);
    expect(r.pFcf?.source).toBe(`${B.mktVal} ÷ ${B.fcf}`);
    expect(r.pFcf?.stat?.months).toBe(60);
  });
  it("an estimate held at today's value is rejected, and the next candidate is tried", () => {
    const r = computeNameHistory({ parsed: parsed({ ...blocks, [B.epsNtm]: flat(6.2), [B.epsNtmNow]: flat(6.2), [HISTORY_RATIOS.forwardPe]: walk(18, 0.05) }), endDay: "2026-11-30", financial: false });
    expect(r.forwardPe?.source).toBe(HISTORY_RATIOS.forwardPe);
    expect(r.forwardPe?.stat?.months).toBe(60);
  });
  it("with no candidate left the row is source pending and names what was tried", () => {
    const r = computeNameHistory({ parsed: parsed({ [B.pe]: walk(20, 0.1), [B.price]: walk(100, 1), [B.epsNtm]: flat(6.2) }), endDay: "2026-11-30", financial: false });
    expect(r.trailingPe?.stat).toBeTruthy();
    expect(r.forwardPe?.stat).toBeUndefined();
    expect(r.forwardPe?.pending).toMatch(/^source pending: no 5-year monthly history from FactSet \(tried: /);
    expect(r.forwardPe?.pending).toContain("came back as the same value at every date");
    expect(r.pFcf?.pending).toMatch(/tried: /);
  });
  it("banks and insurers get no EV/EBITDA or price to free cash flow history", () => {
    const r = computeNameHistory({ parsed: parsed(blocks), endDay: "2026-11-30", financial: true });
    expect(r.evEbitda).toEqual({ pending: "not used for banks and insurers" });
    expect(r.pFcf).toEqual({ pending: "not used for banks and insurers" });
    expect(r.trailingPe?.stat).toBeTruthy();
  });
  it("a US-dollar reporter priced in Canadian dollars: each month's figures are converted before the ratio", () => {
    const usd = computeNameHistory({ parsed: parsed(blocks), endDay: "2026-11-30", financial: false });
    const cad = computeNameHistory({ parsed: parsed(blocks), endDay: "2026-11-30", financial: false, estFactorAt: () => 1.4, fundFactorAt: () => 1.4 });
    expect(cad.forwardPe!.stat!.median).toBeCloseTo(usd.forwardPe!.stat!.median / 1.4, 0);
    expect(cad.pFcf!.stat!.median).toBeCloseTo(usd.pFcf!.stat!.median / 1.4, 0);
    // A month with no rate, or two currencies that cannot be converted, gives no ratio for that month.
    const none = computeNameHistory({ parsed: parsed(blocks), endDay: "2026-11-30", financial: false, estFactorAt: () => null });
    expect(none.forwardPe?.stat).toBeUndefined();
  });
});

describe("Currency — a price is never set against a figure in another currency", () => {
  it("converts only between US and Canadian dollars", () => {
    expect(fxFactor("USD", "CAD", 1.4)).toBe(1.4);
    expect(fxFactor("CAD", "USD", 1.4)).toBeCloseTo(0.714, 3);
    expect(fxFactor("usd", "USD", null)).toBe(1);
    expect(fxFactor("EUR", "CAD", 1.4)).toBeNull();
    expect(fxFactor("USD", "CAD", null)).toBeNull();
    expect(fxFactor(null, "CAD", 1.4)).toBeNull();
  });
  it("says which of four things happened", () => {
    expect(currencyBasis("CAD", "CAD", 1.4)).toMatchObject({ state: "same", factor: 1 });
    expect(currencyBasis("CAD", "USD", 1.4, "estimates")).toMatchObject({ state: "converted", factor: 1.4 });
    expect(currencyBasis("CAD", "USD", 1.4, "estimates").note).toBe("The estimates are in USD; converted to CAD at USD/CAD 1.4000.");
    expect(currencyBasis("CAD", null, 1.4)).toMatchObject({ state: "unconfirmed", factor: 1 });
    const m = currencyBasis("CAD", "EUR", 1.4, "estimates");
    expect(m).toMatchObject({ state: "mismatch", factor: null });
    expect(m.note).toMatch(/^source pending: the price is in CAD and the estimates are in EUR/);
  });
  it("forward P/E: a US-dollar estimate is converted to the Canadian price's currency", () => {
    // Price C$420, EPS US$20: 420 ÷ (20 × 1.4) = 15.0x, not 21.0x.
    expect(forwardPeOf(420, 20, 29, currencyBasis("CAD", "USD", 1.4, "estimates")).value).toBe(15);
    // With the currencies known, a result far from the trailing P/E is kept: fast earnings growth looks like that.
    expect(forwardPeOf(420, 30, 29, currencyBasis("CAD", "USD", 1.4, "estimates")).value).toBe(10);
    // Two currencies that cannot be converted: not compared, and it says so.
    const no = forwardPeOf(420, 20, 29, currencyBasis("CAD", "EUR", 1.4, "estimates"));
    expect(no.value).toBeNull();
    expect(no.note).toMatch(/^source pending/);
  });
  it("EV/EBITDA and price to free cash flow: market value in the price's currency, reported figures converted to it", () => {
    const raw = { pe: 29, mktVal: 1400, debt: 300, cash: 100, ebitdaLtm: 100, fcfLtm: 50, salesLtm: 800, price: 420, epsNtm: 20, sector: "Technology" };
    const same = deriveFundamentals({ ...raw, priceCcy: "USD", estCcy: "USD", fundCcy: "USD" }, 20, 25, 1.4);
    expect(same.evEbitda).toBe(16);
    expect(same.pFcf).toBe(28);
    expect(same.estBasis).toBe("same");
    const cad = deriveFundamentals({ ...raw, priceCcy: "CAD", estCcy: "USD", fundCcy: "USD" }, 20, 25, 1.4);
    // (1400 + 200 × 1.4) ÷ (100 × 1.4) = 12.0x; 1400 ÷ (50 × 1.4) = 20.0x; 420 ÷ (20 × 1.4) = 15.0x.
    expect(cad.evEbitda).toBe(12);
    expect(cad.pFcf).toBe(20);
    expect(cad.forwardPe).toBe(15);
    expect(cad.fundBasis).toBe("converted");
    expect(cad.currencyNote).toMatch(/converted to CAD at USD\/CAD 1\.4000/);
    // Net debt ÷ EBITDA is one currency on both sides: unchanged.
    expect(cad.netDebtEbitda).toBe(same.netDebtEbitda);
    const eur = deriveFundamentals({ ...raw, priceCcy: "CAD", estCcy: "EUR", fundCcy: "EUR" }, 20, 25, 1.4);
    expect(eur.evEbitda).toBeNull();
    expect(eur.pFcf).toBeNull();
    expect(eur.forwardPe).toBeNull();
    expect(eur.forwardPeNote).toMatch(/^source pending/);
    const unknown = deriveFundamentals({ ...raw, priceCcy: "CAD" }, 20, 25, 1.4);
    expect(unknown.estBasis).toBe("unconfirmed");
    expect(unknown.evEbitda).toBe(16);
  });
  it("price to free cash flow is not formed for a bank or on negative free cash flow", () => {
    expect(deriveFundamentals({ mktVal: 1000, fcfLtm: 50, sector: "Financials" }, 20, 13).pFcf).toBeNull();
    expect(deriveFundamentals({ mktVal: 1000, fcfLtm: -50, sector: "Technology" }, 20, 13).pFcf).toBeNull();
    expect(deriveFundamentals({ mktVal: 1000, fcfLtm: 50, sector: "Technology" }, 20, 13).pFcf).toBe(20);
  });
  it("two prices for one listing: agree, the same price in two currencies, or simply different", () => {
    expect(priceCheck(100, 103, 1.4)).toMatchObject({ state: "agree" });
    expect(priceCheck(290, 406, 1.4)).toMatchObject({ state: "currency" });
    expect(priceCheck(406, 290, 1.4)).toMatchObject({ state: "currency" });
    expect(priceCheck(290, 610, 1.4)).toMatchObject({ state: "differ", pct: -52.5 });
    expect(priceCheck(null, 610, 1.4).state).toBe("unknown");
  });
});

describe("Analysts and Technicals — one currency, one source on each side", () => {
  const base = { today: "2026-11-30", avgTarget: 440, analystCount: 12, streetAsOf: "2026-11-30", revUp: 5, revDown: 1 };
  it("a US-dollar target against a Canadian-dollar price is converted first", () => {
    const s = analystsSignal({ ...base, price: 600, factsetPrice: 610, priceCurrency: "CAD", targetCurrency: "USD", usdCad: 1.4 });
    const row = s.rows.find((r) => r.label === "Street target vs price")!;
    // 440 × 1.4 = 616.00 against 610.00: +1.0%, not −27.9%.
    expect(s.target).toBe("616.00");
    expect(row.value).toMatch(/^\+1\.0% to target \(target 616\.00, 440\.00 USD converted at 1\.4000 vs FactSet price 610\.00, 12 analysts\)$/);
    expect(row.source).toBe("FactSet");
  });
  it("two currencies that cannot be converted are not compared", () => {
    const s = analystsSignal({ ...base, price: 600, factsetPrice: 610, priceCurrency: "CAD", targetCurrency: "EUR", usdCad: 1.4 });
    const row = s.rows.find((r) => r.label === "Street target vs price")!;
    expect(row.read).toBe("pending");
    expect(row.value).toMatch(/^source pending: the price is in CAD and the street target are in EUR/);
    expect(s.target).toBeUndefined();
  });
  it("the target is read against FactSet's own price; a price on file that disagrees is shown, not used", () => {
    const s = analystsSignal({ ...base, avgTarget: 627, price: 290, factsetPrice: 610, priceCurrency: "CAD", targetCurrency: "CAD", usdCad: 1.4 });
    expect(s.rows.find((r) => r.label === "Street target vs price")?.value).toMatch(/^\+2\.8% to target/);
    const check = s.rows.find((r) => r.label === "Price on file vs FactSet's price")!;
    expect(check.value).toBe("290.00 vs 610.00 (−52.5%)");
    expect(check.read).toBe("pending");
    expect(check.note).toMatch(/out of date/);
    // Prices that agree: no extra row.
    expect(analystsSignal({ ...base, price: 605, factsetPrice: 610, priceCurrency: "CAD", targetCurrency: "CAD" }).rows.map((r) => r.label)).not.toContain("Price on file vs FactSet's price");
  });
  it("with no FactSet price the price on file is used, as before", () => {
    const s = analystsSignal({ ...base, avgTarget: 110, price: 100 });
    expect(s.rows.find((r) => r.label === "Street target vs price")?.value).toMatch(/^\+10\.0% to target \(target 110\.00 vs price on file 100\.00, 12 analysts\)$/);
  });
  it("the 52-week high is read against the price from the same reading, not a price refreshed at another time", () => {
    const s = technicalsSignal({ price: 290, technicalsPrice: 640, week52High: 660, sma50: 600, sma200: 520, rsi14: 55 });
    const row = s.rows.find((r) => r.label === "Below 52-week high")!;
    expect(row.value).toBe("3.0% (640.00 vs high 660.00)");
    expect(row.read).toBe("positive");
    expect(row.source).toBe("Yahoo price history");
    expect(s.figure).toBe("3% below high");
  });
  it("every figure names where it comes from", () => {
    const v = valuationSignal({ today: "2026-11-30", fundamentalsAsOf: "2026-11-30", trailingPE: 30, peVsMarketPct: 26.1, marketLabel: "TSX 60", marketPe: 23.8, marketNames: 58, peVsSectorPct: -8.5, sector: "Technology", sectorPe: 32.8, sectorNames: 62, peg: 1.2 });
    expect(v.rows.find((r) => r.label === "Trailing P/E vs the market")).toMatchObject({ value: "+26.1% vs TSX 60 median 23.8x (P/E 30.0x; 58 companies)", source: "FactSet" });
    expect(v.rows.find((r) => r.label === "Trailing P/E vs its sector median")).toMatchObject({ value: "−8.5% vs Technology median 32.8x (62 companies)", source: "FactSet" });
    expect(v.rows.find((r) => r.label === "PEG ratio")?.source).toBe("FactSet");
    expect(v.rows.find((r) => r.label.startsWith("EV/EBITDA"))?.source).toBe("FactSet, 5-year monthly history");
    expect(v.sources?.[0].label).toBe("FactSet (pulled by the dashboard)");
  });
});

describe("5-year history — which names are due a pull", () => {
  const t = (ticker: string): HistoryTarget => ({ ticker, id: `${ticker}-US`, financial: false });
  const now = Date.parse("2026-11-30T15:00:00Z");
  const entry = (at: string, ok = true) => ({ at, id: "x", tier: "full" as const, reads: ok ? { trailingPe: { stat: { median: 20, average: 21, months: 60, dropped: 0, first: "", last: "" } } } : { trailingPe: { pending: "x" } } });
  it("a name with none, an old one, or a failed one from yesterday; oldest first", () => {
    const store: HistoryStore = { at: "", names: { FRESH: entry("2026-11-28T15:00:00Z"), OLD: entry("2026-11-20T15:00:00Z"), OLDER: entry("2026-11-10T15:00:00Z"), FAILED: entry("2026-11-28T15:00:00Z", false), JUSTFAILED: entry("2026-11-30T14:00:00Z", false) } };
    const due = dueForHistory([t("FRESH"), t("OLD"), t("NEW"), t("OLDER"), t("FAILED"), t("JUSTFAILED")], store, now);
    expect(due.map((x) => x.ticker)).toEqual(["NEW", "OLDER", "OLD", "FAILED"]);
    expect(dueForHistory([t("A")], null, now).map((x) => x.ticker)).toEqual(["A"]);
  });
});

describe("Estimates whose currency FactSet does not report (Celestica, 2026-11-30)", () => {
  it("are never compared with the price when the listing and the reporting currency differ", async () => {
    const { currencyBasis, ESTIMATE_CCY_UNKNOWN } = await import("@/app/lib/signal-fundamentals-shared");
    const b = currencyBasis("CAD", ESTIMATE_CCY_UNKNOWN, 1.4266, "street target");
    expect(b.state).toBe("mismatch");
    expect(b.factor).toBeNull();
    expect(b.note).toMatch(/^source pending: the shares are priced in CAD/);
  });
});
