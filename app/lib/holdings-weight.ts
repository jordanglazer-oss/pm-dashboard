/**
 * The weight shown for a holding on the Holdings page (Nov 30 2026): its LIVE
 * weight in the PIM All-Equity positions book (units × latest C$ price ÷ the
 * book's value, cash included: `useLiveModelWeights`, the same figure
 * Positioning shows), with the model weight beside it.
 *
 * When no live weight can be computed (no All-Equity book, the position is
 * not in it, or it could not be priced) the MODEL weight is shown and marked
 * "model", so a target never passes for a live figure. PURE.
 */

export type HoldingWeight = {
  /** The percentage shown and sorted by. */
  pct: number;
  /** True when `pct` is the live weight; false when it is the model weight standing in. */
  live: boolean;
  /** The model weight (inside its asset class; for an equity holding that is its All-Equity model weight), always given. */
  modelPct: number;
};

export function holdingWeight(livePct: number | null | undefined, modelPct: number): HoldingWeight {
  const model = Number.isFinite(modelPct) ? modelPct : 0;
  if (typeof livePct === "number" && Number.isFinite(livePct) && livePct > 0) return { pct: livePct, live: true, modelPct: model };
  return { pct: model, live: false, modelPct: model };
}
