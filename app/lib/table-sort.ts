/**
 * Reading a table cell's text as something sortable (pure; used by the
 * click-a-heading sorter in app/components/AutoSortTables.tsx).
 *
 * A cell is a number when it reads as one once the usual dressing is removed
 * ($, C$, commas, %, x, pts, a leading + or the typographic minus, brackets
 * for a negative, K / M / B). A cell is a date when it is written as
 * 2026-12-03 or "Dec 3, 2026" / "Dec 3". Anything else is text. An empty cell
 * or a dash always sorts last, whichever way the column is sorted.
 */

export type CellValue = { text: string; num: number | null; empty: boolean };

const EMPTY_RE = /^(|—|–|-|n\/a|na|none|no data|…|\.\.\.)$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9, t: 1e12 };

function dateValue(t: string): number | null {
  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?\b/.exec(t);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3] ?? 1));
  const m = /^(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(t);
  if (m) {
    const mon = MONTHS.indexOf(m[1].toLowerCase());
    if (mon >= 0) return Date.UTC(m[3] ? Number(m[3]) : new Date().getUTCFullYear(), mon, Number(m[2]));
  }
  return null;
}

export function cellValue(raw: string): CellValue {
  const text = (raw ?? "").replace(/\s+/g, " ").trim();
  if (EMPTY_RE.test(text)) return { text, num: null, empty: true };
  const d = dateValue(text);
  if (d != null) return { text, num: d, empty: false };
  // The leading figure of the cell: "+12.3%", "−4.50", "(1,234)", "C$188.44", "27.8x", "1.2M", "3 / 33".
  const m = /^(\()?\s*([+\-−])?\s*(?:C\$|US\$|\$|€|£)?\s*([+\-−])?\s*(\d[\d,]*\.?\d*|\.\d+)\s*(?:(bn|[kmbt])(?![A-Za-z]))?\s*(%|x|×|pts?|bps)?\s*(\))?/i.exec(text);
  if (m && m[4]) {
    const rest = text.slice(m[0].length).trim();
    // "3 of 4", "0.8/33", "12.3% (note)" still read as their leading figure; "3M Company" does not.
    const tailOk = rest === "" || /^[/(·•,;:|]|^of\b|^vs\b|^below\b|^above\b|^days?\b|^yrs?\b|^months?\b/i.test(rest);
    if (tailOk && !(m[5] && rest !== "" && /^[A-Za-z]/.test(rest))) {
      let n = Number(m[4].replace(/,/g, ""));
      if (Number.isFinite(n)) {
        if (m[5]) n *= SCALE[m[5].toLowerCase()] ?? 1;
        const neg = m[2] === "-" || m[2] === "−" || m[3] === "-" || m[3] === "−" || (m[1] === "(" && m[7] === ")");
        return { text, num: neg ? -n : n, empty: false };
      }
    }
  }
  return { text, num: null, empty: false };
}

/** Empty cells last either way; a numeric column compares figures (a non-figure after them), otherwise text, ignoring case. */
export function compareCells(a: CellValue, b: CellValue, dir: "asc" | "desc", numeric: boolean): number {
  if (a.empty || b.empty) return a.empty === b.empty ? 0 : a.empty ? 1 : -1;
  const sign = dir === "asc" ? 1 : -1;
  if (numeric) {
    if (a.num == null || b.num == null) return a.num == null && b.num == null ? sign * a.text.localeCompare(b.text, undefined, { sensitivity: "base" }) : a.num == null ? 1 : -1;
    return sign * (a.num - b.num);
  }
  return sign * a.text.localeCompare(b.text, undefined, { sensitivity: "base", numeric: true });
}
