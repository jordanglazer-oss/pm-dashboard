import { describe, expect, it } from "vitest";
import { emailKind, emailsNow, pushesNow } from "@/app/lib/agents/notify-policy";
import { activeDevices, cleanDeviceName, deviceView, flagPush, intradayPush, isPushEndpoint, parseDevice, parseSubscription, sendOutcome, type PushDevice } from "@/app/lib/push-shared";

const KEYS = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const APPLE = "https://web.push.apple.com/QGuQyavXutnMH9RqUzQ9BPSxRxxJ0bJGXcZ8p0oa";
const dev = (over: Partial<PushDevice> = {}): PushDevice => ({ id: "a".repeat(32), name: "Jordan's iPhone", endpoint: APPLE, keys: KEYS, addedAt: "2026-12-02T15:00:00.000Z", ...over });

describe("which notifications are pushed", () => {
  it("pushes exactly the three kinds the team chose to be told about", () => {
    expect(pushesNow({ watcher: "holdings-investigate", dedupeKey: "holdings-ANET-2026-12-01" })).toBe(true);
    expect(pushesNow({ watcher: "earnings-compare", dedupeKey: "earnings-compare:AVGO:Q4" })).toBe(true);
    expect(pushesNow({ watcher: "watchlist-watch", dedupeKey: "watchlist-target-COST-2026-12" })).toBe(true);
  });
  it("pushes nothing that stays in the app", () => {
    for (const f of [
      { watcher: "watchlist-watch", dedupeKey: "watchlist-lists-COST-2026-12" },
      { watcher: "portfolio-audit", dedupeKey: "audit-analyst-trend-2026-12" },
      { watcher: "manager-watch", dedupeKey: "manager-FID5982" },
      { watcher: "hedge-window", dedupeKey: "hedge-expiry-hedge-1" },
      { watcher: "theme-review" },
      { watcher: "sunday-memo" },
    ]) {
      expect(pushesNow(f)).toBe(false);
      expect(emailKind(f)).toBeNull();
    }
  });
  it("the emails stay on beside the push for now", () => {
    expect(emailsNow({ watcher: "earnings-compare" })).toBe(true);
  });
});

describe("push subscriptions", () => {
  it("accepts the real push services only", () => {
    expect(isPushEndpoint(APPLE)).toBe(true);
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(isPushEndpoint("http://web.push.apple.com/abc")).toBe(false);
    expect(isPushEndpoint("https://evil.example.com/web.push.apple.com")).toBe(false);
    expect(isPushEndpoint("https://push.apple.com.evil.com/x")).toBe(false);
    expect(isPushEndpoint("https://localhost/x")).toBe(false);
    expect(isPushEndpoint(null)).toBe(false);
  });
  it("reads a browser subscription and refuses a broken one", () => {
    expect(parseSubscription({ endpoint: APPLE, expirationTime: null, keys: KEYS })).toEqual({ endpoint: APPLE, keys: KEYS });
    expect(parseSubscription({ endpoint: APPLE })).toBeNull();
    expect(parseSubscription({ endpoint: APPLE, keys: { p256dh: "not base64!", auth: KEYS.auth } })).toBeNull();
    expect(parseSubscription({ endpoint: "https://example.com/x", keys: KEYS })).toBeNull();
    expect(parseSubscription("x")).toBeNull();
  });
  it("tidies a device name", () => {
    expect(cleanDeviceName("  Jordan's   iPhone ")).toBe("Jordan's iPhone");
    expect(cleanDeviceName("")).toBe("This device");
    expect(cleanDeviceName(42)).toBe("This device");
    expect(cleanDeviceName("<b>x</b>\n" + "y".repeat(80)).length).toBeLessThanOrEqual(40);
  });
  it("reads a stored record and never guesses at a bad one", () => {
    expect(parseDevice(JSON.stringify(dev()))?.name).toBe("Jordan's iPhone");
    expect(parseDevice("not json")).toBeNull();
    expect(parseDevice(JSON.stringify({ id: "x" }))).toBeNull();
    expect(parseDevice(null)).toBeNull();
  });
  it("sends only to devices that are still on", () => {
    const list = [dev(), dev({ id: "b".repeat(32), removedAt: "2026-12-03T00:00:00.000Z", removedWhy: "removed" }), dev({ id: "c".repeat(32), endpoint: "https://example.com/x" })];
    expect(activeDevices(list).map((d) => d.id)).toEqual(["a".repeat(32)]);
  });
  it("never shows a phone's endpoint or keys on the page", () => {
    const v = deviceView(dev({ origin: "https://www.dfwdashboard.app", lastOkAt: "2026-12-02T16:00:00.000Z" })) as Record<string, unknown>;
    expect(v.endpoint).toBeUndefined();
    expect(v.keys).toBeUndefined();
    expect(v.name).toBe("Jordan's iPhone");
  });
});

describe("push content", () => {
  it("writes a short push for a notification item that opens Notifications", () => {
    const p = flagPush({ id: "abc", ticker: "CLS-T", title: "Fell 6% with no news", detail: "Down 6.1% against a flat market.   Nothing filed. ".repeat(20) });
    expect(p.title.startsWith("CLS.TO: ")).toBe(true);
    expect(p.url).toBe("/notifications");
    expect(p.tag).toBe("flag-abc");
    expect(p.body.length).toBeLessThanOrEqual(220);
    expect(p.body).not.toMatch(/\s{2,}/);
  });
  it("stays well under the 4 KB a push may carry", () => {
    const p = flagPush({ id: "x".repeat(36), ticker: "AVGO", title: "t".repeat(500), detail: "d".repeat(5000) });
    expect(JSON.stringify(p).length).toBeLessThan(1000);
    expect(JSON.stringify(intradayPush(Array.from({ length: 30 }, (_, i) => `TICK${i} -5.0% (100.00 → 95.00)`), "TICK0 -5.0%", "2026-12-02")).length).toBeLessThan(1000);
  });
  it("summarises several price alerts in one push", () => {
    const p = intradayPush(["NVDA -5.2% (100 → 94.8)", "AVGO +6.0% (200 → 212)"], "NVDA -5.2%", "2026-12-02");
    expect(p.title).toBe("Price alert: NVDA -5.2% +1 more");
    expect(p.body).toContain("AVGO +6.0%");
    expect(p.tag).toBe("intraday-2026-12-02");
  });
  it("treats an expired subscription as gone, anything else as a failure to retry", () => {
    expect(sendOutcome(201)).toBe("ok");
    expect(sendOutcome(410)).toBe("gone");
    expect(sendOutcome(404)).toBe("gone");
    expect(sendOutcome(429)).toBe("failed");
    expect(sendOutcome(500)).toBe("failed");
    expect(sendOutcome(undefined)).toBe("failed");
  });
});
