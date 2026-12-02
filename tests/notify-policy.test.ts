import { describe, expect, it } from "vitest";
import { emailKind, emailsNow, groupOf, isSilenced } from "@/app/lib/agents/notify-policy";
import { expiringHedges, cheapHedging } from "@/app/lib/agents/hedge-checks-rules";

describe("notification rules", () => {
  it("emails only the three agreed kinds", () => {
    expect(emailKind({ watcher: "holdings-investigate", dedupeKey: "holdings-ANET-2026-12-01" })).toBe("holding-move");
    expect(emailKind({ watcher: "triage", dedupeKey: "holdings-LITE-2026-12-01" })).toBe("holding-move");
    expect(emailKind({ watcher: "reconcile", dedupeKey: "reconcile-PWR-2026-12-01" })).toBe("holding-move");
    expect(emailKind({ watcher: "earnings-compare", dedupeKey: "earnings-compare:AVGO:Q4" })).toBe("earnings");
    expect(emailKind({ watcher: "watchlist-watch", dedupeKey: "watchlist-target-COST-2026-12" })).toBe("target-buy");
  });

  it("keeps everything else in the app", () => {
    for (const f of [
      { watcher: "watchlist-watch", dedupeKey: "watchlist-lists-COST-2026-12" },
      { watcher: "portfolio-audit", dedupeKey: "audit-analyst-trend-2026-12" },
      { watcher: "manager-watch", dedupeKey: "manager-FID5982" },
      { watcher: "hedge-window", dedupeKey: "hedge-expiry-hedge-1" },
      { watcher: "theme-review" },
      { watcher: "sunday-memo" },
    ]) expect(emailsNow(f)).toBe(false);
  });

  it("no longer raises drift, concentration, the stance watch or the advocate notice", () => {
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-position-drift-2026-11-30" })).toBe(true);
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-top5-concentration-2026-12" })).toBe(true);
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-sector-concentration-2026-12" })).toBe(true);
    expect(isSilenced({ watcher: "stance-watch", dedupeKey: "stance-2026-12-01" })).toBe(true);
    expect(isSilenced({ watcher: "devils-advocate", dedupeKey: "devils-advocate-2026-12" })).toBe(true);
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-analyst-trend-2026-12" })).toBe(false);
    // Thesis housekeeping is off too (Dec 2 2026): only the analyst trend is left from the audit.
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-broken-ANET-p1-2026-11-01" })).toBe(true);
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-no-thesis-2026-12" })).toBe(true);
  });

  it("groups flags for the page", () => {
    expect(groupOf({ watcher: "portfolio-audit", dedupeKey: "audit-analyst-trend-2026-12" })).toBe("analysts");
    expect(groupOf({ watcher: "hedge-window", dedupeKey: "hedge-cheap-2026-12" })).toBe("hedging");
    expect(groupOf({ watcher: "why-draft" })).toBe("other");
  });
});

describe("hedge checks", () => {
  const today = "2026-12-02";
  it("finds active hedges expiring within three weeks", () => {
    const hedges = [
      { id: "a", status: "active" as const, implementedAt: "2026-09-20", expiry: "2026-12-18" },
      { id: "b", status: "active" as const, implementedAt: "2026-10-01", expiry: "2027-03-19" },
      { id: "c", status: "closed" as const, implementedAt: "2026-09-01", expiry: "2026-12-10" },
      { id: "d", status: "active" as const, implementedAt: "2026-06-01", expiry: "2026-11-20" },
      { id: "e", status: "active" as const, implementedAt: "2026-06-01" },
    ];
    expect(expiringHedges(hedges, today).map((h) => [h.id, h.daysLeft])).toEqual([["a", 16]]);
  });

  it("calls hedging cheap from the long history, never from our few months of saved prices", () => {
    const snap = (date: string, premium: number) => ({ date, spotPrice: 700, quotes: [{ expiry: "2027-03-05", atmPremium: null, otm5Premium: premium, otm10Premium: null }] });
    const saved = [snap("2026-11-24", 14), snap("2026-12-01", 10.5)];
    const cheap = cheapHedging({ level: 14.2, percentile: 12, years: 17 }, saved);
    expect(cheap?.percentile).toBe(12);
    expect(cheap?.ourCost?.pct).toBeCloseTo(1.5, 2);
    // Not in the bottom fifth of its history: no finding, however cheap our own saved prices look.
    expect(cheapHedging({ level: 19, percentile: 55, years: 17 }, saved)).toBeNull();
    // No long history, or too short a one: never a finding.
    expect(cheapHedging(null, saved)).toBeNull();
    expect(cheapHedging({ level: 12, percentile: 5, years: 3 }, saved)).toBeNull();
    // A finding does not need saved prices.
    expect(cheapHedging({ level: 12, percentile: 5, years: 17 }, [])?.ourCost).toBeNull();
  });
});
