"use client";

/**
 * The PIM performance tracker on the Performance page (moved from the Models
 * page, Nov 2026 team session). The tracker itself (`PimPerformance`) is
 * UNCHANGED: same data loading, refresh, Appendix validation, chart, daily
 * returns and value history, and the same pm:ui-prefs keys
 * (`models.perf.dailyReturns.open`, `models.perf.valueHistory.open`).
 *
 * On Models it followed that page's selected profile. Here it has its own
 * selector, saved in pm:ui-prefs (`perf.tracker.profile`), listing the same
 * profiles Models offered for the PIM group: the group's own profiles, then
 * Alpha, Core, Managed Alpha (when the model holds thematic funds) and Stocks
 * (once that series exists).
 */

import React, { useMemo } from "react";
import { useStocks } from "@/app/lib/StockContext";
import { bucketTests } from "@/app/lib/sleeve-targets";
import type { PimPerformanceData, PimProfileType } from "@/app/lib/pim-types";
import { PimPerformance } from "./PimPerformance";

const PROFILE_LABELS: Record<PimProfileType, string> = {
  conservative: "Conservative",
  balanced: "Balanced",
  growth: "Growth",
  allEquity: "All-Equity",
  alpha: "Alpha",
  core: "Core",
  thematic: "Managed Alpha",
  stocks: "Stocks",
};

const PREF = "perf.tracker.profile";

export function PerformanceTracker({ perf }: { perf: PimPerformanceData | null }) {
  const { stocks, pimModels, uiPrefs, setUiPref } = useStocks();
  const pim = pimModels.groups.find((g) => g.id === "pim");

  const available = useMemo<PimProfileType[]>(() => {
    if (!pim) return [];
    const base = (["conservative", "balanced", "growth", "allEquity"] as PimProfileType[]).filter((p) => pim.profiles[p]);
    const equity = pim.holdings.filter((h) => h.assetClass === "equity");
    if (equity.length) {
      base.push("alpha", "core");
      const t = bucketTests(stocks, pimModels);
      if (equity.some((h) => t.isThematic(h.symbol))) base.push("thematic");
      if (perf?.models.some((m) => m.groupId === "pim" && m.profile === "stocks")) base.push("stocks");
    }
    return base;
  }, [pim, stocks, pimModels, perf]);

  if (!pim || !available.length) return null;
  const saved = uiPrefs[PREF] as PimProfileType | undefined;
  const profile: PimProfileType = saved && available.includes(saved) ? saved : available.includes("balanced") ? "balanced" : available[0];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 px-0.5">
        <span className="text-[12.5px] font-semibold text-ink-2">Performance tracker for</span>
        <div className="seg max-w-full overflow-x-auto">
          {available.map((p) => (
            <button key={p} type="button" onClick={() => setUiPref(PREF, p)} className={profile === p ? "on" : ""}>
              {PROFILE_LABELS[p]}
            </button>
          ))}
        </div>
      </div>
      <PimPerformance groupId={pim.id} groupName={pim.name} selectedProfile={profile} />
    </div>
  );
}
