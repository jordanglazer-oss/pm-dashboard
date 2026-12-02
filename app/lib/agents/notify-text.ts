/**
 * How a notification's words are shown (Dec 2 2026): a clean one-line title and
 * the detail as short bullets instead of a paragraph. Pure, display only: the
 * stored flag is never changed.
 */

const DANGLING = /[\s,;:–—-]*\b(and|or|but|the|a|an|to|of|with|on|in|as|for|vs|versus|by|at|from|its|their|that|which|while|after|before)\s*$/i;

/**
 * The title without the ticker repeated in front (the page prints the ticker
 * itself), and without a dangling last word left by an answer that was cut
 * short ("NVDA beat and" → "Beat").
 */
export function tidyTitle(title: string, ticker?: string | null): string {
  let t = (title ?? "").replace(/\s+/g, " ").trim();
  if (ticker) {
    const bare = ticker.toUpperCase().replace(/(\.TO|-T)$/, "");
    const re = new RegExp(`^(?:${[ticker, bare].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b[\\s:·-]*`, "i");
    t = t.replace(re, "");
  }
  for (let i = 0; i < 3 && DANGLING.test(t); i++) t = t.replace(DANGLING, "");
  t = t.replace(/[\s,;:–—-]+$/, "").trim();
  if (!t) return "";
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const VERDICT = "above|below|in line|in-line|beat|missed|miss|raised|lowered|cut|maintained|unchanged";
const SPLIT = new RegExp(`(?<=[.!?])\\s+(?=[A-Z"'(])|(?<=\\((?:${VERDICT})\\))\\s+(?=[A-Z0-9])`);
const ABBREV = /\b(?:vs|e\.g|i\.e|U\.S|Inc|Corp|Co|Ltd|No|approx|est)\.$/;

/** The detail as short bullets: one sentence, or one "expected … reported … (above)" line, each. */
export function toBullets(text: string | null | undefined): string[] {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const out: string[] = [];
  for (const part of t.split(SPLIT)) {
    const p = part.trim();
    if (!p) continue;
    if (out.length && ABBREV.test(out[out.length - 1])) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out.map((p) => p.replace(/\.$/, ""));
}
