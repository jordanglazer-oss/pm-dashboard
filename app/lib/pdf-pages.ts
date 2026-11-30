/**
 * Cut pages out of a PDF (Nov 2026) — used by the strategist intake to
 * hand the model the report AS PAGES (so it sees the charts, not only the text
 * layer), capped at a number of pages for a very long deck.
 *
 * Tried and dropped (2026-11-29): keeping each key chart as its own one-page
 * PDF. A copied page carries the whole file's shared fonts and images, so one
 * page of the team's samples came out at 1.4 to 7 MB — no smaller than the
 * report. The report is kept once and a chart is shown by its page number.
 *
 * Pure byte work with pdf-lib: no rendering, no network, no storage.
 */

import { PDFDocument } from "pdf-lib";

const PREFIX = "data:application/pdf;base64,";
const bytesOf = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
const toDataUrl = (bytes: Uint8Array) => PREFIX + Buffer.from(bytes).toString("base64");

async function load(dataUrl: string): Promise<PDFDocument> {
  return PDFDocument.load(bytesOf(dataUrl), { ignoreEncryption: true, updateMetadata: false });
}

export async function pdfPageCount(dataUrl: string): Promise<number> {
  return (await load(dataUrl)).getPageCount();
}

/** The first `count` pages as one PDF. Returns the input unchanged when it has no more than that. */
export async function firstPages(dataUrl: string, count: number): Promise<{ dataUrl: string; pages: number; total: number }> {
  const src = await load(dataUrl);
  const total = src.getPageCount();
  if (total <= count) return { dataUrl, pages: total, total };
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, Array.from({ length: count }, (_, i) => i));
  copied.forEach((p) => out.addPage(p));
  return { dataUrl: toDataUrl(await out.save()), pages: count, total };
}
