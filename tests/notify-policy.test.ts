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
    expect(isSilenced({ watcher: "portfolio-audit", dedupeKey: "audit-broken-ANET-p1-2026-11-01" })).toBe(false);
  });

  it("groups flags for the page", () => {
    expect(groupOf({ watcher: "portfolio-audit", dedupeKey: "audit-analyst-trend-2026-12" })).toBe("analysts");
    expect(groupOf({ watcher: "portfolio-audit", dedupeKey: "audit-no-thesis-2026-12" })).toBe("thesis");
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

  it("calls hedging cheap only when well below its own 3-month average", () => {
    const snap = (date: string, premium: number) => ({ date, spotPrice: 700, quotes: [{ expiry: "2027-03-05", atmPremium: null, otm5Premium: premium, otm10Premium: null }] });
    const history = ["2026-11-03", "2026-11-10", "2026-11-17", "2026-11-20", "2026-11-24", "2026-11-27"].map((d) => snap(d, 14));
    expect(cheapHedging([...history, snap("2026-12-01", 10.5)])?.belowPct).toBeCloseTo(25, 0);
    expect(cheapHedging([...history, snap("2026-12-01", 13)])).toBeNull();
    // Too few saved days to have an average: never a finding.
    expect(cheapHedging([snap("2026-11-27", 14), snap("2026-12-01", 8)])).toBeNull();
    expect(cheapHedging([])).toBeNull();
  });
});
