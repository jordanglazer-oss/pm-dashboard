/**
 * Figures for the Client Report's "Your Portfolio, Built in Layers" intro
 * slide (Dec 2026). Pure: everything comes from the MODEL (target weights),
 * never from live positions, at the team's request.
 *
 *   mandate   the profiles the group offers, the selected one marked
 *   equity    Core vs Explore as shares of the equity portion; Explore =
 *             Managed Alpha funds + individual stocks
 *   mix       the mandate's asset mix, with the fixed income and alternative
 *             funds (the outside managers) at their share of the portfolio
 */

import type { PimModelGroup, PimProfileType } from "./pim-types";
import { holdingBucket, type BucketStock } from "./sleeve-targets";

export const MANDATES: { id: PimProfileType; label: string }[] = [
  { id: "conservative", label: "Conservative" },
  { id: "balanced", label: "Balanced" },
  { id: "growth", label: "Growth" },
  { id: "allEquity", label: "All-Equity" },
];

export type LayerFund = { symbol: string; name: string; pct: number };

export type LayersFacts = {
  mandates: { id: PimProfileType; label: string; selected: boolean }[];
  /** Asset mix of the selected mandate, % of the portfolio. */
  mix: { equity: number; fixedIncome: number; alternatives: number; cash: number };
  /** Shares of the EQUITY portion, %. explore = managedAlpha + stocks. */
  equity: { core: number; managedAlpha: number; stocks: number; explore: number } | null;
  counts: { core: number; managedAlpha: number; stocks: number };
  fixedIncome: LayerFund[];
  alternatives: LayerFund[];
};

const pct = (v: number) => Math.round(v * 1000) / 10;

export function layersFacts(group: PimModelGroup, profile: PimProfileType, stocks: BucketStock[]): LayersFacts {
  const w = group.profiles[profile] ?? { equity: 0, fixedIncome: 0, alternatives: 0, cash: 0 };

  const sums = { core: 0, thematic: 0, alpha: 0 };
  const counts = { core: 0, managedAlpha: 0, stocks: 0 };
  for (const h of group.holdings) {
    if (h.assetClass !== "equity" || !(h.weightInClass > 0)) continue;
    const b = holdingBucket(h, stocks);
    sums[b] += h.weightInClass;
    if (b === "core") counts.core++;
    else if (b === "thematic") counts.managedAlpha++;
    else counts.stocks++;
  }
  const total = sums.core + sums.thematic + sums.alpha;
  // Shares of the equity portion. Stocks is the remainder, so the three
  // rounded figures always add to 100.
  let equity: LayersFacts["equity"] = null;
  if (total > 0) {
    const core = pct(sums.core / total);
    const managedAlpha = pct(sums.thematic / total);
    const explore = Math.round((100 - core) * 10) / 10;
    equity = { core, managedAlpha, stocks: Math.round((explore - managedAlpha) * 10) / 10, explore };
  }

  // Two share classes of one fund (DYN3361 + DYN3366) are one manager: one line.
  const funds = (cls: "fixedIncome" | "alternative", share: number): LayerFund[] => {
    const byName = new Map<string, { symbol: string; name: string; w: number }>();
    for (const h of group.holdings) {
      if (h.assetClass !== cls || !(h.weightInClass > 0)) continue;
      const name = h.name || h.symbol;
      const key = managerName(name).toUpperCase();
      const seen = byName.get(key);
      if (seen) seen.w += h.weightInClass;
      else byName.set(key, { symbol: h.symbol, name, w: h.weightInClass });
    }
    return [...byName.values()].map(({ symbol, name, w }) => ({ symbol, name, pct: pct(w * share) })).sort((x, y) => y.pct - x.pct);
  };

  const offered = MANDATES.filter((m) => group.profiles[m.id]);
  return {
    mandates: (offered.length ? offered : MANDATES).map((m) => ({ ...m, selected: m.id === profile })),
    mix: { equity: pct(w.equity), fixedIncome: pct(w.fixedIncome), alternatives: pct(w.alternatives), cash: pct(w.cash) },
    equity,
    counts,
    fixedIncome: funds("fixedIncome", w.fixedIncome),
    alternatives: funds("alternative", w.alternatives),
  };
}

/** A fund's name without the share-class tail, for a client page. */
export function managerName(name: string): string {
  return name
    .replace(/\s+(Series|Class|Sr|Cl)\.?\s+[A-Z0-9]{1,3}\b.*$/i, "")
    .replace(/\s+\(?(CAD|USD|US\$|C\$)\)?(\s+Hedged)?$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}
