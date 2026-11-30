"use client";

import React, { useState, useMemo, useEffect, useCallback } from "react";
import { modelBucketLookup } from "@/app/lib/sleeve-targets";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useStocks } from "@/app/lib/StockContext";
import { displayTicker } from "@/app/lib/ticker";
import { AppIcon } from "@/app/components/AppIcon";
import { apportionColumn, fmtPct2, sameAtDisplay } from "@/app/lib/display-weights";
import { renderPositioningPng, type PositioningSnapshot } from "@/app/lib/positioning-image";
import {
  applyScenario,
  diffHoldings,
  type ScenarioAction,
  type WeightBasis,
  type ResidualPolicy,
} from "@/app/lib/model-scenarios";
import type {
  PimModelGroup,
  PimHolding,
  PimProfileType,
  PimAssetClass,
  PimPortfolioPositions,
} from "@/app/lib/pim-types";

/**
 * Model Scenarios — preview model changes without touching the live model.
 *
 * A DELIBERATELY SEPARATE component from PimModel. The models table is dense,
 * load-bearing display code; a scenario is a scratchpad. Keeping them apart
 * means nothing here can regress a weight the PM actually trades on, and the
 * only shared state is read-only (`pimModels`, `pimPortfolioState`).
 *
 * There is NO write path from this panel into pm:pim-models. "Keep" saves the
 * scenario to its own key (pm:model-scenarios); turning a scenario into the
 * real model stays a manual edit in the models table, on purpose.
 */

type Props = {
  groups: PimModelGroup[];
  /** In the Models-page subwindow the scratchpad renders fully open with no
   *  inner "Scenarios · Show" tile — the window itself is the opt-in. */
  alwaysOpen?: boolean;
};

// Mirrors PimModel's own labels/colors on purpose: the scenario result is
// meant to be read side-by-side with the model table, so it uses the same
// asset-class cards, the same header colors and the same column rhythm.
const ASSET_CLASS_LABELS: Record<PimAssetClass, string> = {
  fixedIncome: "Fixed Income",
  equity: "Equities",
  alternative: "Alternatives",
};

const PROFILE_LABELS: Record<string, string> = {
  conservative: "Conservative",
  balanced: "Balanced",
  growth: "Growth",
  allEquity: "All-Equity",
  alpha: "Alpha",
  core: "Core",
};

const ASSET_CLASS_COLORS: Record<PimAssetClass, { bg: string; header: string }> = {
  fixedIncome: { bg: "bg-accent-soft", header: "bg-accent-soft text-accent" },
  equity: { bg: "bg-pos-soft", header: "bg-pos-soft text-pos" },
  alternative: { bg: "bg-warn-soft", header: "bg-warn-soft text-warn" },
};

function symbolToTicker(symbol: string): string {
  return symbol.endsWith("-T") ? symbol.replace(/-T$/, ".TO") : symbol;
}

/** A bucket inside the equity sleeve. `target` is a share of EQUITIES. */
type EquityBucket = { id: string; name: string; target: number };
type EquityBucketsState = {
  enabled: boolean;
  buckets: EquityBucket[];
  /** Normalised symbol → bucket id. Unlisted symbols follow their Core/Alpha
   *  designation. Scenario-only: never written back to pm:stocks. */
  assign: Record<string, string>;
};
const DEFAULT_BUCKETS: EquityBucket[] = [
  { id: "core", name: "Core", target: 0 },
  { id: "alpha", name: "Alpha", target: 0 },
];
const bucketKey = (sym: string) => sym.replace(/\.TO$/, "-T").toUpperCase();

type SavedScenario = {
  id: string;
  name: string;
  groupId: string;
  profile?: string;
  actions: ScenarioAction[];
  basis: WeightBasis;
  residual?: ResidualPolicy;
  residualTargets?: string[];
  holdCash?: boolean;
  equityBuckets?: EquityBucketsState;
  currencySplit?: Partial<Record<PimAssetClass, number>>;
  /** Past model version the scenario was built on (pm:pim-models-version:<id>). */
  fromVersion?: string | null;
  allocOverride?: boolean;
  pinnedSymbols?: string[];
  customAlloc?: { equity: number; fixedIncome: number; alternative: number; cash: number };
  notes?: string;
  createdAt: string;
  updatedAt: string;
};

type ScenarioRow = {
  symbol: string;
  name: string;
  currency: "CAD" | "USD";
  assetClass: PimAssetClass;
  /** Weight on the comparison side; null = not held there (a new position). */
  from: number | null;
  /** Weight under the scenario; null = sold out of the model. */
  to: number | null;
  delta: number;
  changed: boolean;
};

/** Same 2dp contract as the model tables — these numbers are model inputs. */
const pct = (v: number) => fmtPct2(v);
const yahooSymbol = (s: string) =>
  s.endsWith("-T") ? s.replace("-T", ".TO") : s.endsWith(".U") ? s.replace(".U", "-U.TO") : s;

