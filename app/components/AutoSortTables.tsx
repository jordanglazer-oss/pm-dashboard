"use client";

/**
 * Click a heading to sort — for every plain table on the dashboard (Dec 2026,
 * the team's request: "essentially all tables should be sortable").
 *
 * Mounted once in the dashboard layout. It works on the page as drawn: it
 * reads the cells of the clicked column and re-orders the rows. It changes
 * nothing that is saved, fetches nothing and knows nothing about the data.
 * First click sorts (numbers and dates largest / newest first, text A to Z),
 * the second reverses, the third puts the rows back as they were.
 *
 * A table is LEFT ALONE when it:
 *   - carries `data-nosort` (every table that already has its own sorting does),
 *   - sits inside `.keep-sizes` (the Client Report) or outside the page area,
 *   - has no single header row, a header cell spanning columns, a cell
 *     spanning rows, or fewer than two rows to sort.
 * A row that spans columns (a group heading, an opened detail) stays where it
 * is and the rows between such rows are sorted among themselves. A row whose
 * first cell reads Total / Subtotal / Cash stays at the bottom of its group.
 * `data-sort="…"` on a cell overrides the value read from its text.
 *
 * New tables: nothing to do; add `data-nosort` only when the table has its own
 * sort controls or its row order must not change.
 */

import { useEffect } from "react";
import { compareCells, cellValue, type CellValue } from "@/app/lib/table-sort";

type Dir = "asc" | "desc";
type RowEl = HTMLTableRowElement & { __orig?: number };

const PIN_RE = /^(total|grand total|subtotal|sub-total|cash)\s*:?$/i;

function headerRow(table: HTMLTableElement): HTMLTableRowElement | null {
  const head = table.tHead;
  if (!head || head.rows.length !== 1) return null;
  const row = head.rows[0];
  for (const c of Array.from(row.cells)) if (c.colSpan > 1 || c.rowSpan > 1) return null;
  return row;
}

function eligible(table: HTMLTableElement): boolean {
  if (table.hasAttribute("data-nosort") || table.closest(".keep-sizes") || !table.closest(".app-content")) return false;
  const row = headerRow(table);
  if (!row || row.cells.length < 2) return false;
  let dataRows = 0;
  for (const body of Array.from(table.tBodies)) {
    for (const r of Array.from(body.rows)) {
      for (const c of Array.from(r.cells)) if (c.rowSpan > 1) return false;
      if (r.cells.length === row.cells.length) dataRows++;
    }
  }
  return dataRows >= 2;
}

function textOf(cell: HTMLTableCellElement): string {
  const own = cell.getAttribute("data-sort");
  if (own != null) return own;
  const field = cell.querySelector<HTMLInputElement | HTMLSelectElement>("input:not([type=checkbox]):not([type=radio]), select");
  if (field && field.value) return field.value;
  // The first line only: a figure with a small note under it sorts on the figure.
  return (cell.innerText || cell.textContent || "").split("\n")[0].trim();
}

function apply(table: HTMLTableElement, col: number, dir: Dir | null) {
  const width = headerRow(table)?.cells.length ?? 0;
  for (const body of Array.from(table.tBodies)) {
    const rows = Array.from(body.rows) as RowEl[];
    rows.forEach((r, i) => {
      if (r.__orig == null) r.__orig = i;
    });
    // Runs of ordinary rows between rows that span columns; each run is sorted on its own.
    const out: RowEl[] = [];
    let run: RowEl[] = [];
    const flush = () => {
      if (!run.length) return;
      const pinned = run.filter((r) => PIN_RE.test(textOf(r.cells[0])));
      const free = run.filter((r) => !pinned.includes(r));
      if (dir == null) free.sort((a, b) => (a.__orig ?? 0) - (b.__orig ?? 0));
      else {
        const vals = new Map<RowEl, CellValue>(free.map((r) => [r, cellValue(textOf(r.cells[col]))]));
        const numeric = isNumericColumn(Array.from(vals.values()));
        free.sort((a, b) => compareCells(vals.get(a)!, vals.get(b)!, dir, numeric) || (a.__orig ?? 0) - (b.__orig ?? 0));
      }
      out.push(...free, ...pinned.sort((a, b) => (a.__orig ?? 0) - (b.__orig ?? 0)));
      run = [];
    };
    const ordered = dir == null ? [...rows].sort((a, b) => (a.__orig ?? 0) - (b.__orig ?? 0)) : rows;
    for (const r of ordered) {
      if (r.cells.length !== width) {
        flush();
        out.push(r);
      } else run.push(r);
    }
    flush();
    // Only touch the page when the order really changes.
    if (out.some((r, i) => body.rows[i] !== r)) for (const r of out) body.appendChild(r);
  }
}

