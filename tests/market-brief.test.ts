import { describe, expect, it } from "vitest";
import {
  KEY_EARNINGS_NAMES,
  MARKET_LINE,
  broadGroup,
  fundstratInstrument,
  levelNumber,
  collectLevels,
  earningsRows,
  fmtLineChange,
  fmtLineValue,
  lineAsOf,
  lineItem,
  splitLevels,
} from "@/app/lib/market-brief";
import { normalizeLevels, type ActiveLevel } from "@/app/lib/fundstrat-levels";
import type { StrategistReport } from "@/app/lib/strategist-reports";

const spec = (key: string) => MARKET_LINE.find((s) => s.key === key)!;

describe("Market Brief — the market line", () => {
  it("lists the eight figures in reading order", () => {
    expect(MARKET_LINE.map((s) => s.key)).toEqual(["spx", "tsx", "nasdaq", "usdcad", "us10y", "ca10y", "europe", "japan"]);
  });
  it("an index moves in per cent, a yield in points", () => {
    const spx = lineItem(spec("spx"), { price: 6900, prev: 6831.68, at: "2026-11-27T21:00:00.000Z" });
    expect(spx.change).toBe(1);
    expect(fmtLineValue(spx)).toBe("6,900");
    expect(fmtLineChange(spx)).toBe("+1.00%");
    const y = lineItem(spec("us10y"), { price: 4.21, prev: 4.25, at: "2026-11-27T20:00:00.000Z" });
    expect(y.change).toBe(-0.04);
    expect(fmtLineValue(y)).toBe("4.21%");
    expect(fmtLineChange(y)).toBe("−0.04 pt");
    expect(fmtLineValue(lineItem(spec("usdcad"), { price: 1.40123, prev: 1.4, at: null }))).toBe("1.4012");
  });
  it("a figure with no source reads source pending; a failed quote reads n/a, never a guess", () => {
    const ca = lineItem(spec("ca10y"), null);
    expect(ca.pending).toBeTruthy();
    expect(fmtLineValue(ca)).toBe("source pending");
    const failed = lineItem(spec("tsx"), null);
    expect(failed.pending).toBeUndefined();
    expect(fmtLineValue(failed)).toBe("n/a");
    expect(fmtLineChange(failed)).toBe("");
  });
  it("no prior close means no change is shown; the line's time is its newest quote", () => {
    expect(lineItem(spec("spx"), { price: 6900, prev: null, at: null }).change).toBeNull();
    const items = [lineItem(spec("japan"), { price: 1, prev: 1, at: "2026-11-27T06:00:00.000Z" }), lineItem(spec("spx"), { price: 1, prev: 1, at: "2026-11-27T21:00:00.000Z" }), lineItem(spec("ca10y"), null)];
    expect(lineAsOf(items)).toBe("2026-11-27T21:00:00.000Z");
    expect(lineAsOf([lineItem(spec("ca10y"), null)])).toBeNull();
  });
});

const fsLevel = (o: Partial<ActiveLevel>): ActiveLevel => ({ subject: "SPX", kind: "support", value: "6,800", author: "newton", noteDate: "2026-11-25", ageDays: 2, fading: false, ...o });
const report = (o: Partial<StrategistReport>): StrategistReport => ({
  id: "r1", date: "2026-11-24", receivedAt: "2026-11-24T15:00:00Z", firm: "JPM", kind: "strategy", author: "Dubravko Lakos-Bujas", title: "2027 US Equity Outlook", subject: "Strategy: JPM", source: "pdf", chars: 1000,
  summary: { stance: "Constructive", bullets: [], full: [], levels: [{ instrument: "S&P 500", kind: "target", value: "8,200", note: "year-end 2027" }], fx: [], topics: [], model: "m", at: "2026-11-24T15:00:00Z" },
  ...o,
});

