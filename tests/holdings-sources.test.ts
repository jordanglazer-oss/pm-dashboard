import { describe, expect, it } from "vitest";
import { htmlToText, outletByName, outletByUrl, pickFilingDocs, reportedByEstablished, shapeHeadlines } from "@/app/lib/agents/holdings-sources";
import { basisLine, needsRecheck } from "@/app/lib/agents/holdings-watch";

describe("established outlets (the rumour guard)", () => {
  it("knows an outlet by the name Yahoo or the model gives it", () => {
    expect(outletByName("Reuters")?.name).toBe("Reuters");
    expect(outletByName("Barrons.com")?.name).toBe("Barron's");
    expect(outletByName("The Wall Street Journal")?.name).toBe("The Wall Street Journal");
    expect(outletByName("Investor's Business Daily")?.name).toBe("Investor's Business Daily");
    expect(outletByName("Stocktwits")).toBeUndefined();
    expect(outletByName("Motley Fool")).toBeUndefined();
    expect(outletByName("24/7 Wall St.")).toBeUndefined();
    expect(outletByName("Reddit")).toBeUndefined();
    expect(outletByName("")).toBeUndefined();
  });

  it("knows an outlet by its address, not by a look-alike", () => {
    expect(outletByUrl("https://www.reuters.com/business/x")?.name).toBe("Reuters");
    expect(outletByUrl("https://finance.bloomberg.com/y")?.name).toBe("Bloomberg");
    expect(outletByUrl("https://reuters.com.fake-news.io/x")).toBeUndefined();
    expect(outletByUrl("https://x.com/someone/status/1")).toBeUndefined();
    expect(outletByUrl("not a url")).toBeUndefined();
  });

  it("a report stands only when a named, listed outlet really appeared", () => {
    // TSLA 2026-12-07: Barron's carried the end of the SpaceX talks in the headlines.
    expect(reportedByEstablished(["Barron's", "Stocktwits"], ["Barrons.com", "Stocktwits", "Motley Fool"], [])).toEqual(["Barron's"]);
    // Named, listed, and in the search results.
    expect(reportedByEstablished(["Reuters"], [], ["https://www.reuters.com/a"])).toEqual(["Reuters"]);
    // Named but never shown: does not count.
    expect(reportedByEstablished(["Reuters"], ["Motley Fool"], ["https://www.fool.com/a"])).toEqual([]);
    // Shown but not a listed outlet: a rumour.
    expect(reportedByEstablished(["Stocktwits", "X"], ["Stocktwits"], ["https://x.com/a"])).toEqual([]);
    // The search's addresses could not be read: a listed name is accepted, an unlisted one still is not.
    expect(reportedByEstablished(["Bloomberg", "a blog"], [], [], false)).toEqual(["Bloomberg"]);
  });

  it("says what a cause rests on", () => {
    expect(basisLine({ explained: true, basis: "reported", reportedBy: ["Reuters", "Bloomberg"] })).toBe("Reported by Reuters, Bloomberg; not confirmed by the company.");
    expect(basisLine({ explained: true, basis: "confirmed", reportedBy: [] })).toBe("");
    expect(basisLine({ explained: false, basis: "none", reportedBy: [], unconfirmedOnly: true })).toMatch(/treated as unconfirmed/);
    expect(basisLine({ explained: false, basis: "none", reportedBy: [] })).toBe("");
  });
});

describe("headlines", () => {
  const raw = [
    { title: "Why Tesla Stock Could Drop Now That a SpaceX Deal Is Dead", publisher: "Barrons.com", link: "https://www.barrons.com/a", providerPublishTime: 2000 },
    { title: "Tesla-SpaceX Merger: an analyst's view", publisher: "Stocktwits", providerPublishTime: 3000 },
    { title: "Old story", publisher: "Reuters", providerPublishTime: 500 },
    { title: "why tesla stock could drop now that a spacex deal is dead", publisher: "Copycat", providerPublishTime: 2500 },
    { title: "", publisher: "Reuters", providerPublishTime: 4000 },
  ];

  it("keeps recent ones, newest first, one per title, and marks the established", () => {
    const h = shapeHeadlines(raw, 1000);
    expect(h.map((x) => x.publisher)).toEqual(["Stocktwits", "Barrons.com"]);
    expect(h.map((x) => x.established)).toEqual([false, true]);
    expect(h[1].url).toBe("https://www.barrons.com/a");
  });

  it("returns nothing for an unreadable feed", () => {
    expect(shapeHeadlines(undefined, 0)).toEqual([]);
    expect(shapeHeadlines({ news: [] }, 0)).toEqual([]);
  });
});

describe("SEC filing text", () => {
  it("reads the main document and the press release, not the data files", () => {
    const names = ["0001628280-26-012345-index.htm", "tsla-20261207.htm", "ex991-pressrelease.htm", "tsla-20261207.xsd", "tsla-20261207_lab.xml", "image.jpg", "ex-99d2.htm"];
    expect(pickFilingDocs(names, "tsla-20261207.htm")).toEqual(["tsla-20261207.htm", "ex991-pressrelease.htm", "ex-99d2.htm"]);
    expect(pickFilingDocs([], "main.htm")).toEqual(["main.htm"]);
    expect(pickFilingDocs(["a.jpg"], undefined)).toEqual([]);
  });

  it("turns a filing page into plain text", () => {
    const t = htmlToText("<html><style>p{}</style><body><p>Item 8.01&nbsp;Other Events</p><div>Tesla &amp; SpaceX have <b>ended</b> discussions.</div><script>x()</script></body></html>");
    expect(t).toBe("Item 8.01 Other Events\nTesla & SpaceX have ended discussions.");
  });
});

describe("next-morning re-check", () => {
  const base = { date: "2026-12-07", stage: "search" as const, explained: false, flagId: "f1" };

  it("takes a searched, unexplained, flagged move from an earlier day", () => {
    expect(needsRecheck(base, "2026-12-08")).toBe(true);
    expect(needsRecheck({ ...base, date: "2026-12-04" }, "2026-12-07")).toBe(true); // Friday's move on Monday
  });

  it("leaves everything else alone", () => {
    expect(needsRecheck(base, "2026-12-07")).toBe(false); // same day
    expect(needsRecheck(base, "2026-12-14")).toBe(false); // too old
    expect(needsRecheck({ ...base, explained: true }, "2026-12-08")).toBe(false);
    expect(needsRecheck({ ...base, stage: "free-sources" }, "2026-12-08")).toBe(false);
    expect(needsRecheck({ ...base, flagId: undefined }, "2026-12-08")).toBe(false);
    expect(needsRecheck({ ...base, recheck: { at: "x", found: false, note: "" } }, "2026-12-08")).toBe(false); // once only
    expect(needsRecheck({ ...base, reconciled: { at: "x", verdict: "confirmed", note: "" } }, "2026-12-08")).toBe(false);
  });
});
