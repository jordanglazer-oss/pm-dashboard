import { describe, expect, it } from "vitest";
import { chooseDate, mergeLookup, needsDailyFetch, parseFactsetDate, plausibleFactsetDate, rowFor } from "@/app/lib/earnings-dates-shared";
import { holdingsEarnings } from "@/app/lib/holdings-earnings";

const today = "2026-11-30";

describe("Earnings dates kept live: when to look up", () => {
  it("a ticker is looked up once per Eastern day", () => {
    expect(needsDailyFetch(undefined, today)).toBe(true);
    expect(needsDailyFetch({ date: "2026-12-10", fetchedAt: "2026-11-29T15:00:00Z" }, today)).toBe(true);
    expect(needsDailyFetch({ date: "2026-12-10", fetchedAt: "2026-11-30T14:00:00Z" }, today)).toBe(false);
    // 03:00 UTC on Dec 1 is still Nov 30 in the East.
    expect(needsDailyFetch({ date: null, fetchedAt: "2026-12-01T03:00:00Z" }, today)).toBe(false);
  });
  it("a failed attempt today is not retried until tomorrow", () => {
    expect(needsDailyFetch({ date: "2026-12-10", fetchedAt: "2026-11-20T15:00:00Z", triedAt: "2026-11-30T14:00:00Z", failed: "Yahoo did not answer" }, today)).toBe(false);
  });
});

describe("Earnings dates kept live: which date is shown", () => {
  it("both sources agreeing gives that date; one alone gives that one", () => {
    expect(chooseDate({ yahoo: "2026-12-10", factset: "2026-12-10" }, today)).toEqual({ date: "2026-12-10", source: "Yahoo and FactSet" });
    expect(chooseDate({ yahoo: "2026-12-10" }, today)).toEqual({ date: "2026-12-10", source: "Yahoo" });
    expect(chooseDate({ factset: "2026-12-11" }, today)).toEqual({ date: "2026-12-11", source: "FactSet" });
  });
  it("when they differ the earlier upcoming date is shown and both are reported", () => {
    expect(chooseDate({ yahoo: "2026-12-12", factset: "2026-12-10" }, today)).toEqual({ date: "2026-12-10", source: "FactSet", differ: { yahoo: "2026-12-12", factset: "2026-12-10" } });
  });
  it("a date that has passed is not a next earnings date; the stock record is the last resort; never invented", () => {
    expect(chooseDate({ yahoo: "2026-10-27", onFile: "2026-12-15T21:00:00Z" }, today)).toEqual({ date: "2026-12-15", source: "stock record" });
    expect(chooseDate({ yahoo: "2026-10-27", factset: null, onFile: "2026-10-27" }, today)).toEqual({ date: null, source: null });
    expect(chooseDate({ yahoo: today }, today).date).toBe(today);
  });
  it("a FactSet value is used only when it is a real date from today to 200 days out", () => {
    expect(parseFactsetDate("2026-12-11")).toBe("2026-12-11");
    expect(parseFactsetDate("12/11/2026")).toBe("2026-12-11");
    expect(parseFactsetDate(20261211)).toBe("2026-12-11");
    expect(parseFactsetDate(4.2)).toBeNull();
    expect(parseFactsetDate("n/a")).toBeNull();
    expect(plausibleFactsetDate("2026-12-11", today)).toBe("2026-12-11");
    expect(plausibleFactsetDate("2026-10-27", today)).toBeNull();
    expect(plausibleFactsetDate("2028-01-15", today)).toBeNull();
  });
});

describe("Earnings dates kept live: saving a lookup", () => {
  const now = "2026-11-30T14:00:00Z";
  it("a successful lookup replaces the entry with each source's answer", () => {
    const e = mergeLookup({ date: "2026-10-27", fetchedAt: "2026-11-01T00:00:00Z" }, { yahooOk: true, yahoo: "2027-01-26", factset: "2027-01-26" }, now, today);
    expect(e).toMatchObject({ date: "2027-01-26", fetchedAt: now, source: "Yahoo and FactSet", yahoo: "2027-01-26", factset: "2027-01-26", triedAt: now });
    expect(e.failed).toBeUndefined();
  });
  it("Yahoo answering with no date scheduled is a successful lookup with no date", () => {
    expect(mergeLookup(undefined, { yahooOk: true, yahoo: null }, now, today)).toMatchObject({ date: null, fetchedAt: now });
  });
  it("a failed lookup keeps the last known date and when it was fetched", () => {
    const prev = { date: "2026-12-10", fetchedAt: "2026-11-28T15:00:00Z", source: "Yahoo" as const, yahoo: "2026-12-10" };
    const e = mergeLookup(prev, { yahooOk: false, yahoo: null, error: "Yahoo did not answer" }, now, today);
    expect(e).toMatchObject({ date: "2026-12-10", fetchedAt: "2026-11-28T15:00:00Z", source: "Yahoo", triedAt: now, failed: "Yahoo did not answer" });
  });
  it("FactSet answering while Yahoo fails still counts, and keeps Yahoo's last answer for the comparison", () => {
    const e = mergeLookup({ date: "2026-12-12", fetchedAt: "2026-11-28T15:00:00Z", yahoo: "2026-12-12" }, { yahooOk: false, yahoo: null, factset: "2026-12-10" }, now, today);
    expect(e).toMatchObject({ date: "2026-12-10", source: "FactSet", yahoo: "2026-12-12", factset: "2026-12-10", fetchedAt: now });
  });
});