export function ModelScenarios({ groups, alwaysOpen = false }: Props) {
  const { stocks, pimModels } = useStocks();
  const searchParams = useSearchParams();

  // Follow the shared header selectors (?model=&version=) the same way
  // PimModel does, so the scenario panel always previews the model the PM is
  // looking at rather than a second, silently-diverging selection.
  const groupId = searchParams.get("model") || groups[0]?.id || "";
  const profile = (searchParams.get("version") as PimProfileType) || "balanced";
  const liveGroup = useMemo(() => groups.find((g) => g.id === groupId) ?? groups[0], [groups, groupId]);

  // ── Past model versions ──────────────────────────────────────────────────
  // The snapshots taken before every Review commit / restore
  // (pm:pim-models-versions). Picking one in "Start from" makes it the
  // scenario's base — holdings AND profile splits — so an old model can be
  // reopened, edited and saved as a scenario. Read-only: nothing here can
  // restore it over the live model.
  const [versions, setVersions] = useState<{ id: string; at: string; note: string; source: string }[]>([]);
  const [fromVersion, setFromVersion] = useState<string | null>(null);
  const [versionData, setVersionData] = useState<Record<string, PimModelGroup[]>>({});
  const [versionError, setVersionError] = useState<string | null>(null);
  useEffect(() => {
    if (!fromVersion || versionData[fromVersion]) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/model-versions?id=${encodeURIComponent(fromVersion)}&full=1`, { cache: "no-store" });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !Array.isArray(data?.data?.groups)) throw new Error(data?.error || "could not load");
        setVersionData((m) => ({ ...m, [fromVersion]: data.data.groups }));
        setVersionError(null);
      } catch (e) {
        if (!cancelled) setVersionError(e instanceof Error ? e.message : "could not load");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fromVersion, versionData]);
  const versionGroup = useMemo(() => {
    const gs = fromVersion ? versionData[fromVersion] : undefined;
    return gs?.find((g) => g.id === liveGroup?.id);
  }, [fromVersion, versionData, liveGroup]);
  /** The group the scenario is built on: a past version when one is picked,
   *  otherwise the live model. */
  const group = versionGroup ?? liveGroup;
  const baseHoldings: PimHolding[] = useMemo(() => group?.holdings ?? [], [group]);

  const [open, setOpen] = useState(false);

  // ── Actual weights (Positioning tab basis) ───────────────────────────────
  // The Positioning tab shows weights as a share of the WHOLE portfolio
  // (cash included). The scenario engine works in weightInClass space, so
  // actual values are normalised WITHIN each asset class here. That makes the
  // number directly comparable to a model weight and independent of both cash
  // and the profile's allocation.
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [usdCadRate, setUsdCadRate] = useState(1.35);
  const [pricesLoading, setPricesLoading] = useState(false);

  // Units come from pm:pim-positions — the same store the Positioning tab
  // reads. Fetched here rather than taken from context because the context
  // doesn't carry it, and read-only either way.
  const [positions, setPositions] = useState<PimPortfolioPositions[]>([]);

  const positionMap = useMemo(() => {
    const map = new Map<string, number>();
    const entry = positions.find((p) => p.groupId === groupId && p.profile === profile);
    for (const p of entry?.positions ?? []) map.set(p.symbol, p.units);
    return map;
  }, [positions, groupId, profile]);

  const fetchPrices = useCallback(async () => {
    if (!baseHoldings.length) return;
    setPricesLoading(true);
    const mapped: Record<string, number> = {};
    try {
      const res = await fetch("/api/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers: [...baseHoldings.map((h) => yahooSymbol(h.symbol)), "USDCAD=X"] }),
      });
      if (res.ok) {
        const data = await res.json();
        for (const h of baseHoldings) {
          const p = data.prices?.[yahooSymbol(h.symbol)] ?? data.prices?.[h.symbol];
          if (p != null) mapped[h.symbol] = p;
        }
        const fx = data.prices?.["USDCAD=X"];
        if (fx && fx > 0) setUsdCadRate(fx);
      }
    } catch {
      /* leave actual weights empty — the UI falls back to the model basis */
    }
    setLivePrices(mapped);
    setPricesLoading(false);
  }, [baseHoldings]);

  // Only pay for prices — and the positions read — once the panel is opened.
  useEffect(() => {
    // The Models-page window renders with alwaysOpen and never sets `open`;
    // gating on `open` alone meant nothing here ever loaded in that window.
    if (!open && !alwaysOpen) return;
    fetchPrices();
    (async () => {
      try {
        const res = await fetch("/api/kv/pim-positions");
        if (res.ok) {
          const data = await res.json();
          setPositions(data.portfolios || []);
        }
      } catch {
        /* actual weights simply stay unavailable */
      }
    })();
  }, [open, alwaysOpen, groupId]); // eslint-disable-line react-hooks/exhaustive-deps

  const actualWeights = useMemo(() => {
    const classTotals: Record<string, number> = {};
    const valueBySymbol: Record<string, number> = {};
    for (const h of baseHoldings) {
      const units = positionMap.get(h.symbol) ?? 0;
      const price = livePrices[h.symbol] ?? 0;
      const valueCad = units * price * (h.currency === "USD" ? usdCadRate : 1);
      valueBySymbol[h.symbol] = valueCad;
      classTotals[h.assetClass] = (classTotals[h.assetClass] ?? 0) + valueCad;
    }
    const out: Record<string, number> = {};
    for (const h of baseHoldings) {
      const total = classTotals[h.assetClass] ?? 0;
      // A class with no positions yet has no "actual" — leaving the symbol out
      // makes the engine fall back to that holding's model weight rather than
      // seeding a fabricated zero.
      if (total > 0) out[h.symbol] = valueBySymbol[h.symbol] / total;
    }
    return out;
  }, [baseHoldings, positionMap, livePrices, usdCadRate]);

  const hasActuals = Object.keys(actualWeights).length > 0;

  /**
   * The live asset-class split, from the same priced positions.
   *
   * Rebasing holdings to actual weights but still scaling them by the
   * PROFILE's class allocation would be half a rebase: the book's equity share
   * has drifted away from 66% too, so the "% of portfolio" column would be a
   * blend of today's holdings and yesterday's allocation. Cash is included in
   * the denominator so these are comparable to the profile weights.
   */
  const actualClassAlloc = useMemo(() => {
    const entry = positions.find((p) => p.groupId === groupId && p.profile === profile);
    const byClass: Record<string, number> = { equity: 0, fixedIncome: 0, alternative: 0 };
    for (const h of baseHoldings) {
      const units = positionMap.get(h.symbol) ?? 0;
      const price = livePrices[h.symbol] ?? 0;
      byClass[h.assetClass] += units * price * (h.currency === "USD" ? usdCadRate : 1);
    }
    const cash = entry?.cashBalance ?? 0;
    const total = byClass.equity + byClass.fixedIncome + byClass.alternative + cash;
    if (total <= 0) return null;
    return {
      equity: byClass.equity / total,
      fixedIncome: byClass.fixedIncome / total,
      alternative: byClass.alternative / total,
      cash: cash / total,
    };
  }, [positions, groupId, profile, baseHoldings, positionMap, livePrices, usdCadRate]);

  // Core-tagged holdings absorb the residual, mirroring the live rebalance
  // (designation lives on pm:stocks; default-undefined means alpha).
  const isCore = useCallback(
    (symbol: string) => {
      // The bucket recorded on the model holding wins over the stock tag.
      const mb = modelBucketLookup(pimModels)(symbol);
      if (mb) return mb === "core";
      const t = symbol.replace(/\.TO$/, "-T").toUpperCase();
      const s = stocks.find((x) => x.ticker.replace(/\.TO$/, "-T").toUpperCase() === t);
      return s?.designation === "core";
    },
    [stocks, pimModels],
  );

  // ── Draft scenario ───────────────────────────────────────────────────────
  const [draftId, setDraftId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [actions, setActions] = useState<ScenarioAction[]>([]);
  const [basis, setBasis] = useState<WeightBasis>("actual");
  /**
   * Whether a hypothetical asset mix is in force.
   *
   * There used to be a separate "Class splits" basis, which let you start from
   * today's HOLDINGS while scaling them by the model's allocation — an
   * incoherent pairing that made every weight on screen a blend of two
   * different worlds, and the direct cause of a position held at 12.58%
   * displaying as 12.33%. "Start from" now decides both halves together:
   * today's book means today's weights AND today's splits. The AA editor is a
   * deliberate override on top of that, not a third basis.
   */
  const [allocOverride, setAllocOverride] = useState(false);
  const [customAlloc, setCustomAlloc] = useState<{ equity: number; fixedIncome: number; alternative: number; cash: number } | null>(null);
  /**
   * What the allocation boxes literally contain while being typed.
   *
   * They used to render `value={(cur * 100).toFixed(2)}`, so every keystroke
   * was reformatted and the caret thrown to the end: typing "25" produced
   * "2.00" then "20.00", a decimal point could not be entered at all, and
   * clearing a box snapped it back to "0.00". The field now holds exactly what
   * was typed and only formats on blur.
   */
  const [allocDraft, setAllocDraft] = useState<Record<string, string>>({});

  /** Symbols pinned against the residual — see the engine's pinnedSymbols. */
  const [pinned, setPinned] = useState<string[]>([]);
  /** In-flight text for the inline weight cells (same reason as allocDraft:
   *  a controlled cell that reformats mid-keystroke cannot be typed into). */
  const [rowDraft, setRowDraft] = useState<Record<string, string>>({});
  /** Which class currently has its "add a holding" row open. */
  const [addingTo, setAddingTo] = useState<PimAssetClass | null>(null);
  const [newHoldingSym, setNewHoldingSym] = useState("");
  const [newHoldingWt, setNewHoldingWt] = useState("");
  const [newHoldingCcy, setNewHoldingCcy] = useState<"CAD" | "USD">("CAD");

  const isPinned = useCallback(
    (sym: string) => pinned.some((p) => p.toUpperCase() === sym.toUpperCase()),
    [pinned],
  );
  const togglePin = useCallback((sym: string) => {
    setPinned((prev) =>
      prev.some((p) => p.toUpperCase() === sym.toUpperCase())
        ? prev.filter((p) => p.toUpperCase() !== sym.toUpperCase())
        : [...prev, sym],
    );
  }, []);

  /** Upsert a weight override for one row, replacing any earlier one for the
   *  same symbol so repeated edits don't pile up as a stack of actions. */
  const setRowWeight = useCallback((symbol: string, portfolioWeight: number) => {
    setActions((prev) => [
      ...prev.filter((a) => !(a.kind === "setWeight" && a.symbol.toUpperCase() === symbol.toUpperCase())),
      { kind: "setWeight", symbol, weight: portfolioWeight, ofPortfolio: true },
    ]);
  }, []);

  /** Remove a holding. If it only exists because this scenario added it, the
   *  add is withdrawn rather than a drop being stacked on top of it. */
  const removeRow = useCallback((symbol: string) => {
    setActions((prev) => {
      const up = symbol.toUpperCase();
      const wasAdded = prev.some((a) => a.kind === "add" && a.symbol.toUpperCase() === up);
      const wasBought = prev.some((a) => a.kind === "fund" && a.to.toUpperCase() === up);
      const kept = prev.filter((a) => {
        if (a.kind === "add" && a.symbol.toUpperCase() === up) return false;
        if (a.kind === "fund" && a.to.toUpperCase() === up) return false;
        if (a.kind === "setWeight" && a.symbol.toUpperCase() === up) return false;
        return true;
      });
      return wasAdded || wasBought ? kept : [...kept, { kind: "drop", symbol }];
    });
    setRowDraft((d) => {
      const { [symbol]: _drop, ...rest } = d;
      void _drop;
      return rest;
    });
  }, []);

  /** Where a sleeve's unallocated weight goes — its own holdings (default) or
   *  another sleeve. One spill per source class; picking a new target replaces
   *  the old one rather than chaining moves. */
  const spillTarget = useCallback(
    (from: PimAssetClass) =>
      (actions.find((a) => a.kind === "spill" && a.from === from) as
        | { kind: "spill"; from: PimAssetClass; to: PimAssetClass }
        | undefined)?.to ?? "",
    [actions],
  );
  const setSpill = useCallback((from: PimAssetClass, to: PimAssetClass | "") => {
    setActions((prev) => {
      const kept = prev.filter((a) => !(a.kind === "spill" && a.from === from));
      return to ? [...kept, { kind: "spill", from, to }] : kept;
    });
  }, []);

  const restoreRow = useCallback((symbol: string) => {
    setActions((prev) =>
      prev.filter((a) => !(a.kind === "drop" && a.symbol.toUpperCase() === symbol.toUpperCase())),
    );
  }, []);

  const isDropped = useCallback(
    (symbol: string) =>
      actions.some((a) => a.kind === "drop" && a.symbol.toUpperCase() === symbol.toUpperCase()),
    [actions],
  );

  const [residual, setResidual] = useState<ResidualPolicy>("core");
  /**
   * "Hold as cash" mode. By default freed weight is reinvested at once under
   * the residual rule, so removing a holding silently tops up the Core ETFs.
   * In this mode nothing absorbs it: the money sits as cash and the PM places
   * it by hand — new positions, larger existing ones — watching the running
   * balance in the sticky bar.
   */
  const [holdCash, setHoldCash] = useState(false);
  const effectiveResidual: ResidualPolicy = holdCash ? "none" : residual;

  // ── Equity buckets (Core / Alpha / custom) ───────────────────────────────
  const [bucketsOn, setBucketsOn] = useState(false);
  const [buckets, setBuckets] = useState<EquityBucket[]>(DEFAULT_BUCKETS);
  const [bucketAssign, setBucketAssign] = useState<Record<string, string>>({});
  /** In-flight text for the bucket target boxes (see allocDraft). */
  const [bucketDraft, setBucketDraft] = useState<Record<string, string>>({});
  const [newBucketName, setNewBucketName] = useState("");

  /** PM-set CAD share per sleeve (0–1). The split DRIVES the weights — see
   *  the engine's currencySplit. A sleeve absent here keeps its own mix. */
  const [ccySplit, setCcySplit] = useState<Partial<Record<PimAssetClass, number>>>({});
  const [ccyDraft, setCcyDraft] = useState<Record<string, string>>({});
  const setSleeveCad = (cls: PimAssetClass, cad: number) =>
    setCcySplit((prev) => ({ ...prev, [cls]: Math.min(Math.max(cad, 0), 1) }));
  const clearSleeveCcy = (cls: PimAssetClass) => {
    setCcySplit((prev) => {
      const { [cls]: _drop, ...rest } = prev;
      void _drop;
      return rest;
    });
    setCcyDraft({});
  };
  const ccySplitOpt = Object.keys(ccySplit).length ? ccySplit : undefined;

  /** Which bucket a holding sits in: an explicit scenario assignment if it
   *  points at a bucket that still exists, otherwise its Core/Alpha tag. */
  const makeBucketOf = useCallback(
    (assign: Record<string, string>, list: EquityBucket[]) => (symbol: string) => {
      const a = assign[bucketKey(symbol)];
      if (a && list.some((b) => b.id === a)) return a;
      return isCore(symbol) ? "core" : "alpha";
    },
    [isCore],
  );
  const bucketOf = useMemo(() => makeBucketOf(bucketAssign, buckets), [makeBucketOf, bucketAssign, buckets]);
  const equityBucketsOpt = useMemo(
    () =>
      bucketsOn
        ? { targets: Object.fromEntries(buckets.map((b) => [b.id, b.target])), bucketOf }
        : undefined,
    [bucketsOn, buckets, bucketOf],
  );
  /** Symbols that absorb under the "named" policy, split evenly. */
  const [residualTargets, setResidualTargets] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  /** The residual rule matters only for standalone weight edits now, so it
   *  starts hidden — one less control in the way of the common flow. */
  const [showAdvanced, setShowAdvanced] = useState(false);

  /** Starting weights under the chosen basis — used to show, before you
   *  commit the change, how much weight a trim would actually move. */
  const seededWeights = useMemo(() => {
    const out: Record<string, number> = {};
    for (const h of baseHoldings) {
      const hit = Object.entries(actualWeights).find(
        ([sym]) => sym.replace(/\.TO$/, "-T").toUpperCase() === h.symbol.replace(/\.TO$/, "-T").toUpperCase(),
      );
      out[h.symbol.toUpperCase()] =
        basis === "actual" && hasActuals && hit ? hit[1] : h.weightInClass;
    }
    return out;
  }, [baseHoldings, actualWeights, hasActuals, basis]);


  // ── Saved scenarios ──────────────────────────────────────────────────────
  const [saved, setSaved] = useState<SavedScenario[]>([]);
  const [compareId, setCompareId] = useState<string>("current");

  const loadSaved = useCallback(async () => {
    try {
      const res = await fetch("/api/kv/model-scenarios", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setSaved(Array.isArray(data.scenarios) ? data.scenarios : []);
      }
    } catch {
      /* keep whatever is already on screen */
    }
  }, []);

  useEffect(() => {
    if (open || alwaysOpen) loadSaved();
  }, [open, alwaysOpen, loadSaved]);
  useEffect(() => {
    if (!open && !alwaysOpen) return;
    (async () => {
      try {
        const res = await fetch("/api/model-versions", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          setVersions(Array.isArray(data.versions) ? data.versions : []);
        }
      } catch {
        /* the picker just shows no past versions */
      }
    })();
  }, [open, alwaysOpen]);

  /** The splits implied by "Start from" — holdings and allocation always come
   *  from the same world, so nothing on screen is a blend of two. */
  const basisAlloc = useMemo(() => {
    if (basis === "actual" && actualClassAlloc)
      return { equity: actualClassAlloc.equity, fixedIncome: actualClassAlloc.fixedIncome, alternative: actualClassAlloc.alternative };
    const w = group?.profiles?.[profile];
    return { equity: w?.equity ?? 0, fixedIncome: w?.fixedIncome ?? 0, alternative: w?.alternatives ?? 0 };
  }, [basis, actualClassAlloc, group, profile]);

  /** What the scenario actually runs on: the basis, or the override if set. */
  const startAlloc = useMemo(() => {
    if (allocOverride && customAlloc)
      return { equity: customAlloc.equity, fixedIncome: customAlloc.fixedIncome, alternative: customAlloc.alternative };
    return basisAlloc;
  }, [allocOverride, customAlloc, basisAlloc]);

  const addHolding = useCallback(
    (cls: PimAssetClass) => {
      const sym = newHoldingSym.trim().toUpperCase();
      if (!sym) return;
      const num = parseFloat(newHoldingWt);
      const alloc = startAlloc[cls] ?? 0;
      setActions((prev) => [
        ...prev,
        {
          kind: "add",
          symbol: sym,
          assetClass: cls,
          currency: newHoldingCcy,
          // Typed as a portfolio weight like everything else; converted into
          // the sleeve's own space here.
          weight: isFinite(num) && alloc > 0 ? num / 100 / alloc : undefined,
        },
      ]);
      setNewHoldingSym("");
      setNewHoldingWt("");
      setAddingTo(null);
    },
    [newHoldingSym, newHoldingWt, newHoldingCcy, startAlloc],
  );


  const result = useMemo(
    () =>
      applyScenario(baseHoldings, actions, {
        basis: basis === "actual" && hasActuals ? "actual" : "model",
        actualWeights,
        isCore,
        residual: effectiveResidual,
        residualTargets,
        allocations: startAlloc,
        pinnedSymbols: pinned,
        equityBuckets: equityBucketsOpt,
        currencySplit: ccySplitOpt,
      }),
    [baseHoldings, actions, basis, hasActuals, actualWeights, isCore, effectiveResidual, residualTargets, startAlloc, pinned, equityBucketsOpt, ccySplitOpt],
  );

  /** Each bucket's share of EQUITIES under the scenario as it stands. */
  const bucketShares = useMemo(() => {
    const out: Record<string, number> = {};
    for (const h of result.holdings) {
      if (h.assetClass !== "equity") continue;
      const b = bucketOf(h.symbol);
      out[b] = (out[b] ?? 0) + h.weightInClass;
    }
    return out;
  }, [result.holdings, bucketOf]);

  /** Turning the split on seeds every target with where its bucket sits right
   *  now, so switching it on changes nothing until a target is edited. */
  const toggleBuckets = (on: boolean) => {
    if (on) {
      setBuckets((prev) => prev.map((b) => ({ ...b, target: bucketShares[b.id] ?? 0 })));
      setBucketDraft({});
    }
    setBucketsOn(on);
  };
  const setBucketTarget = (id: string, target: number) =>
    setBuckets((prev) => prev.map((b) => (b.id === id ? { ...b, target } : b)));
  const addBucket = () => {
    const name = newBucketName.trim();
    if (!name) return;
    const id = `b-${Date.now().toString(36)}`;
    setBuckets((prev) => [...prev, { id, name, target: 0 }]);
    setNewBucketName("");
  };
  /** Its holdings fall back to their Core/Alpha tag — via makeBucketOf, which
   *  ignores assignments to a bucket that no longer exists. */
  const removeBucket = (id: string) => {
    setBuckets((prev) => prev.filter((b) => b.id !== id));
    setBucketAssign((prev) => Object.fromEntries(Object.entries(prev).filter(([, v]) => v !== id)));
  };
  const assignBucket = (symbol: string, id: string) =>
    setBucketAssign((prev) => ({ ...prev, [bucketKey(symbol)]: id }));

  // The left-hand side of the comparison: today's model, or another scenario
  // replayed against the same base so two proposals are judged like-for-like.
  const comparisonBase = useMemo(() => {
    if (compareId === "current") {
      // Same starting point as the draft, no actions — isolates what YOUR
      // changes did.
      return applyScenario(baseHoldings, [], {
        basis: basis === "actual" && hasActuals ? "actual" : "model",
        actualWeights,
        isCore,
        residual,
      }).holdings;
    }
    if (compareId === "model") {
      // The model as written. Against an actual-basis draft this shows the
      // rebase ITSELF plus your changes — the full impact of adopting today's
      // book as the new model.
      // Always the LIVE model — so a past version can be read against today.
      return applyScenario(liveGroup?.holdings ?? [], [], { basis: "model", isCore, residual }).holdings;
    }
    const other = saved.find((s) => s.id === compareId);
    if (!other) return baseHoldings;
    return applyScenario(baseHoldings, other.actions, {
      basis: other.basis === "actual" && hasActuals ? "actual" : "model",
      actualWeights,
      isCore,
      residual: other.holdCash ? "none" : (other.residual ?? "core"),
      residualTargets: other.residualTargets,
      equityBuckets: other.equityBuckets?.enabled
        ? {
            targets: Object.fromEntries(other.equityBuckets.buckets.map((b) => [b.id, b.target])),
            bucketOf: makeBucketOf(other.equityBuckets.assign, other.equityBuckets.buckets),
          }
        : undefined,
      currencySplit: other.currencySplit,
    }).holdings;
  }, [compareId, saved, baseHoldings, liveGroup, basis, hasActuals, actualWeights, isCore, residual, makeBucketOf]);

  const deltas = useMemo(
    () => diffHoldings(comparisonBase, result.holdings),
    [comparisonBase, result.holdings],
  );

  /** Every holding on EITHER side, so the result reads like the model table
   *  (full book, changed rows highlighted) rather than a list of edits. */
  const rowsByClass = useMemo(() => {
    const key = (sym: string) => sym.replace(/\.TO$/, "-T").toUpperCase();
    const out: Record<PimAssetClass, ScenarioRow[]> = {
      fixedIncome: [],
      equity: [],
      alternative: [],
    };
    const seen = new Map<string, ScenarioRow>();
    for (const h of comparisonBase) {
      seen.set(key(h.symbol), {
        symbol: h.symbol,
        name: h.name,
        currency: h.currency,
        assetClass: h.assetClass,
        from: h.weightInClass,
        to: null,
        delta: 0,
        changed: false,
      });
    }
    for (const h of result.holdings) {
      const k = key(h.symbol);
      const prev = seen.get(k);
      if (prev) prev.to = h.weightInClass;
      else
        seen.set(k, {
          symbol: h.symbol,
          name: h.name,
          currency: h.currency,
          assetClass: h.assetClass,
          from: null,
          to: h.weightInClass,
          delta: 0,
          changed: false,
        });
    }
    for (const r of seen.values()) {
      r.delta = (r.to ?? 0) - (r.from ?? 0);
      // A row counts as changed if it was added, removed, or actually moved —
      // not merely because floating-point renormalisation grazed it.
      r.changed = r.from == null || r.to == null || Math.abs(r.delta) > 1e-9;
      out[r.assetClass].push(r);
    }
    for (const cls of Object.keys(out) as PimAssetClass[]) {
      out[cls].sort((a, b) => a.name.localeCompare(b.name));
    }
    return out;
  }, [comparisonBase, result.holdings]);

  const compareLabel =
    compareId === "current"
      ? basis === "actual" && hasActuals
        ? "Actual"
        : "Current"
      : compareId === "model"
        ? "Model"
        : (saved.find((s) => s.id === compareId)?.name ?? "Current");

  /** Allocations AFTER the scenario — a cross-class buy moves them, so the
   *  "% of portfolio" column reflects the sleeve shift without the PM having
   *  to go and edit the split by hand. */
  const profileAlloc = useCallback(
    (cls: PimAssetClass) => (result.allocations?.[cls] ?? startAlloc[cls]) ?? null,
    [result.allocations, startAlloc],
  );

  /**
   * The same scenario replayed against every profile in the group.
   *
   * Profiles share one holdings list, so a change made here is ALREADY a
   * change to all of them — `weightInClass` is profile-invariant and only the
   * class allocation differs. What varies is what that change is worth: 2% of
   * the portfolio out of Balanced's 28% bond sleeve is the same slice of the
   * sleeve as 0.79% out of Growth's 11%. Targets are anchored to the profile
   * the scenario was written against so every profile lands on the same class
   * weights rather than each re-interpreting "12%" in its own terms.
   *
   * A profile with no allocation to the class simply isn't affected — an
   * all-equity mandate has no bond sleeve for a bond trade to land in.
   */
  const acrossProfiles = useMemo(() => {
    /**
     * The asset-mix override propagates too, as a RELATIVE change anchored to
     * the edited profile's MODEL TARGETS (Jordan's rule): typing 24% into a
     * sleeve whose target is 25% is a ×0.96 on that sleeve in EVERY mandate —
     * Growth's 11% bond target becomes 10.56%, not 24%. Anchoring to targets
     * rather than today's drifted splits keeps the scaling factor the same no
     * matter which basis the scenario was started from. Only boxes the PM
     * actually edited propagate — the editor seeds itself from the current
     * splits, so an untouched box (which under an "actual" basis already sits
     * off-target) must not read as a proposed shift.
     */
    const shiftActive =
      allocOverride &&
      customAlloc != null &&
      (["equity", "fixedIncome", "alternative"] as const).some(
        (c) => !sameAtDisplay(customAlloc[c], basisAlloc[c] ?? 0),
      );
    const allocShift = shiftActive ? customAlloc : null;
    if (!group || (actions.length === 0 && !allocShift && !equityBucketsOpt && !ccySplitOpt)) return [];
    const edited = group.profiles[profile];
    const editedTgt = edited
      ? { equity: edited.equity, fixedIncome: edited.fixedIncome, alternative: edited.alternatives }
      : null;
    const order: PimProfileType[] = ["conservative", "balanced", "growth", "allEquity"];
    return order
      .filter((p) => group.profiles[p])
      .map((p) => {
        const w = group.profiles[p]!;
        const alloc = { equity: w.equity, fixedIncome: w.fixedIncome, alternative: w.alternatives };
        let allocAfter = { ...alloc };
        const allocMoves: { cls: PimAssetClass | "cash"; from: number; to: number }[] = [];
        if (allocShift && editedTgt) {
          for (const cls of ["equity", "fixedIncome", "alternative"] as PimAssetClass[]) {
            if (sameAtDisplay(allocShift[cls], basisAlloc[cls] ?? 0)) continue; // box untouched
            const anchor = editedTgt[cls] ?? 0;
            allocAfter[cls] =
              anchor > 0
                ? alloc[cls] * (allocShift[cls] / anchor)
                : // No target sleeve to scale against — carry the new sleeve
                  // over as the same share of the portfolio instead.
                  alloc[cls] + allocShift[cls];
          }
          const sum = allocAfter.equity + allocAfter.fixedIncome + allocAfter.alternative;
          // Cash absorbs what the scaled classes free up; if they instead
          // OVERFLOW 100% (an equity-heavy mandate scaled further up), the
          // classes are renormalised down together — cash cannot go negative.
          if (sum > 1) {
            allocAfter = {
              equity: allocAfter.equity / sum,
              fixedIncome: allocAfter.fixedIncome / sum,
              alternative: allocAfter.alternative / sum,
            };
          }
          for (const cls of ["equity", "fixedIncome", "alternative"] as PimAssetClass[]) {
            if (!sameAtDisplay(alloc[cls], allocAfter[cls]))
              allocMoves.push({ cls, from: alloc[cls], to: allocAfter[cls] });
          }
          const cashFrom = Math.max(0, 1 - alloc.equity - alloc.fixedIncome - alloc.alternative);
          const cashTo = Math.max(0, 1 - allocAfter.equity - allocAfter.fixedIncome - allocAfter.alternative);
          if (!sameAtDisplay(cashFrom, cashTo)) allocMoves.push({ cls: "cash", from: cashFrom, to: cashTo });
        }
        const before = applyScenario(baseHoldings, [], {
          basis: basis === "actual" && hasActuals ? "actual" : "model",
          actualWeights, isCore, residual, residualTargets, pinnedSymbols: pinned,
          allocations: alloc, targetAllocations: startAlloc,
        });
        const after = applyScenario(baseHoldings, actions, {
          basis: basis === "actual" && hasActuals ? "actual" : "model",
          actualWeights, isCore, residual: effectiveResidual, residualTargets, pinnedSymbols: pinned,
          allocations: allocAfter, targetAllocations: startAlloc, equityBuckets: equityBucketsOpt,
          currencySplit: ccySplitOpt,
        });
        const wt = (r: typeof after, sym: string) => {
          const x = r.holdings.find((y) => y.symbol === sym);
          return x ? x.weightInClass * ((r.allocations?.[x.assetClass] ?? 0)) : null;
        };
        const symbols = [...new Set([...before.holdings, ...after.holdings].map((x) => x.symbol))];
        const moves = symbols
          .map((sym) => {
            const cls =
              (after.holdings.find((x) => x.symbol === sym) ?? before.holdings.find((x) => x.symbol === sym))!
                .assetClass;
            return { sym, cls, from: wt(before, sym), to: wt(after, sym) };
          })
          .filter((m) => !sameAtDisplay(m.from ?? 0, m.to ?? 0));
        // Which classes this scenario touches, and whether this profile holds
        // any of them at all. An allocation shift counts as touching a class
        // even when the mandate holds nothing in it (the shift can create it).
        const touchedClasses = [...new Set(moves.map((m) => m.cls))];
        const applies = touchedClasses.some((c) => (alloc[c] ?? 0) > 0) || allocMoves.length > 0;
        return { profile: p, alloc, allocMoves, moves, applies, touchedClasses };
      });
  }, [group, profile, actions, baseHoldings, basis, hasActuals, actualWeights, isCore, residual, effectiveResidual, residualTargets, startAlloc, pinned, allocOverride, customAlloc, basisAlloc, equityBucketsOpt, ccySplitOpt]);

  /**
   * The allocation the LEFT-HAND column is scaled by — a fixed reference point.
   *
   * It must not follow the scenario's own asset mix. Otherwise editing a sleeve
   * moves the "Actual Wt" column too, and the delta collapses toward zero: you
   * change the model and the thing you are measuring against changes with it.
   * The reference is whatever you chose to compare against — today's book, the
   * model as written, or another saved scenario — and it stays put while you
   * edit.
   */
  const compareAlloc = useCallback(
    (cls: PimAssetClass) => {
      const w = (compareId === "model" ? liveGroup : group)?.profiles?.[profile];
      const modelAlloc =
        cls === "equity" ? w?.equity : cls === "fixedIncome" ? w?.fixedIncome : w?.alternatives;
      if (compareId === "model") return modelAlloc ?? 0;
      // "Starting point" and scenario-vs-scenario both reference the basis's
      // own splits, never the override being edited.
      return basisAlloc[cls] ?? modelAlloc ?? 0;
    },
    [compareId, basisAlloc, group, liveGroup, profile],
  );

  /** How much of the portfolio this scenario actually trades — the quickest
   *  read on whether a proposal is a tweak or a rebuild. */
  const turnover = useMemo(() => {
    let bought = 0;
    for (const cls of ["equity", "fixedIncome", "alternative"] as PimAssetClass[]) {
      const aTo = profileAlloc(cls) ?? 0;
      const aFrom = compareAlloc(cls);
      for (const r of rowsByClass[cls]) {
        const d = (r.to ?? 0) * aTo - (r.from ?? 0) * aFrom;
        if (d > 0) bought += d;
      }
    }
    return bought;
  }, [rowsByClass, profileAlloc, compareAlloc]);

  /**
   * Cash still to place, as a share of the WHOLE portfolio.
   *   freed  — what the scenario's own changes left unallocated inside the
   *            sleeves (a sale not yet reinvested). Only non-zero in "hold as
   *            cash" mode, or when nothing could absorb it.
   *   book   — cash the asset mix itself leaves outside every sleeve.
   * Negative = more has been placed than there is.
   */
  const cashToPlace = useMemo(() => {
    const bySleeve: { cls: PimAssetClass; amount: number }[] = [];
    let freed = 0;
    let allocTotal = 0;
    for (const cls of ["equity", "fixedIncome", "alternative"] as PimAssetClass[]) {
      const a = profileAlloc(cls) ?? 0;
      allocTotal += a;
      const inClass = result.holdings.filter((h) => h.assetClass === cls);
      // A sleeve with no allocation and nothing in it isn't holding any cash.
      if (a <= 0 && inClass.length === 0) continue;
      const amount = (1 - inClass.reduce((t, h) => t + h.weightInClass, 0)) * a;
      if (!sameAtDisplay(amount, 0)) bySleeve.push({ cls, amount });
      freed += amount;
    }
    const book = 1 - allocTotal;
    return { freed, book, total: freed + book, bySleeve };
  }, [result.holdings, profileAlloc]);

  // ── Scenario image (PNG) — same renderer as the Positioning tab's export,
  // relabelled Before / Scenario / Change. Uses the same apportioned display
  // weights as the tables below, so the image and the screen never disagree.
  // Read-only: renders on a canvas and hands the file to the browser.
  const [imageBusy, setImageBusy] = useState(false);
  const [imageNote, setImageNote] = useState("");
  const buildImage = (): PositioningSnapshot => {
    const classes = (["equity", "fixedIncome", "alternative"] as PimAssetClass[]).map((ac) => {
      const rows = rowsByClass[ac];
      const allocTo = profileAlloc(ac) ?? 0;
      const allocFrom = compareAlloc(ac);
      const prefer = rows.map((r) => r.changed);
      const from = apportionColumn(
        rows.map((r) => (r.from == null ? null : r.from * allocFrom)),
        rows.reduce((t, r) => t + (r.from ?? 0), 0) * allocFrom,
        { prefer },
      );
      const to = apportionColumn(
        rows.map((r) => (r.to == null ? null : r.to * allocTo)),
        rows.reduce((t, r) => t + (r.to ?? 0), 0) * allocTo,
        { prefer },
      );
      return {
        key: ac,
        label: ASSET_CLASS_LABELS[ac],
        rows: rows
          .map((r, i) => ({
            ticker: displayTicker(r.symbol),
            name: r.to == null ? `${r.name} · sold` : r.from == null ? `${r.name} · new` : r.name,
            currency: r.currency,
            model: from.values[i] as number | null, // left column: Before
            live: to.values[i] as number | null, // right column: Scenario
          }))
          .sort((a, b) => (b.live ?? -1) - (a.live ?? -1) || (b.model ?? 0) - (a.model ?? 0)),
      };
    });
    const beforeCash =
      1 - compareAlloc("equity") - compareAlloc("fixedIncome") - compareAlloc("alternative");
    const showCash = !sameAtDisplay(beforeCash, 0) || !sameAtDisplay(cashToPlace.total, 0);
    const startLabel = fromVersion
      ? `past model ${versions.find((v) => v.id === fromVersion)?.at.slice(0, 10) ?? ""}`.trim()
      : basis === "actual" && hasActuals
        ? "today's book"
        : "the model as written";
    return {
      title: `${group?.name ?? "Model"} · ${PROFILE_LABELS[profile] ?? profile} — ${name.trim() || "Scenario"}`,
      subtitle: `Started from ${startLabel} · compared with ${compareLabel.toLowerCase()} · ${actions.length} change${actions.length === 1 ? "" : "s"}, ${pct(turnover)} of the portfolio traded`,
      asOf: new Date(),
      classes,
      cash: showCash ? { model: Math.max(0, beforeCash), live: cashToPlace.total } : null,
      labels: { model: "Before", live: "Scenario", diff: "Change", missingAsZero: true, colourEveryChange: true },
      footnote: "Weights are % of total portfolio. A scenario preview — not the live model. Cash = unallocated (to place).",
    };
  };
  const imageFileName = () => {
    const d = new Date();
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const slug = `${group?.name || "model"}-${profile}-${name.trim() || "scenario"}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    return `scenario-${slug}-${ymd}.png`;
  };
  const saveImage = async () => {
    setImageBusy(true);
    setImageNote("");
    try {
      const blob = await renderPositioningPng(buildImage());
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = imageFileName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setImageNote("Image saved");
    } catch (e) {
      setImageNote(`Image failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImageBusy(false);
    }
  };
  const copyImage = async () => {
    setImageBusy(true);
    setImageNote("");
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("this browser can't copy images — use Save image instead");
      }
      // Blob passed as a promise so Safari keeps the click's user activation.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": renderPositioningPng(buildImage()) })]);
      setImageNote("Image copied — paste into an email or chat");
    } catch (e) {
      setImageNote(`Copy failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImageBusy(false);
    }
  };
  useEffect(() => {
    if (!imageNote) return;
    const t = setTimeout(() => setImageNote(""), 5000);
    return () => clearTimeout(t);
  }, [imageNote]);

  // ── Action builder ───────────────────────────────────────────────────────
  // Two modes. "Fund" is first and default because it is the change actually
  // being made most of the time — trim one position, buy another with the
  // proceeds — and expressing that as two separate edits is what made the
  // panel confusing: you had to work out the freed weight yourself and hope
  // the residual policy didn't move the rest of the sleeve behind your back.
  const [mode, setMode] = useState<"fund" | "single">("fund");
  const [fundFrom, setFundFrom] = useState("");
  const [fundTo, setFundTo] = useState("");
  const [fundAmount, setFundAmount] = useState("");
  const [fundAll, setFundAll] = useState(false);
  /** Asset class for the bought position. "" = inherit the source's class.
   *  Explicit because inheriting silently misfiles a fund — an alt bought with
   *  bond proceeds is not a bond. */
  const [fundToClass, setFundToClass] = useState<PimAssetClass | "">("");
  /** Currency of the bought position. The symbol heuristic (.TO/-T → CAD)
   *  can't read a Fundserv code like LDM301, so it is asked for, not guessed. */
  const [fundToCcy, setFundToCcy] = useState<"CAD" | "USD">("CAD");

  const [newKind, setNewKind] = useState<ScenarioAction["kind"]>("setWeight");
  const [newSymbol, setNewSymbol] = useState("");
  const [newValue, setNewValue] = useState("");
  const [newClass, setNewClass] = useState<PimAssetClass>("equity");

  /**
   * What the holding is ACTUALLY worth in the book today — live class weight
   * scaled by the LIVE class allocation.
   *
   * Deliberately not scaled by the scenario's allocation. A trim is a real
   * trade against a real position: if the sleeve is sitting at 25.51% but the
   * scenario is exploring a hypothetical 25.00%, the amount you can sell is
   * still governed by what you own, not by the hypothesis. Prefilling the
   * hypothetical figure made the builder open on a number that matched no
   * holding statement anywhere.
   */
  const ownedPortfolioWeight = useCallback(
    (symbol: string) => {
      const h = baseHoldings.find((x) => x.symbol === symbol);
      if (!h) return null;
      const wClass = actualWeights[symbol] ?? seededWeights[symbol.toUpperCase()] ?? h.weightInClass;
      const alloc =
        (actualClassAlloc
          ? h.assetClass === "equity"
            ? actualClassAlloc.equity
            : h.assetClass === "fixedIncome"
              ? actualClassAlloc.fixedIncome
              : actualClassAlloc.alternative
          : startAlloc[h.assetClass]) ?? 0;
      return wClass * alloc;
    },
    [baseHoldings, actualWeights, seededWeights, actualClassAlloc, startAlloc],
  );

  const addFund = () => {
    const from = fundFrom.trim().toUpperCase();
    const to = fundTo.trim().toUpperCase();
    const num = parseFloat(fundAmount);
    if (!from || !to) return;
    if (!fundAll && !isFinite(num)) return;
    const srcClass = baseHoldings.find((h) => h.symbol.toUpperCase() === from)?.assetClass;
    setActions((prev) => [
      ...prev,
      {
        kind: "fund",
        from,
        to,
        // fraction stays as the fallback shape; the TARGET is what the PM
        // actually typed, and what a saved scenario replays from.
        fraction: fundAll ? 1 : 0,
        sourceTarget: fundAll ? 0 : num / 100,
        toAssetClass: (fundToClass || srcClass || "equity") as PimAssetClass,
        toCurrency: fundToCcy,
      },
    ]);
    setFundFrom("");
    setFundTo("");
    setFundAmount("");
    setFundAll(false);
    setFundToClass("");
    setFundToCcy("CAD");
  };

  const addAction = () => {
    const sym = newSymbol.trim().toUpperCase();
    if (!sym) return;
    const num = parseFloat(newValue);
    let a: ScenarioAction | null = null;
    if (newKind === "drop") a = { kind: "drop", symbol: sym };
    else if (newKind === "setWeight" && isFinite(num))
      // Portfolio weight, matching what the tables show and what the fund
      // builder collects — a "% of class" field here was the last place the
      // panel asked for a number in different units from the ones it prints.
      a = { kind: "setWeight", symbol: sym, weight: num / 100, ofPortfolio: true };
    else if (newKind === "add") {
      // Portfolio weight, converted against the class it is going into, so
      // every field in the panel now speaks the same units.
      const alloc = startAlloc[newClass] ?? 0;
      a = {
        kind: "add",
        symbol: sym,
        assetClass: newClass,
        weight: isFinite(num) && alloc > 0 ? num / 100 / alloc : undefined,
      };
    }
    if (!a) return;
    setActions((prev) => [...prev, a!]);
    setNewSymbol("");
    setNewValue("");
  };

  const resetDraft = () => {
    setDraftId(null);
    setName("");
    setActions([]);
    setBasis("actual");
    setResidual("core");
    setResidualTargets([]);
    setHoldCash(false);
    setBucketsOn(false);
    setBuckets(DEFAULT_BUCKETS);
    setBucketAssign({});
    setBucketDraft({});
    setCcySplit({});
    setCcyDraft({});
    setFromVersion(null);
    setAllocOverride(false);
    setPinned([]);
    setRowDraft({});
    setCustomAlloc(null);
    setAllocDraft({});
    setFundFrom("");
    setFundTo("");
    setFundAmount("");
    setFundAll(false);
  };

  const save = async () => {
    if (!name.trim() || !group) return;
    setSaving(true);
    try {
      const res = await fetch("/api/kv/model-scenarios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: draftId,
          name: name.trim(),
          groupId: group.id,
          profile,
          actions,
          basis,
          residual,
          residualTargets,
          holdCash,
          equityBuckets: { enabled: bucketsOn, buckets, assign: bucketAssign },
          currencySplit: ccySplit,
          fromVersion,
          allocOverride,
          customAlloc,
          pinnedSymbols: pinned,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setDraftId(data.scenario?.id ?? null);
        await loadSaved();
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    await fetch(`/api/kv/model-scenarios?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (draftId === id) resetDraft();
    if (compareId === id) setCompareId("current");
    await loadSaved();
  };

  const load = (s: SavedScenario) => {
    setDraftId(s.id);
    setName(s.name);
    setActions(s.actions ?? []);
    setBasis(s.basis ?? "actual");
    setResidual(s.residual ?? "core");
    setResidualTargets(s.residualTargets ?? []);
    setHoldCash(s.holdCash ?? false);
    setBucketsOn(s.equityBuckets?.enabled ?? false);
    setBuckets(s.equityBuckets?.buckets?.length ? s.equityBuckets.buckets : DEFAULT_BUCKETS);
    setBucketAssign(s.equityBuckets?.assign ?? {});
    setBucketDraft({});
    setCcySplit(s.currencySplit ?? {});
    setCcyDraft({});
    setFromVersion(s.fromVersion ?? null);
    setAllocOverride(s.allocOverride ?? false);
    setPinned(s.pinnedSymbols ?? []);
    setCustomAlloc(s.customAlloc ?? null);
  };

  const groupScenarios = saved.filter((s) => s.groupId === group?.id);
  const warnings = result.diagnostics.flatMap((d) => d.warnings);

  if (!group) return null;

  return (
    <div className={alwaysOpen ? "" : "mt-6 rounded-card border border-line bg-surface"}>
      {!alwaysOpen && (
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-4 py-3 text-left"
      >
        <div>
          <div className="text-sm font-semibold text-ink">Scenarios</div>
          <div className="text-xs text-ink-3">
            Preview model changes — nothing here writes to the live model
            {groupScenarios.length > 0 && ` · ${groupScenarios.length} saved`}
          </div>
        </div>
        <span className="text-xs text-ink-3">{open ? "Hide" : "Show"}</span>
      </button>
      )}

      {(open || alwaysOpen) && (
        <div className={alwaysOpen ? "" : "border-t border-line-soft px-4 py-4"}>
          {/* Sticky cash bar — the mode switch and the running balance stay in
              view while scrolling the sleeves, so placing freed cash never
              means scrolling back up to see what is left. Sticks to the
              Models-page subwindow's scroll area; -top-3.5 cancels that
              area's p-3.5 so rows can't show through above the bar. */}
          <div className={`sticky ${alwaysOpen ? "-top-3.5" : "top-0"} z-20 mb-4 flex flex-col gap-2 rounded border border-accent-border bg-accent-soft px-3 py-2 text-xs shadow-[var(--shadow-pop)] sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4`}>
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-ink-3">Freed cash</span>
              <div className="flex gap-1">
                {([
                  [false, "Reinvest automatically"],
                  [true, "Hold as cash"],
                ] as const).map(([v, label]) => (
                  <button
                    key={label}
                    onClick={() => setHoldCash(v)}
                    title={
                      v
                        ? "Removing or trimming a holding leaves the money as cash — place it yourself"
                        : "Removing or trimming a holding reinvests the money under the residual rule"
                    }
                    className={`rounded px-2.5 py-1 font-medium ${
                      holdCash === v ? "bg-accent !text-white" : "border border-line text-ink-3 hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-ink-3">{cashToPlace.total < 0 && !sameAtDisplay(cashToPlace.total, 0) ? "Over-allocated by" : "Cash to place"}</span>
              <span
                className={`font-mono text-sm font-bold ${
                  sameAtDisplay(cashToPlace.total, 0)
                    ? "text-ink-3"
                    : cashToPlace.total < 0
                      ? "text-neg"
                      : "text-pos"
                }`}
              >
                {pct(Math.abs(cashToPlace.total))}
              </span>
              {cashToPlace.bySleeve.map((b) => (
                <span key={b.cls} className="whitespace-nowrap text-ink-3">
                  {ASSET_CLASS_LABELS[b.cls]}{" "}
                  <span className={`font-mono ${b.amount < 0 ? "text-neg" : "text-ink"}`}>
                    {b.amount < 0 ? "−" : ""}
                    {pct(Math.abs(b.amount))}
                  </span>
                </span>
              ))}
              {!sameAtDisplay(cashToPlace.book, 0) && (
                <span className="whitespace-nowrap text-ink-3">
                  {cashToPlace.bySleeve.length > 0 ? "+ " : ""}cash already in the mix{" "}
                  <span className={`font-mono ${cashToPlace.book < 0 ? "text-neg" : "text-ink"}`}>
                    {cashToPlace.book < 0 ? "−" : ""}
                    {pct(Math.abs(cashToPlace.book))}
                  </span>
                </span>
              )}
            </div>
            {actions.length > 0 && (
              <span className="text-ink-faint sm:ml-auto">
                {actions.length} change{actions.length === 1 ? "" : "s"} · {pct(turnover)} traded
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <button
                onClick={saveImage}
                disabled={imageBusy}
                title="Download the scenario as a PNG — Before / Scenario / Change for every holding"
                className="rounded border border-line bg-surface px-2 py-1 font-medium text-ink-2 hover:text-ink disabled:opacity-40"
              >
                Save image
              </button>
              <button
                onClick={copyImage}
                disabled={imageBusy}
                title="Copy the scenario image to the clipboard"
                className="rounded border border-line bg-surface px-2 py-1 font-medium text-ink-2 hover:text-ink disabled:opacity-40"
              >
                Copy image
              </button>
              {imageNote && (
                <span role="status" className={imageNote.includes("failed") ? "text-neg" : "text-ink-3"}>
                  {imageNote}
                </span>
              )}
            </span>
            {/* Saved scenarios, reachable without scrolling to the list at
                the bottom. Loading one makes it the draft; "Update" at the
                bottom then saves the edits back over it. */}
            <span className={`flex items-center gap-2 ${actions.length > 0 ? "" : "sm:ml-auto"}`}>
              {draftId && (
                <span className="text-ink-3">
                  Editing <span className="font-medium text-ink">{name || "saved scenario"}</span>
                </span>
              )}
              <select
                value=""
                onChange={(e) => {
                  const s = groupScenarios.find((x) => x.id === e.target.value);
                  if (s) load(s);
                }}
                className="rounded border border-line bg-surface-2 px-2 py-1 text-ink"
              >
                <option value="">
                  {groupScenarios.length ? `Open a saved scenario (${groupScenarios.length})…` : "No saved scenarios yet"}
                </option>
                {groupScenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — {new Date(s.updatedAt).toLocaleDateString()}
                  </option>
                ))}
              </select>
            </span>
          </div>

          {/* Basis + residual */}
          {/* Each label + control stays glued together while the ROW wraps, so
              on a phone the settings read as a stacked list rather than a
              jumble of half-sentences. */}
          <div className="mb-4 flex flex-col gap-3 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
            <div className="flex items-center gap-2 min-w-0">
              <span className="shrink-0 text-ink-3">Start from</span>
              <select
                value={fromVersion ? `v:${fromVersion}` : basis}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith("v:")) {
                    // A past model is a set of TARGETS — there is no book
                    // behind it to take actual weights from.
                    setFromVersion(v.slice(2));
                    setBasis("model");
                  } else {
                    setFromVersion(null);
                    setBasis(v as WeightBasis);
                  }
                }}
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
              >
                <option value="actual">Today&apos;s book — actual weights and splits</option>
                <option value="model">The model as written — target weights and splits</option>
                <optgroup label={versions.length ? "Past models (before each Review commit / restore)" : "Past models — none saved yet"}>
                  {versions.map((v) => (
                    <option key={v.id} value={`v:${v.id}`}>
                      {new Date(v.at).toLocaleDateString()} — {v.note || v.source}
                    </option>
                  ))}
                </optgroup>
              </select>
              {fromVersion && !versionGroup && (
                <span className={versionError ? "text-neg" : "text-ink-3"}>
                  {versionError
                    ? `couldn't load that version (${versionError}) — showing the live model`
                    : versionData[fromVersion]
                      ? "this group isn't in that version — showing the live model"
                      : "loading…"}
                </span>
              )}
              {basis === "actual" && !fromVersion && !hasActuals && (
                <span className="text-warn">
                  {pricesLoading ? "loading prices…" : "no positions priced — using model weights"}
                </span>
              )}
            </div>
            {allocOverride && customAlloc && (() => {
            const total = customAlloc.equity + customAlloc.fixedIncome + customAlloc.alternative + customAlloc.cash;
            const off = !sameAtDisplay(total, 1);
            // Compared against where the mix STARTS, so each delta reads as
            // "this is the shift I am proposing", not "vs the profile".
            const startCash = Math.max(0, 1 - basisAlloc.equity - basisAlloc.fixedIncome - basisAlloc.alternative);
            const targetOf = (k: keyof typeof customAlloc) =>
              k === "equity"
                ? basisAlloc.equity
                : k === "fixedIncome"
                  ? basisAlloc.fixedIncome
                  : k === "alternative"
                    ? basisAlloc.alternative
                    : startCash;
            return (
              <div className="mb-3 grid grid-cols-1 gap-2 rounded border border-accent-border bg-accent-soft px-3 py-2 text-xs sm:flex sm:flex-wrap sm:items-center sm:gap-3">
                <span className="font-medium text-ink">Hypothetical splits</span>
                {(["equity", "fixedIncome", "alternative", "cash"] as const).map((k) => {
                  const tgt = targetOf(k) ?? 0;
                  const cur = customAlloc[k];
                  const moved = !sameAtDisplay(cur, tgt);
                  return (
                    <label key={k} className="flex items-center gap-1.5">
                      <span className="text-ink-3">
                        {k === "cash" ? "Cash" : ASSET_CLASS_LABELS[k as PimAssetClass]}
                      </span>
                      <input
                        inputMode="decimal"
                        value={allocDraft[k] ?? (cur * 100).toFixed(2)}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setAllocDraft((d) => ({ ...d, [k]: raw }));
                          // An empty or half-typed box ("", "2.", "-") holds
                          // its last committed value rather than snapping the
                          // model to 0 mid-keystroke.
                          const v = parseFloat(raw);
                          if (Number.isFinite(v)) setCustomAlloc({ ...customAlloc, [k]: v / 100 });
                        }}
                        onBlur={() =>
                          setAllocDraft((d) => ({ ...d, [k]: (customAlloc[k] * 100).toFixed(2) }))
                        }
                        className="w-16 rounded border border-line bg-surface px-1.5 py-0.5 text-right font-mono text-ink"
                      />
                      <span className="text-ink-3">%</span>
                      {moved && (
                        <span className={`font-mono ${cur > tgt ? "text-pos" : "text-neg"}`}>
                          {cur > tgt ? "+" : ""}
                          {fmtPct2(cur - tgt)}
                        </span>
                      )}
                    </label>
                  );
                })}
                <span className={off ? "font-semibold text-neg" : "text-ink-3"}>
                  Total {fmtPct2(total)}
                  {off && " — must be 100.00%"}
                </span>
                <button
                  onClick={() => {
                    const src = {
                      ...basisAlloc,
                      cash: Math.max(0, 1 - basisAlloc.equity - basisAlloc.fixedIncome - basisAlloc.alternative),
                    };
                    setCustomAlloc(src);
                    setAllocDraft({
                      equity: (src.equity * 100).toFixed(2),
                      fixedIncome: (src.fixedIncome * 100).toFixed(2),
                      alternative: (src.alternative * 100).toFixed(2),
                      cash: (src.cash * 100).toFixed(2),
                    });
                  }}
                  className="rounded border border-line bg-surface px-2 py-0.5 text-ink-3 hover:text-ink"
                >
                  Reset
                </button>
              </div>
            );
          })()}

          {/* One control, not two: "Start from" already fixed the splits, so
              this is purely "and move the asset mix to something else". */}
            <div className="flex items-center gap-2 min-w-0">
              <label className="inline-flex items-center gap-1.5 text-ink-3">
                <input
                  type="checkbox"
                  checked={allocOverride}
                  onChange={(e) => {
                    const on = e.target.checked;
                    if (on && !customAlloc) {
                      const seed = {
                        ...basisAlloc,
                        cash: Math.max(0, 1 - basisAlloc.equity - basisAlloc.fixedIncome - basisAlloc.alternative),
                      };
                      setCustomAlloc(seed);
                      setAllocDraft({
                        equity: (seed.equity * 100).toFixed(2),
                        fixedIncome: (seed.fixedIncome * 100).toFixed(2),
                        alternative: (seed.alternative * 100).toFixed(2),
                        cash: (seed.cash * 100).toFixed(2),
                      });
                    }
                    setAllocOverride(on);
                  }}
                />
                Shift the asset mix
              </label>
            </div>

            {/* Hidden by default, but never hidden while a NON-default rule is
                in force — a rule you can't see is a rule you'll forget. */}
            <div className={`flex items-center gap-2 ${!holdCash && (showAdvanced || residual !== "core") ? "" : "hidden"}`}>
              <span className="text-ink-3">Freed weight goes to</span>
              <select
                value={residual}
                onChange={(e) => setResidual(e.target.value as ResidualPolicy)}
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
              >
                <option value="core">Core ETFs</option>
                <option value="proportional">All untouched holdings</option>
                <option value="named">Specific holdings (split evenly)</option>
              </select>
            </div>
            {residual === "named" && !holdCash && (
              <div className="flex items-center gap-2">
                <select
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v && !residualTargets.includes(v)) setResidualTargets((p) => [...p, v]);
                  }}
                  className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
                >
                  <option value="">Add a holding…</option>
                  {baseHoldings
                    .filter((h) => !residualTargets.includes(h.symbol))
                    .map((h) => (
                      <option key={h.symbol} value={h.symbol}>
                        {displayTicker(h.symbol)} — {h.name}
                      </option>
                    ))}
                </select>
                {residualTargets.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-2 py-1 text-ink"
                  >
                    {t}
                    <button
                      onClick={() => setResidualTargets((p) => p.filter((x) => x !== t))}
                      className="text-ink-faint hover:text-ink"
                    >
                      ×
                    </button>
                  </span>
                ))}
                {residualTargets.length > 1 && (
                  <span className="text-ink-faint">
                    {(100 / residualTargets.length).toFixed(0)}% each
                  </span>
                )}
                {residualTargets.length === 0 && (
                  <span className="text-warn">pick at least one holding to absorb</span>
                )}
              </div>
            )}
            <button
              onClick={() => setActions([])}
              className="rounded border border-line px-2 py-1 text-ink-3 hover:text-ink"
            >
              Clear changes
            </button>
            <button
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-ink-faint hover:text-ink"
            >
              {showAdvanced ? "Fewer options" : "More options"}
            </button>
          </div>

          {/* Action builder */}
          <div className="mb-3 flex gap-1 text-xs">
            <button
              onClick={() => setMode("fund")}
              className={`rounded px-3 py-1 font-medium ${
                mode === "fund" ? "bg-accent !text-white" : "border border-line text-ink-3 hover:text-ink"
              }`}
            >
              Trim one to fund another
            </button>
            <button
              onClick={() => setMode("single")}
              className={`rounded px-3 py-1 font-medium ${
                mode === "single" ? "bg-accent !text-white" : "border border-line text-ink-3 hover:text-ink"
              }`}
            >
              Single change
            </button>
          </div>

          {mode === "fund" ? (
            <div className="mb-3 flex flex-col gap-2 text-xs sm:flex-row sm:flex-wrap sm:items-center">
              <span className="text-ink-3">Take</span>
              <select
                value={fundFrom}
                onChange={(e) => {
                  const sym = e.target.value;
                  setFundFrom(sym);
                  // Prefill with today's weight so the PM edits a real number
                  // instead of working out what to type from scratch.
                  const cur = ownedPortfolioWeight(sym);
                  setFundAmount(cur != null ? (cur * 100).toFixed(2) : "");
                  setFundAll(false);
                }}
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
              >
                <option value="">Choose a holding…</option>
                {baseHoldings.map((h) => (
                  <option key={h.symbol} value={h.symbol}>
                    {displayTicker(h.symbol)} — {h.name}
                  </option>
                ))}
              </select>
              <span className="text-ink-3">down to</span>
              <input
                inputMode="decimal"
                value={fundAll ? "0.00" : fundAmount}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addFund();
                }}
                onChange={(e) => {
                  setFundAmount(e.target.value);
                  setFundAll(false);
                }}
                placeholder="0.00"
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-right font-mono text-ink sm:w-20"
              />
              <span className="text-ink-3">% of portfolio</span>
              <button
                onClick={() => {
                  setFundAll(true);
                  setFundAmount("0.00");
                }}
                className="rounded border border-line px-2 py-1 text-ink-3 hover:text-ink"
              >
                Sell all
              </button>
              <span className="text-ink-3">and buy</span>
              <input
                list="scenario-symbols"
                value={fundTo}
                onChange={(e) => setFundTo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addFund();
                }}
                placeholder="Symbol"
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-32"
              />
              <span className="text-ink-3">as</span>
              <select
                value={fundToClass}
                onChange={(e) => setFundToClass(e.target.value as PimAssetClass | "")}
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
              >
                <option value="">
                  same class as source
                  {fundFrom
                    ? ` (${ASSET_CLASS_LABELS[baseHoldings.find((h) => h.symbol === fundFrom)?.assetClass ?? "equity"]})`
                    : ""}
                </option>
                <option value="equity">Equities</option>
                <option value="fixedIncome">Fixed Income</option>
                <option value="alternative">Alternatives</option>
              </select>
              <select
                value={fundToCcy}
                onChange={(e) => setFundToCcy(e.target.value as "CAD" | "USD")}
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
              >
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
              </select>
              <button
                onClick={addFund}
                disabled={!fundFrom || !fundTo || (!fundAll && !fundAmount)}
                className="rounded bg-accent px-3 py-1 font-medium !text-white disabled:opacity-40"
              >
                Add change
              </button>
              {fundFrom && (() => {
                const cur = ownedPortfolioWeight(fundFrom);
                if (cur == null) return null;
                const tgt = fundAll ? 0 : parseFloat(fundAmount) / 100;
                if (!isFinite(tgt)) return <span className="text-ink-faint">own {pct(cur)} today</span>;
                const freed = cur - tgt;
                if (freed < -1e-9)
                  return (
                    <span className="text-warn">
                      own {pct(cur)} today — a target above that is a BUY, not a trim
                    </span>
                  );
                return (
                  <span className="text-ink-faint">
                    own {pct(cur)} today — frees {pct(freed)}
                  </span>
                );
              })()}
            </div>
          ) : (
            <div className="mb-3 flex flex-col gap-2 text-xs sm:flex-row sm:flex-wrap sm:items-end">
              <select
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as ScenarioAction["kind"])}
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
              >
                <option value="setWeight">Set weight to</option>
                <option value="drop">Sell all of</option>
                <option value="add">Add new at</option>
              </select>
              <input
                list="scenario-symbols"
                value={newSymbol}
                onChange={(e) => setNewSymbol(e.target.value)}
                placeholder="Symbol"
                className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-28"
              />
              {newKind !== "drop" && (
                <input
                  value={newValue}
                  onChange={(e) => setNewValue(e.target.value)}
                  placeholder="% of portfolio"
                  className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-28"
                />
              )}
              {newKind === "add" && (
                <select
                  value={newClass}
                  onChange={(e) => setNewClass(e.target.value as PimAssetClass)}
                  className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
                >
                  <option value="equity">Equity</option>
                  <option value="fixedIncome">Fixed Income</option>
                  <option value="alternative">Alternatives</option>
                </select>
              )}
              <button onClick={addAction} className="rounded bg-accent px-3 py-1 font-medium !text-white">
                Add change
              </button>
              <span className="text-ink-faint">
                {holdCash
                  ? "Freed weight stays as cash until you place it."
                  : <>Freed weight lands per the &ldquo;{residual === "core" ? "Core ETFs" : residual === "named" ? "Specific holdings" : "All untouched holdings"}&rdquo; rule above.</>}
              </span>
            </div>
          )}
          <datalist id="scenario-symbols">
            {baseHoldings.map((h) => (
              <option key={h.symbol} value={h.symbol}>
                {h.name}
              </option>
            ))}
          </datalist>

          {/* Pending actions */}
          {actions.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {actions.map((a, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-2 rounded border border-accent-border bg-accent-soft px-2 py-1 text-xs text-ink"
                >
                  {a.kind === "drop" && `Sell all ${a.symbol}`}
                  {a.kind === "setWeight" && `${a.symbol} → ${pct(a.weight)}${a.ofPortfolio ? "" : " of class"}`}
                  {a.kind === "trim" && `Trim ${a.symbol} by ${pct(a.fraction)}`}
                  {a.kind === "add" && `Add ${a.symbol}${a.weight != null ? ` at ${pct(a.weight)}` : ""}`}
                  {a.kind === "fund" &&
                    `${
                      a.sourceTarget != null
                        ? a.sourceTarget <= 0
                          ? `Sell all ${a.from}`
                          : `${a.from} → ${pct(a.sourceTarget)}`
                        : a.fraction >= 1
                          ? `Sell all ${a.from}`
                          : `Trim ${a.from} by ${pct(a.fraction)}`
                    }, buy ${a.to}${
                      a.toAssetClass ? ` (${ASSET_CLASS_LABELS[a.toAssetClass]}${a.toCurrency ? `, ${a.toCurrency}` : ""})` : ""
                    }`}
                  {a.kind === "retag" && `Retag ${a.symbol} → ${a.designation}`}
                  <button
                    onClick={() => setActions((prev) => prev.filter((_, j) => j !== i))}
                    className="text-ink-faint hover:text-ink"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {warnings.length > 0 && (
            <div className="mb-4 rounded border border-line bg-surface-2 px-3 py-2 text-xs text-warn">
              {warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          {/* Where the book actually sits vs the profile, so adopting today's
              weights is a decision made with the drift visible rather than an
              invisible side effect of a dropdown. */}
          {actualClassAlloc && group?.profiles?.[profile] && (
            <div className="mb-3 flex flex-col gap-1 rounded border border-line bg-surface-2 px-3 py-2 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">
              <span className="font-medium text-ink-3">Asset class split</span>
              {(["equity", "fixedIncome", "alternative"] as PimAssetClass[]).map((cls) => {
                const w = group.profiles[profile]!;
                const tgt = cls === "equity" ? w.equity : cls === "fixedIncome" ? w.fixedIncome : w.alternatives;
                const act =
                  cls === "equity"
                    ? actualClassAlloc.equity
                    : cls === "fixedIncome"
                      ? actualClassAlloc.fixedIncome
                      : actualClassAlloc.alternative;
                if (tgt === 0 && act === 0) return null;
                const drift = act - tgt;
                return (
                  <span key={cls} className="inline-flex items-center gap-1.5">
                    <span className="text-ink-3">{ASSET_CLASS_LABELS[cls]}</span>
                    <span className="font-mono text-ink">{fmtPct2(act)}</span>
                    <span className="text-ink-faint">vs {fmtPct2(tgt)} tgt</span>
                    {!sameAtDisplay(act, tgt) && (
                      <span className={`font-mono ${drift > 0 ? "text-pos" : "text-neg"}`}>
                        {drift > 0 ? "+" : ""}
                        {fmtPct2(drift)}
                      </span>
                    )}
                  </span>
                );
              })}
              <span className="text-ink-faint">
                {allocOverride
                  ? "using the shifted mix"
                  : basis === "actual"
                    ? "using today's splits"
                    : "using profile targets"}
              </span>
            </div>
          )}

          {/* Comparison */}
          <div className="mb-2 flex flex-col gap-2 text-xs sm:flex-row sm:items-center">
            <span className="shrink-0 text-ink-3">Compare against</span>
            <select
              value={compareId}
              onChange={(e) => setCompareId(e.target.value)}
              className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
            >
              <option value="current">Starting point (no changes)</option>
              <option value="model">Live model targets{fromVersion ? " — what changed since that version" : " — shows the rebase too"}</option>
              {groupScenarios
                .filter((s) => s.id !== draftId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </div>

          {actions.length > 0 && (
            <div className="mb-2 text-xs text-ink-3">
              {actions.length} change{actions.length === 1 ? "" : "s"} ·{" "}
              <span className="font-mono font-semibold text-ink">{pct(turnover)}</span> of the
              portfolio traded
            </div>
          )}

          {deltas.length === 0 && actions.length === 0 && !allocOverride && (
            <div className="mb-2 text-center text-xs text-ink-3">
              This is the model as it stands — edit a weight, pin a row, or add a holding below.
            </div>
          )}
          <div className="flex flex-col gap-4">
              {(["fixedIncome", "equity", "alternative"] as PimAssetClass[]).map((ac) => {
                const rows = rowsByClass[ac];
                if (!rows.length) return null;
                const colors = ASSET_CLASS_COLORS[ac];
                // The sleeve's share of the portfolio BEFORE and AFTER. A
                // cross-class buy shrinks one and grows the other, so the two
                // sides of the table are scaled by different allocations.
                const allocTo = profileAlloc(ac) ?? 0;
                // Fixed reference — see compareAlloc. Never the edited mix.
                const allocFrom = compareAlloc(ac);
                // Apportion to the column's OWN total, never to a forced 100%.
                // Forcing it scaled an unnormalised sleeve up to look correct —
                // the engine reported "left unnormalised at 92.96%" while the
                // table showed 100.00% and per-holding weights that were pure
                // fabrication. If a sleeve doesn't add up, that has to be
                // visible, because these numbers get typed into the model.
                // PRIMARY COLUMNS ARE % OF PORTFOLIO — the same number the
                // model's Target Wt column shows, so the two tables can be read
                // against each other. Leading with % of class was actively
                // misleading: when a sleeve shrinks, every survivor's share OF
                // THAT SLEEVE rises, so an untouched holding appeared to have
                // been bought (JBND "+3.85%") when its portfolio weight had not
                // moved at all.
                const rawFrom = rows.reduce((t, r) => t + (r.from ?? 0), 0);
                const rawTo = rows.reduce((t, r) => t + (r.to ?? 0), 0);
                // The odd hundredth goes to a row the scenario actually
                // changed, so an untouched holding never shows a phantom
                // ±0.01% purely because the column had to tie.
                const preferChanged = rows.map((r) => r.changed);
                const dFromP = apportionColumn(
                  rows.map((r) => (r.from == null ? null : r.from * allocFrom)),
                  rawFrom * allocFrom,
                  { prefer: preferChanged },
                );
                const dToP = apportionColumn(
                  rows.map((r) => (r.to == null ? null : r.to * allocTo)),
                  rawTo * allocTo,
                  { prefer: preferChanged },
                );
                // Class-space figures are kept as a secondary column and as the
                // internal check that the sleeve still adds to 100% of itself.
                const dToClass = apportionColumn(rows.map((r) => r.to));

                // ── CAD / USD model weights ──────────────────────────────
                // What the sleeve looks like to a CAD-only book and a USD-only
                // book once the scenario is applied. Each currency is
                // normalised to its OWN share of the class and scaled by the
                // class allocation — the same symmetric formula the Models tab
                // uses for fixed income, alternatives, and equity under the
                // Alpha/Core profiles.
                //
                // NOT the 2x-Core rule the Models tab applies to equity under
                // the standard profiles: that one is a property of the live
                // rebalance, and reproducing it here from a scenario's
                // hypothetical weights would be a second implementation of
                // load-bearing math that could drift from the first. Read
                // these as "share of this currency's sleeve", which is what
                // they are.
                const ccyTotal = (ccy: "CAD" | "USD") =>
                  rows.reduce((t, r) => t + (r.currency === ccy ? r.to ?? 0 : 0), 0);
                const cadTotal = ccyTotal("CAD");
                const usdTotal = ccyTotal("USD");
                const ccyWeight = (r: (typeof rows)[number], ccy: "CAD" | "USD") => {
                  if (r.currency !== ccy || r.to == null) return null;
                  const t = ccy === "CAD" ? cadTotal : usdTotal;
                  return t > 0 ? (r.to / t) * allocTo : null;
                };
                const dCad = apportionColumn(
                  rows.map((r) => ccyWeight(r, "CAD")),
                  cadTotal > 0 ? allocTo : 0,
                );
                const dUsd = apportionColumn(
                  rows.map((r) => ccyWeight(r, "USD")),
                  usdTotal > 0 ? allocTo : 0,
                );
                // Each currency column is normalised WITHIN its own currency,
                // so both always total the allocation and neither can ever
                // reveal a shortfall. The gap lives in CLASS space — what the
                // two currencies actually add up to before normalisation — so
                // the indicator is computed there and shown separately.
                const cadOfClass = cadTotal;
                const usdOfClass = usdTotal;
                const classGap = 1 - (cadOfClass + usdOfClass);
                const balanced = sameAtDisplay(dToClass.total, 1);
                const allocMoved = !sameAtDisplay(allocFrom, allocTo);
                const changed = rows.filter((r) => r.changed).length;

                return (
                  <div key={ac} className="overflow-hidden rounded-card border border-line bg-surface">
                    <div className={`${colors.header} flex items-center justify-between px-5 py-3`}>
                      <h3 className="text-sm font-bold">
                        {ASSET_CLASS_LABELS[ac]}
                        <span className="ml-2 text-xs font-normal opacity-70">
                          ({rows.filter((r) => r.to != null).length} holdings
                          {changed > 0 && `, ${changed} changed`})
                        </span>
                      </h3>
                      <span className="flex items-center gap-1 text-xs">
                        {/* EDITABLE: type a sleeve's share of the portfolio to
                            move money between asset classes. Editing weights
                            inside a sleeve can never do this — each class
                            normalises to 100% of itself, so the only way to
                            take money out of bonds and put it into alts is to
                            change what each sleeve is worth. */}
                        <input
                          inputMode="decimal"
                          value={
                            allocDraft[`cls:${ac}`] ??
                            ((profileAlloc(ac) ?? 0) * 100).toFixed(2)
                          }
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setAllocDraft((d) => ({ ...d, [`cls:${ac}`]: raw }));
                            const v = parseFloat(raw);
                            if (!Number.isFinite(v) || v < 0) return;
                            const seed =
                              customAlloc ?? {
                                ...basisAlloc,
                                cash: Math.max(0, 1 - basisAlloc.equity - basisAlloc.fixedIncome - basisAlloc.alternative),
                              };
                            const key = ac === "alternative" ? "alternative" : ac;
                            setCustomAlloc({ ...seed, [key]: v / 100 });
                            setAllocOverride(true);
                          }}
                          onBlur={() =>
                            setAllocDraft((d) => {
                              const { [`cls:${ac}`]: _drop, ...rest } = d;
                              void _drop;
                              return rest;
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                          }}
                          title="The sleeve's share of the portfolio — edit to move money between asset classes"
                          className="w-16 rounded border border-transparent bg-transparent px-1 py-0.5 text-right font-mono font-semibold hover:border-current/30 focus:border-current/60 focus:bg-surface/70"
                        />
                        <span>% of portfolio</span>
                        {allocMoved && (
                          <span className="ml-1 opacity-70">(was {pct(dFromP.total)})</span>
                        )}
                        {!balanced && (
                          <span className="ml-2 inline-flex flex-wrap items-center gap-1 font-semibold text-neg">
                            {/* Portfolio terms, like the label beside it and
                                the sticky cash bar — a % of the sleeve here
                                read as a different amount of cash. */}
                            {dToClass.total < 1
                              ? `${pct((1 - dToClass.total) * allocTo)} still to allocate`
                              : `${pct((dToClass.total - 1) * allocTo)} over-allocated`}
                            {/* The shortfall does not have to stay in the
                                sleeve it came from — freeing bonds in order to
                                hold more alternatives is an ordinary decision,
                                and since class weights are always 100% of their
                                own class, it is an allocation move. */}
                            {!holdCash && (
                            <select
                              value={spillTarget(ac)}
                              onChange={(e) => setSpill(ac, e.target.value as PimAssetClass | "")}
                              className="rounded border border-current/40 bg-surface/80 px-1 py-0.5 text-xs font-normal text-ink"
                            >
                              <option value="">— keep in this sleeve</option>
                              {(["equity", "fixedIncome", "alternative"] as PimAssetClass[])
                                .filter((c) => c !== ac)
                                .map((c) => (
                                  <option key={c} value={c}>
                                    → move to {ASSET_CLASS_LABELS[c]}
                                  </option>
                                ))}
                            </select>
                            )}
                          </span>
                        )}
                        {balanced && spillTarget(ac) && (
                          <span className="ml-2 font-normal opacity-70">
                            spilling to {ASSET_CLASS_LABELS[spillTarget(ac) as PimAssetClass]}
                            <button
                              onClick={() => setSpill(ac, "")}
                              className="ml-1 underline"
                            >
                              undo
                            </button>
                          </span>
                        )}
                      </span>
                    </div>
                    {/* Live currency split. Not derived from the CAD/USD
                        columns above — those normalise within a currency and
                        would always read 100%. This is the raw class-space
                        split, which is where an unallocated or over-allocated
                        sleeve is actually visible. */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line-soft bg-surface-2 px-5 py-2 text-xs">
                      <span className="text-ink-3">Currency split</span>
                      {/* EDITABLE, and it drives the weights: type the CAD
                          (or USD) share of the sleeve and every holding is
                          rescaled so each currency adds up to it. */}
                      {(() => {
                        const invested = cadOfClass + usdOfClass;
                        const nowCad = invested > 0 ? cadOfClass / invested : 0;
                        const set = ccySplit[ac];
                        const shown = set ?? nowCad;
                        const box = (ccy: "CAD" | "USD") => {
                          const k = `${ac}:${ccy}`;
                          const v = ccy === "CAD" ? shown : 1 - shown;
                          return (
                            <span className="inline-flex items-center gap-1">
                              <input
                                inputMode="decimal"
                                value={ccyDraft[k] ?? (v * 100).toFixed(2)}
                                onFocus={(e) => e.currentTarget.select()}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setCcyDraft({ [k]: raw });
                                  const n = parseFloat(raw);
                                  if (!Number.isFinite(n) || n < 0 || n > 100) return;
                                  setSleeveCad(ac, ccy === "CAD" ? n / 100 : 1 - n / 100);
                                }}
                                onBlur={() => setCcyDraft({})}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") e.currentTarget.blur();
                                }}
                                title={`${ccy} share of this sleeve — edit to set the split; the holdings rescale to match`}
                                className="w-16 rounded border border-line bg-surface px-1.5 py-0.5 text-right font-mono font-semibold text-ink"
                              />
                              <span className="text-ink-3">% {ccy}</span>
                            </span>
                          );
                        };
                        return (
                          <>
                            {box("CAD")}
                            {box("USD")}
                            <span className="text-ink-faint">
                              ≈ {pct(shown * allocTo)} / {pct((1 - shown) * allocTo)} of portfolio
                            </span>
                            {set != null && (
                              <>
                                {!sameAtDisplay(set, nowCad) && (
                                  <span className="text-warn" title="Where the split lands after the scenario's changes">
                                    (now {pct(nowCad)} CAD)
                                  </span>
                                )}
                                <button
                                  onClick={() => clearSleeveCcy(ac)}
                                  title="Stop driving this sleeve's currency mix"
                                  className="text-ink-faint underline hover:text-ink"
                                >
                                  reset
                                </button>
                              </>
                            )}
                          </>
                        );
                      })()}
                      {sameAtDisplay(classGap, 0) ? (
                        <span className="text-ink-faint">fully allocated</span>
                      ) : classGap > 0 ? (
                        <span className="font-semibold text-warn">
                          {pct(classGap)} unallocated
                        </span>
                      ) : (
                        <span className="font-semibold text-neg">
                          {pct(-classGap)} over-allocated
                        </span>
                      )}
                    </div>

                    {/* Equity buckets — Core / Alpha / custom. Off: the split
                        is shown as it falls out of the weights. On: each
                        bucket's share of equities is typed directly and its
                        holdings scale to fit. */}
                    {ac === "equity" && (() => {
                      const targetSum = buckets.reduce((t, b) => t + b.target, 0);
                      return (
                        <div className="flex flex-col gap-2 border-b border-line-soft bg-surface-2 px-5 py-2 text-xs">
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <span className="text-ink-3">Buckets</span>
                            <label className="inline-flex items-center gap-1.5 text-ink-3">
                              <input type="checkbox" checked={bucketsOn} onChange={(e) => toggleBuckets(e.target.checked)} />
                              Set the split
                            </label>
                            {!bucketsOn &&
                              buckets.map((b) => (
                                <span key={b.id}>
                                  <span className="text-ink-3">{b.name} </span>
                                  <span className="font-mono font-semibold text-ink">{pct(bucketShares[b.id] ?? 0)}</span>
                                </span>
                              ))}
                            {!bucketsOn && <span className="text-ink-faint">of equities</span>}
                          </div>
                          {bucketsOn && (
                            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                              {buckets.map((b) => {
                                const now = bucketShares[b.id] ?? 0;
                                const off = !sameAtDisplay(now, b.target);
                                return (
                                  <span key={b.id} className="inline-flex items-center gap-1.5">
                                    <span className="font-medium text-ink">{b.name}</span>
                                    <input
                                      inputMode="decimal"
                                      value={bucketDraft[b.id] ?? (b.target * 100).toFixed(2)}
                                      onFocus={(e) => e.currentTarget.select()}
                                      onChange={(e) => {
                                        const raw = e.target.value;
                                        setBucketDraft((d) => ({ ...d, [b.id]: raw }));
                                        const v = parseFloat(raw);
                                        if (Number.isFinite(v) && v >= 0) setBucketTarget(b.id, v / 100);
                                      }}
                                      onBlur={() =>
                                        setBucketDraft((d) => {
                                          const { [b.id]: _drop, ...rest } = d;
                                          void _drop;
                                          return rest;
                                        })
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") e.currentTarget.blur();
                                      }}
                                      title="Share of the equity sleeve"
                                      className="w-16 rounded border border-line bg-surface px-1.5 py-0.5 text-right font-mono text-ink"
                                    />
                                    <span className="text-ink-3">% of equities</span>
                                    <span className="text-ink-faint">≈ {pct(b.target * allocTo)} of portfolio</span>
                                    {off && (
                                      <span className={now < b.target ? "text-warn" : "text-neg"} title="Where the bucket sits after the scenario's changes">
                                        (now {pct(now)})
                                      </span>
                                    )}
                                    {b.id !== "core" && b.id !== "alpha" && (
                                      <button
                                        onClick={() => removeBucket(b.id)}
                                        title="Remove this bucket — its holdings go back to Core / Alpha"
                                        className="text-ink-faint hover:text-neg"
                                      >
                                        ×
                                      </button>
                                    )}
                                  </span>
                                );
                              })}
                              <span className={sameAtDisplay(targetSum, 1) ? "text-ink-faint" : "font-semibold text-neg"}>
                                Total {pct(targetSum)}
                                {!sameAtDisplay(targetSum, 1) &&
                                  (targetSum < 1
                                    ? ` — ${pct(1 - targetSum)} of equities left unplaced`
                                    : ` — ${pct(targetSum - 1)} over`)}
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <input
                                  value={newBucketName}
                                  onChange={(e) => setNewBucketName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") addBucket();
                                  }}
                                  placeholder="New bucket name"
                                  className="w-36 rounded border border-line bg-surface px-1.5 py-0.5 text-ink"
                                />
                                <button
                                  onClick={addBucket}
                                  disabled={!newBucketName.trim()}
                                  className="font-medium text-accent hover:underline disabled:opacity-40"
                                >
                                  + Add bucket
                                </button>
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Scrolls sideways rather than compressing seven columns
                        into an unreadable width; the page itself never scrolls
                        horizontally because the overflow is owned here. */}
                    <div className="max-w-full overflow-x-auto">
                      <table className="w-full min-w-[920px] text-sm">
                        <thead className="bg-surface [&>tr>th]:border-b [&>tr>th]:border-line">
                          <tr className="border-b border-line-soft text-xs text-ink-3">
                            <th
                              className="py-2.5 pl-4 pr-1 text-center font-semibold"
                              title="Pin a weight so the residual cannot move it"
                            >
                              <AppIcon name="pin" size={12} className="mx-auto text-ink-3" />
                            </th>
                            <th className="py-2.5 pr-2 text-left font-semibold">Name</th>
                            <th className="py-2.5 px-2 text-left font-semibold">Symbol</th>
                            <th className="py-2.5 px-2 text-center font-semibold">Ccy</th>
                            {ac === "equity" && (
                              <th
                                className="py-2.5 px-2 text-left font-semibold"
                                title="Scenario only — does not change the stock's Core/Alpha tag"
                              >
                                Bucket
                              </th>
                            )}
                            <th className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">
                              {compareLabel} Wt
                            </th>
                            <th className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Scenario Wt</th>
                            <th className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Δ</th>
                            <th
                              className="py-2.5 px-2 text-right font-semibold whitespace-nowrap"
                              title="Relative change vs the starting weight (Δ ÷ starting weight)"
                            >
                              Δ %
                            </th>
                            <th className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">CAD Model</th>
                            <th className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">USD Model</th>
                            <th className="py-2.5 px-2 text-right font-normal whitespace-nowrap opacity-70">
                              % of sleeve
                            </th>
                            <th className="py-2.5 pr-4 pl-1 text-center font-semibold"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r, i) => (
                            <tr
                              key={r.symbol}
                              className={`border-b border-line-soft transition-colors hover:bg-surface-hover ${
                                r.to == null ? "opacity-40" : ""
                              } ${r.changed ? "bg-accent-soft/40" : ""}`}
                            >
                              <td className="py-2 pl-4 pr-1 text-center">
                                <input
                                  type="checkbox"
                                  checked={isPinned(r.symbol)}
                                  onChange={() => togglePin(r.symbol)}
                                  title={
                                    isPinned(r.symbol)
                                      ? "Pinned — the residual cannot move this weight"
                                      : "Pin this weight"
                                  }
                                  className="cursor-pointer"
                                />
                              </td>
                              <td className="max-w-[200px] truncate py-2 pr-2 font-medium text-ink">
                                <Link
                                  href={`/stock/${symbolToTicker(r.symbol).toLowerCase()}?from=pim-model`}
                                  className="transition-colors hover:text-accent hover:underline"
                                >
                                  {r.name}
                                </Link>
                              </td>
                              <td className="py-2 px-2 font-mono text-xs text-ink-2">
                                <span className="inline-flex items-center gap-1.5">
                                  {displayTicker(r.symbol)}
                                  {r.from == null && (
                                    <span className="text-[11px] font-medium text-pos">
                                      New
                                    </span>
                                  )}
                                  {r.to == null && (
                                    <span className="text-[11px] font-medium text-neg">
                                      Sold
                                    </span>
                                  )}
                                </span>
                              </td>
                              <td className="py-2 px-2 text-center">
                                <span
                                  className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    r.currency === "CAD" ? "bg-neg-soft text-neg" : "bg-pos-soft text-pos"
                                  }`}
                                >
                                  {r.currency}
                                </span>
                              </td>
                              {ac === "equity" && (
                                <td className="py-2 px-2">
                                  <select
                                    value={bucketOf(r.symbol)}
                                    onChange={(e) => assignBucket(r.symbol, e.target.value)}
                                    className="rounded border border-line bg-surface-2 px-1 py-0.5 text-xs text-ink"
                                  >
                                    {buckets.map((b) => (
                                      <option key={b.id} value={b.id}>
                                        {b.name}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                              )}
                              <td className="py-2 px-2 text-right font-mono text-xs text-ink-2">
                                {dFromP.values[i] == null ? <span className="text-ink-faint">&mdash;</span> : pct(dFromP.values[i] as number)}
                              </td>
                              <td className="py-2 px-2 text-right font-mono text-xs font-semibold">
                                {dToP.values[i] == null ? (
                                  <span className="text-ink-faint">&mdash;</span>
                                ) : (
                                  // Editable in place: type the weight you want
                                  // this holding to carry. Blank/garbled input
                                  // leaves the last committed value alone.
                                  <input
                                    inputMode="decimal"
                                    value={rowDraft[r.symbol] ?? ((dToP.values[i] as number) * 100).toFixed(2)}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setRowDraft((d) => ({ ...d, [r.symbol]: raw }));
                                      const v = parseFloat(raw);
                                      if (Number.isFinite(v) && v >= 0) setRowWeight(r.symbol, v / 100);
                                    }}
                                    onBlur={() =>
                                      setRowDraft((d) => {
                                        const { [r.symbol]: _drop, ...rest } = d;
                                        void _drop;
                                        return rest;
                                      })
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") e.currentTarget.blur();
                                    }}
                                    className="w-20 rounded border border-transparent bg-transparent px-1 py-0.5 text-right font-mono font-semibold text-ink hover:border-line focus:border-accent-border focus:bg-surface"
                                  />
                                )}
                              </td>
                              <td
                                className={(() => {
                                  // Delta is the change in PORTFOLIO weight —
                                  // what the position is actually worth in the
                                  // book — and both it and its colour come from
                                  // the two displayed numbers, so a row can
                                  // never show a move it doesn't show.
                                  const d = (dToP.values[i] ?? 0) - (dFromP.values[i] ?? 0);
                                  const flat = sameAtDisplay(dFromP.values[i], dToP.values[i]);
                                  return `py-2 px-2 text-right font-mono text-xs ${
                                    flat ? "text-ink-faint" : d >= 0 ? "text-pos" : "text-neg"
                                  }`;
                                })()}
                              >
                                {(() => {
                                  const d = (dToP.values[i] ?? 0) - (dFromP.values[i] ?? 0);
                                  if (sameAtDisplay(dFromP.values[i], dToP.values[i])) return "—";
                                  return `${d >= 0 ? "+" : ""}${pct(d)}`;
                                })()}
                              </td>
                              <td
                                className={(() => {
                                  // Same move expressed relative to the position
                                  // itself: 25% → 20% reads −20%, so a trim of a
                                  // small position registers as loudly as one of
                                  // a large position.
                                  const d = (dToP.values[i] ?? 0) - (dFromP.values[i] ?? 0);
                                  const flat =
                                    sameAtDisplay(dFromP.values[i], dToP.values[i]) || !(dFromP.values[i] ?? 0);
                                  return `py-2 px-2 text-right font-mono text-xs ${
                                    flat ? "text-ink-faint" : d >= 0 ? "text-pos" : "text-neg"
                                  }`;
                                })()}
                              >
                                {(() => {
                                  const from = dFromP.values[i] ?? 0;
                                  const d = (dToP.values[i] ?? 0) - from;
                                  if (sameAtDisplay(dFromP.values[i], dToP.values[i])) return "—";
                                  if (!from) return "—"; // new position: no base to measure against
                                  const rel = (d / from) * 100;
                                  return `${rel >= 0 ? "+" : ""}${Math.abs(rel) >= 99.95 ? rel.toFixed(0) : rel.toFixed(1)}%`;
                                })()}
                              </td>
                              <td className="py-2 px-2 text-right font-mono text-xs text-ink-2">
                                {dCad.values[i] == null ? <span className="text-ink-faint">&mdash;</span> : pct(dCad.values[i] as number)}
                              </td>
                              <td className="py-2 px-2 text-right font-mono text-xs text-ink-2">
                                {dUsd.values[i] == null ? <span className="text-ink-faint">&mdash;</span> : pct(dUsd.values[i] as number)}
                              </td>
                              <td className="py-2 px-2 text-right font-mono text-xs text-ink-faint">
                                {dToClass.values[i] == null ? (
                                  <span className="text-ink-faint">&mdash;</span>
                                ) : (
                                  pct(dToClass.values[i] as number)
                                )}
                              </td>
                              <td className="py-2 pr-4 pl-1 text-center">
                                {isDropped(r.symbol) ? (
                                  <button
                                    onClick={() => restoreRow(r.symbol)}
                                    title="Put this holding back"
                                    className="text-xs text-accent hover:underline"
                                  >
                                    undo
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => removeRow(r.symbol)}
                                    title="Remove this holding from the scenario"
                                    className="text-ink-faint hover:text-neg"
                                  >
                                    ×
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                          <tr className={`${colors.bg} font-semibold`}>
                            <td className="py-2 pl-4 pr-2 text-xs text-ink-3" colSpan={ac === "equity" ? 5 : 4}>
                              TOTAL
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-xs font-bold">{pct(dFromP.total)}</td>
                            <td className="py-2 px-2 text-right font-mono text-xs font-bold">{pct(dToP.total)}</td>
                            <td
                              className={`py-2 px-2 text-right font-mono text-xs font-bold ${
                                sameAtDisplay(dFromP.total, dToP.total)
                                  ? "text-ink-faint"
                                  : dToP.total > dFromP.total
                                    ? "text-pos"
                                    : "text-neg"
                              }`}
                            >
                              {sameAtDisplay(dFromP.total, dToP.total)
                                ? "—"
                                : `${dToP.total > dFromP.total ? "+" : ""}${pct(dToP.total - dFromP.total)}`}
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono text-xs font-bold ${
                                sameAtDisplay(dFromP.total, dToP.total) || !dFromP.total
                                  ? "text-ink-faint"
                                  : dToP.total > dFromP.total
                                    ? "text-pos"
                                    : "text-neg"
                              }`}
                            >
                              {(() => {
                                if (sameAtDisplay(dFromP.total, dToP.total) || !dFromP.total) return "—";
                                const rel = ((dToP.total - dFromP.total) / dFromP.total) * 100;
                                return `${rel >= 0 ? "+" : ""}${Math.abs(rel) >= 99.95 ? rel.toFixed(0) : rel.toFixed(1)}%`;
                              })()}
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-xs font-bold">{pct(dCad.total)}</td>
                            <td className="py-2 px-2 text-right font-mono text-xs font-bold">{pct(dUsd.total)}</td>
                            <td className="py-2 px-2 text-right font-mono text-xs text-ink-faint">
                              {pct(dToClass.total)}
                            </td>
                            <td />
                          </tr>
                          {/* Add straight into the sleeve you're looking at —
                              the class is implied by where the row sits. */}
                          <tr>
                            <td colSpan={ac === "equity" ? 13 : 12} className="py-2 pl-4 pr-4">
                              {addingTo === ac ? (
                                <span className="flex flex-col gap-2 text-xs sm:flex-row sm:flex-wrap sm:items-center">
                                  <input
                                    autoFocus
                                    value={newHoldingSym}
                                    onChange={(e) => setNewHoldingSym(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") addHolding(ac);
                                      if (e.key === "Escape") setAddingTo(null);
                                    }}
                                    placeholder="Symbol"
                                    className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-32"
                                  />
                                  <input
                                    inputMode="decimal"
                                    value={newHoldingWt}
                                    onChange={(e) => setNewHoldingWt(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") addHolding(ac);
                                      if (e.key === "Escape") setAddingTo(null);
                                    }}
                                    placeholder="% of portfolio"
                                    className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-right font-mono text-ink sm:w-28"
                                  />
                                  <select
                                    value={newHoldingCcy}
                                    onChange={(e) => setNewHoldingCcy(e.target.value as "CAD" | "USD")}
                                    className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-auto"
                                  >
                                    <option value="CAD">CAD</option>
                                    <option value="USD">USD</option>
                                  </select>
                                  <button
                                    onClick={() => addHolding(ac)}
                                    className="rounded bg-accent px-3 py-1 font-medium !text-white"
                                  >
                                    Add
                                  </button>
                                  <button
                                    onClick={() => setAddingTo(null)}
                                    className="rounded border border-line px-2 py-1 text-ink-3 hover:text-ink"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  onClick={() => {
                                    setAddingTo(ac);
                                    setNewHoldingSym("");
                                    setNewHoldingWt("");
                                  }}
                                  className="text-xs font-medium text-accent hover:underline"
                                >
                                  + Add a holding to {ASSET_CLASS_LABELS[ac]}
                                </button>
                              )}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
          </div>

          {/* What is still unplaced across the whole portfolio. The sleeve
              headers say it per class; this says it once, for the book. */}
          {(() => {
            const allocTotal =
              (profileAlloc("equity") ?? 0) +
              (profileAlloc("fixedIncome") ?? 0) +
              (profileAlloc("alternative") ?? 0);
            const cash = 1 - allocTotal;
            if (sameAtDisplay(cash, 0)) return null;
            return (
              <div
                className={`mt-3 rounded border px-3 py-2 text-xs ${
                  cash > 0 ? "border-line bg-surface-2 text-ink-3" : "border-neg-border bg-neg-soft text-neg"
                }`}
              >
                {cash > 0 ? (
                  <>
                    <span className="font-mono font-semibold text-ink">{pct(cash)}</span> of the
                    portfolio is unallocated — cash, or still to be placed.
                  </>
                ) : (
                  <>
                    Over-allocated by{" "}
                    <span className="font-mono font-semibold">{pct(-cash)}</span> — the asset-class
                    weights add to more than 100%.
                  </>
                )}
              </div>
            );
          })()}

          {/* Across the other mandates — non-empty whenever there are actions
              OR an asset-mix shift in force, so an allocation-only scenario
              still shows how it lands on every profile. */}
          {acrossProfiles.length > 1 && (
            <div className="mt-4 overflow-hidden rounded-card border border-line bg-surface">
              <div className="flex items-center justify-between border-b border-line-soft px-4 py-2.5">
                <h3 className="text-sm font-bold text-ink">Across the other mandates</h3>
                <span className="text-xs text-ink-3">
                  one holdings list, scaled by each profile&apos;s asset mix; mix shifts scale
                  relative to each mandate&apos;s targets
                </span>
              </div>
              <div className="max-w-full overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="border-b border-line-soft text-xs text-ink-3">
                      <th className="py-2 pl-4 pr-2 text-left font-semibold">Profile</th>
                      <th className="py-2 px-2 text-left font-semibold">Effect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {acrossProfiles.map((p) => (
                      <tr key={p.profile} className="border-b border-line-soft align-top">
                        <td className="py-2 pl-4 pr-2 font-medium text-ink whitespace-nowrap">
                          {PROFILE_LABELS[p.profile]}
                          {p.profile === profile && (
                            <span className="ml-1.5 text-[10px] font-normal text-ink-3">(editing)</span>
                          )}
                        </td>
                        <td className="py-2 px-2">
                          {!p.applies ? (
                            <span className="text-xs text-ink-faint">
                              No {p.touchedClasses.map((c) => ASSET_CLASS_LABELS[c].toLowerCase()).join(" or ")} in
                              this mandate — unaffected
                            </span>
                          ) : (
                            <>
                              {p.allocMoves.length > 0 && (
                                <span className="mb-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
                                  {p.allocMoves.map((m) => (
                                    <span key={m.cls} className="whitespace-nowrap">
                                      <span className="font-sans font-medium text-ink-3">
                                        {m.cls === "cash" ? "Cash" : ASSET_CLASS_LABELS[m.cls]}
                                      </span>{" "}
                                      {pct(m.from)} →{" "}
                                      <span className="font-semibold text-ink">{pct(m.to)}</span>
                                    </span>
                                  ))}
                                </span>
                              )}
                              <span className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
                                {p.moves.map((m) => (
                                  <span key={m.sym} className="whitespace-nowrap">
                                    <span className="font-sans text-ink-3">{displayTicker(m.sym)}</span>{" "}
                                    {m.from == null ? "—" : pct(m.from)} →{" "}
                                    <span className="font-semibold text-ink">
                                      {m.to == null ? "—" : pct(m.to)}
                                    </span>
                                  </span>
                                ))}
                              </span>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Keep / discard */}
          <div className="mt-4 flex flex-col gap-2 text-xs sm:flex-row sm:flex-wrap sm:items-center">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Scenario name"
              className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-ink sm:w-56"
            />
            <button
              onClick={save}
              disabled={saving || !name.trim() || (actions.length === 0 && !bucketsOn && !ccySplitOpt)}
              className="rounded bg-accent px-3 py-1 font-medium !text-white disabled:opacity-40"
            >
              {saving ? "Saving…" : draftId ? "Update" : "Keep"}
            </button>
            <button onClick={resetDraft} className="rounded border border-line px-3 py-1 text-ink-3 hover:text-ink">
              Discard
            </button>
            <span className="text-ink-faint">Saved scenarios are kept for 90 days from the last edit.</span>
          </div>

          {/* Saved list */}
          {groupScenarios.length > 0 && (
            <div className="mt-4 border-t border-line-soft pt-3">
              <div className="mb-2 text-xs font-medium text-ink-3">Saved scenarios</div>
              <div className="flex flex-col gap-1">
                {groupScenarios.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="font-medium text-ink">{s.name}</span>
                    <span className="text-ink-faint">
                      {s.actions.length} change{s.actions.length === 1 ? "" : "s"} ·{" "}
                      {new Date(s.updatedAt).toLocaleDateString()}
                    </span>
                    <button onClick={() => load(s)} className="text-accent hover:underline">
                      Load
                    </button>
                    <button onClick={() => remove(s.id)} className="text-ink-faint hover:text-neg">
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