describe("Market Brief — levels", () => {
  it("only the three broad indexes are broad; the funds that track them are not", () => {
    expect(broadGroup("SPX")).toBe("S&P 500");
    expect(broadGroup("S&P 500")).toBe("S&P 500");
    expect(broadGroup("NDX")).toBe("Nasdaq");
    expect(broadGroup("Nasdaq Composite")).toBe("Nasdaq");
    expect(broadGroup("RUT")).toBe("Small caps");
    expect(broadGroup("Russell 2000")).toBe("Small caps");
    for (const etf of ["SPY", "QQQ", "IWM", "XLK", "TNX", "NVDA"]) expect(broadGroup(etf)).toBeNull();
  });
  it("every level carries whose it is and its date", () => {
    const levels = collectLevels([fsLevel({}), fsLevel({ subject: "QQQ", kind: "resistance", value: "640", author: "lee", noteDate: "2026-11-26" })], [report({})]);
    expect(levels.find((l) => l.instrument === "SPX")).toMatchObject({ who: "Mark Newton", date: "2026-11-25" });
    expect(levels.find((l) => l.instrument === "QQQ")).toMatchObject({ who: "Tom Lee", date: "2026-11-26" });
    expect(levels.find((l) => l.value === "8,200")).toMatchObject({ who: "Dubravko Lakos-Bujas", date: "2026-11-24", kind: "target" });
  });
  it("only a source's newest report counts, and a report with no summary is skipped", () => {
    const older = report({ id: "r0", date: "2026-10-01", summary: { ...report({}).summary!, levels: [{ instrument: "S&P 500", kind: "target", value: "7,500" }] } });
    const noSummary = report({ id: "r2", date: "2026-11-28", summary: undefined });
    const values = collectLevels([], [older, report({}), noSummary]).map((l) => l.value);
    expect(values).toEqual(["8,200"]);
  });
  it("the broad market always shows its three groups; everything else is one click deeper", () => {
    const view = splitLevels(collectLevels([fsLevel({}), fsLevel({ kind: "resistance", value: "7,000" }), fsLevel({ subject: "IWM", value: "240" }), fsLevel({ subject: "QQQ", value: "600" })], [report({})]));
    expect(view.broad.map((g) => g.group)).toEqual(["S&P 500", "Nasdaq", "Small caps"]);
    // Resistance first, then targets, then support.
    expect(view.broad[0].levels.map((l) => l.kind)).toEqual(["resistance", "target", "support"]);
    // No Nasdaq or small-cap INDEX level on file: the technician's fund levels come up front, marked with the fund.
    expect(view.broad[1].levels.map((l) => `${l.label} ${l.value}`)).toEqual(["QQQ 600"]);
    expect(view.broad[2].levels.map((l) => `${l.label} ${l.value}`)).toEqual(["IWM 240"]);
    expect(view.other).toEqual([]);
    expect(view.otherCount).toBe(0);
  });
  it("a Russell 2000 level stored under IWM is read as the index by its size, and shown under Small caps", () => {
    expect(fundstratInstrument("IWM", "2,450-2,480")).toEqual({ instrument: "Russell 2000" });
    expect(fundstratInstrument("IWM", "245")).toEqual({ instrument: "IWM", etfFor: "Small caps" });
    expect(fundstratInstrument("QQQ", "25,400")).toEqual({ instrument: "Nasdaq-100" });
    expect(fundstratInstrument("QQQ", "612")).toEqual({ instrument: "QQQ", etfFor: "Nasdaq" });
    expect(fundstratInstrument("SPY", "7,300")).toEqual({ instrument: "S&P 500" });
    expect(fundstratInstrument("NVDA", "2,000")).toEqual({ instrument: "NVDA" });
    expect(levelNumber("no number")).toBeNull();
    const view = splitLevels(collectLevels([fsLevel({ subject: "IWM", value: "2,450", kind: "resistance" }), fsLevel({ subject: "IWM", value: "240" })], []));
    const small = view.broad[2].levels;
    expect(small.map((l) => l.value)).toEqual(["2,450"]);
    expect(small[0]).toMatchObject({ instrument: "Russell 2000", who: "Mark Newton", date: "2026-11-25" });
    expect(small[0].label).toBeUndefined();
    // With an index level on file, the fund level stays one click deeper.
    expect(view.other.map((o) => o.instrument)).toEqual(["IWM"]);
  });
  it("a fund level named in a strategist's report always stays one click deeper", () => {
    const etf = report({ summary: { ...report({}).summary!, levels: [{ instrument: "IWM", kind: "support", value: "238" }] } });
    const view = splitLevels(collectLevels([], [etf]));
    expect(view.broad[2].levels).toEqual([]);
    expect(view.other.map((o) => o.instrument)).toEqual(["IWM"]);
  });
  it("new notes file the Russell 2000 and the Nasdaq Composite as indexes", () => {
    const got = normalizeLevels([{ subject: "Russell 2000", kind: "support", value: "2,400" }, { subject: "Nasdaq", kind: "resistance", value: "24,500" }, { subject: "IWM", kind: "support", value: "240" }]);
    expect(got.map((l) => l.subject)).toEqual(["RUT", "COMPQ", "IWM"]);
    expect(broadGroup("RUT")).toBe("Small caps");
    expect(broadGroup("COMPQ")).toBe("Nasdaq");
  });
  it("nothing on file leaves three empty groups and no deeper list", () => {
    const view = splitLevels([]);
    expect(view.broad.every((g) => g.levels.length === 0)).toBe(true);
    expect(view.otherCount).toBe(0);
  });
});

describe("Market Brief — earnings tab", () => {
  const names = [{ symbol: "NVDA", name: "Nvidia" }, { symbol: "RY.TO", name: "Royal Bank of Canada" }, { symbol: "AAPL", name: "Apple" }];
  it("our names keep their own tag; a bellwether we track appears once", () => {
    const rows = earningsRows(
      [{ ticker: "RY-T", name: "Royal Bank", bucket: "Portfolio", date: "2026-12-03" }, { ticker: "COST", bucket: "Watchlist", date: "2026-12-10" }, { ticker: "ZS", bucket: "Suggested", date: "2026-12-02" }],
      { NVDA: "2026-12-03", "RY.TO": "2026-12-03", AAPL: null },
      "2026-11-30",
      "2026-12-14",
      names,
    );
    expect(rows.map((r) => `${r.date} ${r.ticker} ${r.tag}`)).toEqual(["2026-12-02 ZS Watching", "2026-12-03 RY-T Held", "2026-12-03 NVDA Market", "2026-12-10 COST Watching"]);
  });
  it("a name with no date, or a date outside the window, is left out", () => {
    const rows = earningsRows([{ ticker: "OLD", bucket: "Portfolio", date: "2026-11-20" }], { NVDA: "2027-02-20", AAPL: undefined }, "2026-11-30", "2026-12-14", names);
    expect(rows).toEqual([]);
  });
  it("the bellwether list fits the lookup's 40-a-run limit and has no duplicates", () => {
    expect(KEY_EARNINGS_NAMES.length).toBeLessThanOrEqual(40);
    expect(new Set(KEY_EARNINGS_NAMES.map((n) => n.symbol)).size).toBe(KEY_EARNINGS_NAMES.length);
  });
});