function isNumericColumn(vals: CellValue[]): boolean {
  const filled = vals.filter((v) => !v.empty);
  return filled.length > 0 && filled.filter((v) => v.num != null).length / filled.length >= 0.6;
}

export function AutoSortTables() {
  useEffect(() => {
    const watchers = new WeakMap<HTMLTableElement, MutationObserver>();

    const mark = () => {
      document.querySelectorAll<HTMLTableElement>(".app-content table").forEach((t) => {
        const ok = eligible(t);
        if (ok && !t.hasAttribute("data-autosort")) t.setAttribute("data-autosort", "");
        else if (!ok && t.hasAttribute("data-autosort") && !t.dataset.sortCol) t.removeAttribute("data-autosort");
      });
    };

    const reapply = (table: HTMLTableElement) => {
      const col = Number(table.dataset.sortCol);
      const dir = table.dataset.sortDir as Dir | undefined;
      if (!Number.isInteger(col) || !dir) return;
      const w = watchers.get(table);
      w?.disconnect();
      apply(table, col, dir);
      for (const b of Array.from(table.tBodies)) w?.observe(b, { childList: true });
    };

    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const th = target?.closest?.("thead th") as HTMLTableCellElement | null;
      if (!th || target?.closest("a, button, input, select, textarea, label")) return;
      const table = th.closest("table") as HTMLTableElement | null;
      if (!table || !eligible(table)) return;
      const col = th.cellIndex;
      const same = table.dataset.sortCol === String(col);
      // Which way first: numbers and dates largest first, text A to Z.
      let first: Dir = "asc";
      if (!same) {
        const vals: CellValue[] = [];
        const width = headerRow(table)!.cells.length;
        for (const b of Array.from(table.tBodies)) for (const r of Array.from(b.rows)) if (r.cells.length === width) vals.push(cellValue(textOf(r.cells[col])));
        first = isNumericColumn(vals) ? "desc" : "asc";
      }
      const prev = table.dataset.sortDir as Dir | undefined;
      const start = (table.dataset.sortFirst as Dir | undefined) ?? first;
      const next: Dir | null = !same ? first : prev === start ? (start === "asc" ? "desc" : "asc") : null;

      const head = headerRow(table)!;
      for (const c of Array.from(head.cells)) c.removeAttribute("aria-sort");
      let w = watchers.get(table);
      w?.disconnect();
      if (next == null) {
        apply(table, col, null);
        delete table.dataset.sortCol;
        delete table.dataset.sortDir;
        delete table.dataset.sortFirst;
        return;
      }
      table.dataset.sortCol = String(col);
      table.dataset.sortDir = next;
      if (!same) table.dataset.sortFirst = first;
      th.setAttribute("aria-sort", next === "asc" ? "ascending" : "descending");
      apply(table, col, next);
      // Keep the order when the page redraws the rows (new data, a filter).
      if (!w) {
        w = new MutationObserver(() => reapply(table));
        watchers.set(table, w);
      }
      for (const b of Array.from(table.tBodies)) w.observe(b, { childList: true });
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    const pageWatcher = new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        mark();
      }, 400);
    });
    mark();
    pageWatcher.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      pageWatcher.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);
  return null;
}