describe("Earnings dates kept live: the row a page shows", () => {
  const stock = { ticker: "CLS-T", name: "Celestica", bucket: "Portfolio" as const, onFile: "2026-10-27" };
  it("shows the source and when it was fetched", () => {
    const row = rowFor(stock, { date: "2027-01-26", fetchedAt: "2026-11-30T14:00:00Z", source: "Yahoo", yahoo: "2027-01-26", factset: null }, today);
    expect(row).toMatchObject({ date: "2027-01-26", source: "Yahoo", fetchedAt: "2026-11-30T14:00:00Z" });
    expect(row.lastOnFile).toBeUndefined();
  });
  it("an entry in the cache's original shape (date and fetch time only) reads as Yahoo", () => {
    expect(rowFor(stock, { date: "2027-01-26", fetchedAt: "2026-11-30T14:00:00Z" }, today)).toMatchObject({ date: "2027-01-26", source: "Yahoo" });
  });
  it("with nothing upcoming anywhere it says so and keeps the last date on file", () => {
    expect(rowFor(stock, { date: null, fetchedAt: "2026-11-30T14:00:00Z", yahoo: null, factset: null }, today)).toMatchObject({ date: null, source: null, lastOnFile: "2026-10-27" });
    expect(rowFor(stock, undefined, today)).toMatchObject({ date: null, lastOnFile: "2026-10-27" });
  });
  it("differing sources are reported on the row; the stock record's date has no fetch time", () => {
    expect(rowFor(stock, { date: "2026-12-10", fetchedAt: "2026-11-30T14:00:00Z", source: "FactSet", yahoo: "2026-12-12", factset: "2026-12-10" }, today).differ).toEqual({ yahoo: "2026-12-12", factset: "2026-12-10" });
    expect(rowFor({ ...stock, onFile: "2026-12-20" }, undefined, today)).toMatchObject({ date: "2026-12-20", source: "stock record", fetchedAt: null });
  });
});

describe("Snapshot earnings card with live dates", () => {
  const match = (a: string, b: string) => a.replace(/(\.TO|-T)$/i, "").toUpperCase() === b.replace(/(\.TO|-T)$/i, "").toUpperCase();
  const stocks = [{ ticker: "CLS.TO", name: "Celestica", healthData: { earningsDate: "2026-10-27" } }, { ticker: "PWR", name: "Quanta", instrumentType: "stock", healthData: { earningsDate: "2026-12-04" } }];
  it("a live date replaces a stale one on the stock record, with its source", () => {
    const rows = holdingsEarnings([{ symbol: "CLS-T" }, { symbol: "PWR" }], stocks, today, match, [{ ticker: "CLS-T", date: "2027-01-26", source: "Yahoo", fetchedAt: "2026-11-30T14:00:00Z" }]);
    expect(rows.find((r) => r.symbol === "CLS-T")).toMatchObject({ date: "2027-01-26", source: "Yahoo", fetchedAt: "2026-11-30T14:00:00Z" });
    // No live row for PWR yet: the date on its record is used and says so.
    expect(rows.find((r) => r.symbol === "PWR")).toMatchObject({ date: "2026-12-04", source: "stock record" });
  });
  it("a live row with no upcoming date reads no date on file", () => {
    const rows = holdingsEarnings([{ symbol: "CLS-T" }], stocks, today, match, [{ ticker: "CLS-T", date: null, source: null, fetchedAt: null, lastOnFile: "2026-10-27" }]);
    expect(rows[0]).toMatchObject({ date: null, lastOnFile: "2026-10-27" });
  });
});
