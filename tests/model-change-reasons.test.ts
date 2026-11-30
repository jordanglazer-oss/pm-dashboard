import { describe, expect, it } from "vitest";
import {
  MAX_REASON_CHARS,
  actionForTrade,
  appendReason,
  buildEntry,
  membershipChanges,
  parseReasonStore,
  reasonForTrade,
  setReason,
  type ModelChangeReason,
  type ModelChangeReasonStore,
} from "@/app/lib/model-change-reasons";
import { tickerMatch } from "@/app/lib/rebalance";

const entry = (o: Partial<ModelChangeReason>): ModelChangeReason => ({ id: "e1", at: "2026-11-29T15:00:00Z", date: "2026-11-27", symbol: "AVGO", action: "added", reason: "Estimates still rising", ...o });

describe("Why a model changed: the store", () => {
  it("a missing value is an empty store; a damaged one is flagged, never treated as empty", () => {
    expect(parseReasonStore(null)).toEqual({ ok: true, store: { entries: [] } });
    expect(parseReasonStore("not json")).toEqual({ ok: false });
    expect(parseReasonStore('{"entries":"x"}')).toEqual({ ok: false });
    expect(parseReasonStore('{"entries":[]}')).toEqual({ ok: true, store: { entries: [] } });
  });

  it("a new entry needs a holding, added or removed, a date and a reason; the reason is trimmed and capped", () => {
    const ok = buildEntry({ date: "2026-11-27", symbol: " avgo ", action: "added", reason: "  Estimates   still rising " }, "id1", "2026-11-29T15:00:00Z");
    expect(ok).toEqual({ ok: true, entry: { id: "id1", at: "2026-11-29T15:00:00Z", date: "2026-11-27", symbol: "AVGO", action: "added", reason: "Estimates still rising" } });
    expect(buildEntry({ date: "2026-11-27", symbol: "", action: "added", reason: "x" }, "i", "t").ok).toBe(false);
    expect(buildEntry({ date: "2026-11-27", symbol: "AVGO", action: "bought", reason: "x" }, "i", "t").ok).toBe(false);
    expect(buildEntry({ date: "Nov 27", symbol: "AVGO", action: "added", reason: "x" }, "i", "t").ok).toBe(false);
    expect(buildEntry({ date: "2026-11-27", symbol: "AVGO", action: "added", reason: "   " }, "i", "t").ok).toBe(false);
    const long = buildEntry({ date: "2026-11-27", symbol: "AVGO", action: "removed", reason: "x".repeat(900), trade: "Sold", groupId: "pim" }, "i", "t");
    expect(long.ok && long.entry.reason.length).toBe(MAX_REASON_CHARS);
    expect(long.ok && long.entry.trade).toBe("Sold");
    expect(long.ok && long.entry.groupId).toBe("pim");
  });

  it("appending keeps every earlier entry, newest last, and other fields on the store", () => {
    const store = { entries: [entry({ id: "a" })], note: "kept" } as ModelChangeReasonStore & { note: string };
    const next = appendReason(store, entry({ id: "b", symbol: "TPL" }));
    expect(next.entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect((next as typeof store).note).toBe("kept");
    expect(store.entries).toHaveLength(1);
  });

  it("the cap drops the oldest, never the newest", () => {
    let store: ModelChangeReasonStore = { entries: [] };
    for (let i = 0; i < 5; i++) store = appendReason(store, entry({ id: "e" + i }), 3);
    expect(store.entries.map((e) => e.id)).toEqual(["e2", "e3", "e4"]);
  });

  it("setting a reason changes that one entry only; an unknown id changes nothing", () => {
    const store: ModelChangeReasonStore = { entries: [entry({ id: "a", reason: "old" }), entry({ id: "b", reason: "other" })] };
    const next = setReason(store, "a", "new reason", "2026-11-30T10:00:00Z")!;
    expect(next.entries[0]).toMatchObject({ id: "a", reason: "new reason", at: "2026-11-30T10:00:00Z", date: "2026-11-27" });
    expect(next.entries[1]).toEqual(store.entries[1]);
    expect(setReason(store, "zzz", "x", "t")).toBeNull();
  });
});

describe("Why a model changed: which names entered or left", () => {
  it("lists names that entered and names that left; a re-spelled listing is neither", () => {
    expect(membershipChanges(["AVGO", "FID5982", "CLS-T"], ["AVGO", "FID5982-T", "CLS.TO", "TPL"])).toEqual({ added: ["TPL"], removed: [] });
    expect(membershipChanges(["AVGO", "ARX-T"], ["AVGO", "ABX-T"])).toEqual({ added: ["ABX-T"], removed: ["ARX-T"] });
    expect(membershipChanges(["AVGO"], ["AVGO"])).toEqual({ added: [], removed: [] });
  });
});

describe("Why a model changed: the Trade Log column", () => {
  it("Bought fits added, Sold fits removed", () => {
    expect(actionForTrade("Bought")).toBe("added");
    expect(actionForTrade("Added")).toBe("added");
    expect(actionForTrade("Sold")).toBe("removed");
    expect(actionForTrade("Trimmed")).toBe("removed");
  });

  it("a Bought line shows the nearest added reason within 10 days for the same holding", () => {
    const entries = [
      entry({ id: "far", date: "2026-11-10", reason: "too early" }),
      entry({ id: "near", date: "2026-11-25", reason: "the one" }),
      entry({ id: "other", symbol: "TPL", date: "2026-11-27", reason: "another name" }),
    ];
    expect(reasonForTrade(entries, { date: "2026-11-27", symbol: "AVGO", kind: "Bought" })?.id).toBe("near");
    expect(reasonForTrade(entries, { date: "2026-11-20", symbol: "AVGO", kind: "Bought" })?.id).toBe("near");
    // 11 days from the nearest: nothing is shown.
    expect(reasonForTrade([entry({ date: "2026-11-16" })], { date: "2026-11-27", symbol: "AVGO", kind: "Bought" })).toBeNull();
    expect(reasonForTrade([entry({ date: "2026-11-17" })], { date: "2026-11-27", symbol: "AVGO", kind: "Bought" })?.id).toBe("e1");
  });

  it("the action must fit: a removal reason is not shown on a purchase, nor the reverse", () => {
    const removed = [entry({ action: "removed", reason: "thesis broken" })];
    expect(reasonForTrade(removed, { date: "2026-11-27", symbol: "AVGO", kind: "Bought" })).toBeNull();
    expect(reasonForTrade(removed, { date: "2026-11-27", symbol: "AVGO", kind: "Sold" })?.reason).toBe("thesis broken");
    expect(reasonForTrade([entry({})], { date: "2026-11-27", symbol: "AVGO", kind: "Sold" })).toBeNull();
  });

  it("Added and Trimmed lines show only a reason typed on that very line", () => {
    const entries = [entry({ id: "model" }), entry({ id: "line", trade: "Added", reason: "topped up after the pullback" })];
    expect(reasonForTrade([entry({ id: "model" })], { date: "2026-11-27", symbol: "AVGO", kind: "Added" })).toBeNull();
    expect(reasonForTrade(entries, { date: "2026-11-27", symbol: "AVGO", kind: "Added" })?.id).toBe("line");
    expect(reasonForTrade(entries, { date: "2026-11-28", symbol: "AVGO", kind: "Added" })).toBeNull();
    // A reason typed on an Added line is not borrowed by the Bought line.
    expect(reasonForTrade([entry({ id: "line", trade: "Added" })], { date: "2026-11-27", symbol: "AVGO", kind: "Bought" })).toBeNull();
  });

  it("uses the panel's own symbol matcher, so CLS-T in the log finds CLS.TO in the model", () => {
    const entries = [entry({ symbol: "CLS.TO", reason: "AI server demand" })];
    expect(reasonForTrade(entries, { date: "2026-11-27", symbol: "CLS-T", kind: "Bought" }, tickerMatch)?.reason).toBe("AI server demand");
    expect(reasonForTrade(entries, { date: "2026-11-27", symbol: "CLS", kind: "Bought" }, tickerMatch)).toBeNull();
  });

  it("an entry with no reason text is never shown", () => {
    expect(reasonForTrade([entry({ reason: "" })], { date: "2026-11-27", symbol: "AVGO", kind: "Bought" })).toBeNull();
  });
});
