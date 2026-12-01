/**
 * Inbox webhook dispatcher. Maps an email's subject prefix to the right
 * handler so the existing Gmail Apps Script can forward FOUR new kinds of
 * emails into the dashboard (in addition to the legacy Analyst Report PDF
 * flow which lives in app/api/inbox/ingest/route.ts):
 *
 *   - "SIA …"            → /api/sia-scrape equivalent, applied to pm:stocks
 *   - "BoostedAI …" or
 *     "Boosted …"        → /api/boosted-ai-scrape equivalent, applied to pm:stocks
 *   - "MarketEdge …" or
 *     "ChartScout …"     → MarketEdge CSV parsed + applied to pm:stocks
 *   - "Strategist …"     → file dropped into the Brief's "Analyst /
 *                          Strategist Reports" attachment dropbox
 *                          (pm:attachments manifest + pm:attachment:<id>)
 *
 * Each handler returns a structured `DispatchResult` the route hands back
 * to the Apps Script and also appends to pm:inbox-log.
 *
 * All shared parsing / matching logic lives in
 *   - app/lib/screenshot-extractors.ts (vision calls + caching)
 *   - app/lib/marketedge-csv.ts        (CSV parser)
 *   - app/lib/stock-patches.ts         (pure helpers that compute
 *                                       StockPatch[] from entries)
 * so the email path follows the EXACT same logic as the manual Inbox UI.
 */

import { getRedis } from "./redis";
import { isBookStock, type Stock, type ScoreKey } from "./types";
import { isScoreable } from "./scoring";
import {
  extractSiaFromAttachments,
  extractBoostedFromAttachments,
  type AttachmentInput,
} from "./screenshot-extractors";
import { parseMarketEdgeCsv } from "./marketedge-csv";
import { SUGGESTED_STOCKS_KEY, type SuggestedStock } from "./suggested-stocks";
import { parseSiaCsv } from "./sia-csv";
import { writeSiaSnapshot, UNIVERSE_MIN_ROWS, isNamedUniverseExport, looksLikeCompleteIndexCut, type SiaRow } from "./sia-universe";
import { appendSiaHistory } from "./sia-history";
import { sameCompanyLoose, tickersEqual } from "./ticker";
import { parseEquateRows, equateResearchRows } from "./equate-parse";
import { writeEquateSheet } from "./equate-store";
import { parseBoostedCsv } from "./boosted-csv";
import { putDataUrl } from "./blob-store";
import { applySiaEntries, applyBoostedEntries, applyMarketEdgeRows, type StockPatch } from "./stock-patches";
import { decodeBase64DataUrl } from "./csv-utils";
import { extractResearchEntries, type SourceKey as ResearchSourceKey } from "@/app/api/research-scrape/route";
import { applyResearchEntries, type ResearchMergeSummary } from "./research-merge";
import { logResearchRemovals } from "./research-removals";
import type { ResearchState } from "./defaults";
import { defaultResearch, defaultMarketData } from "./defaults";
import { appendStrategistNote } from "./forward-looking";
import { REPORT_IMAGE_RE, fileStrategistReport, parseReportSubject } from "./strategist-reports";
import { syncCoreListsFromLeeNote, describeCoreSync } from "./fundstrat-core-from-note";
import { easternToday } from "./date-eastern";
import { extractPdfPageTexts, extractPdfText } from "./pdf-text";
import { describeFundReport, fileFundReport } from "./fund-report";
import {
  appendStreetTakeaway,
  describeTakeaway,
  factsetIdToTicker,
  factsetKindLabel,
  type StreetTakeaway,
} from "./street-takeaways";
import { parseStreetTakeaway, extractPrimaryIdentifier } from "./street-takeaways-parse";
import { isEarningsPreview, parseEarningsPreview, appendPreview, describePreview, type EarningsPreview } from "./earnings-previews";
import { runEarningsCompare } from "./agents/earnings-compare";
import { reconcileHoldingsEvents } from "./agents/holdings-watch";
import { reviewThesis } from "./thesis-review";
import { bellwetherTickers, appendThemeEvidence } from "./themes";
import { after } from "next/server";

// ── Subject → kind ──────────────────────────────────────────────────

/** Research kinds map 1:1 to the source keys the research-scrape route
 *  accepts; subject-prefix routing produces one of these. */
export type ResearchKind =
  | { kind: "research"; source: ResearchSourceKey };

export type InboxKind =
  | "sia"
  | "equate"
  | "boosted"
  | "marketedge"
  | "strategist"
  | "analyst-report"
  | "street-takeaways"
  | "newton-note"
  | "lee-note"
  | "strategy-report"
  | "fund-report"
  | "unknown"
  | ResearchKind;

/** Classify the email's subject. Case-insensitive prefix match. The research
 *  prefixes are ordered most-specific first ("Fundstrat SMID Top" before
 *  "Fundstrat Top") so the regex alternation matches correctly. */
export function classifySubject(subject: string): InboxKind {
  // Strip forwarding prefixes before matching. Almost every pattern below is
  // anchored at the start, so "FW: SIA - 2026-08-17" matched none of them —
  // and forwarding is the normal way these arrive. Handles stacked prefixes
  // ("RE: FW: ...") and the localised forms Gmail emits.
  const s = subject.trim().replace(/^(?:\s*(?:fw|fwd|re|tr|wg|aw|rv)\s*:\s*)+/i, "");
  if (/^analyst report:/i.test(s)) return "analyst-report";
  // RBC EQUATE rank sheets. Matched on the vendor's own wording so the weekly
  // email forwards unedited — its attachments are named
  // "RBC EQUATE Model Ranks - US All Cap - 20260814.xlsx". Separators are
  // stripped before testing rather than trusting \b: the same trap that made
  // "SIA_SP500" and "TSX60" unmatchable.
  if (isEquateLabel(s)) return "equate";
  // ── Research lists (RBC / Fundstrat / Seeking Alpha / RBCCM FEW) ──
  // Fundstrat "Core Ideas" DQM screens first — the "… Core" suffix keeps them
  // distinct from the "… Top/Bottom" idea lists below.
  // Fundstrat Large-Cap / SMID Core Lists (Lee's full lists; normally kept
  // current from his daily note). "… Core" and "… Core List" both route here —
  // the older DQM "Core Ideas" lists were the same lists and are retired.
  if (/^fundstrat\s+large[-\s]?cap\s+core\b/i.test(s)) return { kind: "research", source: "fundstrat-lc-core-list" };
  if (/^fundstrat\s+smid(?:[-\s]?cap)?\s+core\b/i.test(s)) return { kind: "research", source: "fundstrat-smid-core-list" };
  if (/^fundstrat\s+smid\s+top\b/i.test(s)) return { kind: "research", source: "fundstrat-smid-top" };
  if (/^fundstrat\s+smid\s+bottom\b/i.test(s)) return { kind: "research", source: "fundstrat-smid-bottom" };
  if (/^fundstrat\s+top\b/i.test(s)) return { kind: "research", source: "fundstrat-top" };
  if (/^fundstrat\s+bottom\b/i.test(s)) return { kind: "research", source: "fundstrat-bottom" };
  // "RBC Canadian Small Cap …" must be tested BEFORE "RBC Canadian …" (the
  // Focus List), which would otherwise swallow it.
  if (/^rbc\s+(?:canadian\s+|cdn\s+)?small[-\s]?cap\b/i.test(s)) return { kind: "research", source: "rbc-cad-smallcap" };
  // Veritas V-List: the subject convention is "V-List …" ("Veritas …" also
  // accepted dashboard-side, but the Apps Script only forwards "V-List").
  if (/^(?:v[-\s]?list|veritas)\b/i.test(s)) return { kind: "research", source: "veritas-vlist" };
  if (/^rbc\s+canadian\b/i.test(s)) return { kind: "research", source: "rbc-focus" };
  if (/^rbc\s+us\b/i.test(s)) return { kind: "research", source: "rbc-us-focus" };
  if (/^jpm\s+focus\b/i.test(s)) return { kind: "research", source: "jpm-us-analyst-focus" };
  if (/^equate\s+cad\b/i.test(s)) return { kind: "research", source: "rbc-equate-cad" };
  if (/^equate\s+usd\b/i.test(s)) return { kind: "research", source: "rbc-equate-usd" };
  if (/^rbccm\s+few\b/i.test(s)) return { kind: "research", source: "rbccm-few" };
  if (/^(seeking\s+alpha|alpha\s+picks)\b/i.test(s)) return { kind: "research", source: "seeking-alpha-picks" };
  // ── Per-stock external-tool kinds ──
  // Accepts "SIA …" and "SIACharts …" (the vendor's own name), and tolerates
  // any non-alphanumeric separator — \b alone rejected both "SIACharts weekly"
  // and "SIA_SP500" (underscore is a word character), which are exactly what
  // an unedited download or a hand-typed subject looks like. The negative
  // lookahead still refuses genuine words like "Siam".
  if (/^sia(?:charts)?(?![a-z0-9])/i.test(s)) return "sia";
  if (/^(boostedai|boosted)\b/i.test(s)) return "boosted";
  if (/^(marketedge|chartscout)\b/i.test(s)) return "marketedge";
  // Strategy / technical / currency reports from RBC, JPM or anyone else:
  // "Strategy: RBC – …", "Technical: JPM – …", "FX: Other – …". Tested BEFORE
  // "Strategist …" (the attachment dropbox) and before the "News: TICKER"
  // convention further down, which would otherwise read "FX: RBC" as a ticker.
  if (parseReportSubject(s)) return "strategy-report";
  // "Fund: FID5982" / "Fund report: FID5982" — a Morningstar fund report (PDF attached).
  if (fundReportCode(s)) return "fund-report";
  if (/^strategist\b/i.test(s)) return "strategist";
  // Strategist NOTES — the daily Fundstrat reports. Preferred shape is the
  // report PDF forwarded unedited (text layer read locally, last 2 disclosure
  // pages dropped); a pasted-text body still works as the fallback. Distinct
  // from "Strategist …" above, which files an attachment into the Brief's
  // dropbox without reading it. Same lookahead pattern as SIA so "Newton —
  // Sept 2" and "Lee: weekly" both match while "Newtonville" and "Leeds" don't.
  if (/^(?:mark\s+)?newton(?![a-z0-9])/i.test(s)) return "newton-note";
  if (/^(?:tom\s+)?lee(?![a-z0-9])/i.test(s)) return "lee-note";
  // FactSet earnings alerts — body-text emails, no attachment (see
  // handleStreetTakeaways). Several report formats share one pipeline:
  //   "SA: Street Takeaways - IBM Q2 Earnings"            → analyst reaction
  //   "SA: StreetAccount Metrics Recap - Celestica Q2 …"  → results + guidance
  //   "SA: Transcript Intelligence: … Q&A"                → call Q&A summary
  //   "Celestica reports Q2 EPS $2.54 ex-items vs …"      → plain results
  if (/^(?:sa:\s*)?(?:street\s+takeaways|streetaccount|transcript\s+intelligence)\b/i.test(s)) {
    return "street-takeaways";
  }
  if (/\breports\s+Q[1-4]\b.*\bvs\b/i.test(s)) return "street-takeaways";
  // FactSet "Top News Summaries" flashes: the subject IS the headline
  // ("SA: Broadcom expects AI chip revenue to double to ~$230B in FY28"), so
  // there is no format keyword to anchor on — only StreetAccount's own "SA:"
  // prefix. These carry a development between prints and route through the
  // same pipeline, extracted against the news schema.
  if (/^sa:\s*\S/i.test(s)) return "street-takeaways";
  // Manual convention for anything else worth filing against a name —
  // "News: AVGO <headline>" / "FYI: CLS …" / "Note: IBM …". The ticker comes
  // from the subject (see subjectTicker) because a non-FactSet forward carries
  // no "Related Identifiers:" line. Lands in the same per-ticker store, so it
  // reaches scoring, the thesis evidence block and the synthesis screen.
  if (subjectTicker(s)) return "street-takeaways";
  return "unknown";
}

/**
 * Manual forward convention: "News: <TICKER> <anything>" (also FYI:/Note:).
 * The ticker is REQUIRED — without it there is nothing to file the item
 * against, and a store keyed by ticker cannot hold an orphan.
 *
 * The ticker must be typed in CAPS. "FYI:" is a normal way to start a human
 * email, so a case-insensitive word here would route "FYI: thanks" into the
 * ingest pipeline; requiring caps keeps the convention deliberate. Trailing
 * class/exchange segments are allowed so "CLS.TO", "BRK.B" and "TECK-B.TO"
 * all match.
 */
export const SUBJECT_NOTE_RE = /^(?:news|fyi|note)\s*:\s*([A-Z][A-Z0-9]{0,5}(?:[.\-][A-Z]{1,2}){0,2})(?:\s|$)/;

/** Ticker named by the manual "News: <TICKER> …" convention, or null. */
export function subjectTicker(subject: string): string | null {
  const s = subject.trim().replace(/^(?:\s*(?:fw|fwd|re|tr|wg|aw|rv)\s*:\s*)+/i, "");
  // Case-insensitive on the KEYWORD, case-sensitive on the ticker (see above).
  const m = /^(?:news|fyi|note)\s*:\s*(.*)$/i.exec(s);
  if (!m) return null;
  const t = /^([A-Z][A-Z0-9]{0,5}(?:[.\-][A-Z]{1,2}){0,2})(?:\s|$)/.exec(m[1].trim());
  return t ? t[1] : null;
}

/** True for anything naming itself an RBC EQUATE rank sheet — subject OR
 *  attachment filename, since the files are self-describing and the email
 *  subject is whatever RBC happens to send. */
export function isEquateLabel(label: string | undefined): boolean {
  const flat = (label ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  // "equate" plus any rank/cap wording. The vendor is not consistent between
  // the email and the files it carries — the subject reads "RBC EQUATE
  // Quantitative Ranks" while the attachments say "RBC EQUATE Model Ranks -
  // US All Cap" — so matching one exact phrase rejected the very emails this
  // was written for. "FW:" / "RE:" prefixes fall out of the flattening.
  return /equate/.test(flat) && /rank|allcap|largecap|midcap|smallcap/.test(flat);
}

/** FactSet alert emails are recognised by SENDER as well as subject, so a
 *  plain forward works without the user retyping a subject convention. */
export function isFactsetAlertSender(sender: string | undefined): boolean {
  return /factset[_.]?alerts?@factset\.com/i.test(sender ?? "");
}

/**
 * True for a body that is self-evidently a FactSet alert, whatever its
 * subject. A forward from the PM's own address replaces the sender, and Gmail
 * does not always keep the original From: line in the quoted body — but every
 * alert carries its own footer block. This is what lets a news flash whose
 * subject is just a headline still be recognised.
 */
export function isFactsetAlertBody(bodyText: string | undefined): boolean {
  const b = bodyText ?? "";
  if (!b) return false;
  return (
    isFactsetAlertSender(b) ||
    /FactSet\s+News\s+Alert\s+for:/i.test(b) ||
    /Disable\s+this\s+alert\s+in\s+Workstation/i.test(b) ||
    /(?:Primary|Related)\s+Identifiers?:/i.test(b)
  );
}

// ── Shared MIME helpers ────────────────────────────────────────────

const IMAGE_MIME_RE = /^data:(image\/(?:jpeg|jpg|png|gif|webp));base64,/i;
const PDF_MIME_RE = /^data:application\/pdf;base64,/i;
// CSV may arrive as text/csv (Gmail), text/plain, or application/vnd.ms-excel.
const CSV_MIME_RE = /^data:(text\/csv|text\/plain|application\/vnd\.ms-excel);base64,/i;

export function isImageDataUrl(dataUrl: string): boolean { return IMAGE_MIME_RE.test(dataUrl); }
export function isPdfDataUrl(dataUrl: string): boolean { return PDF_MIME_RE.test(dataUrl); }
export function isCsvDataUrl(dataUrl: string): boolean { return CSV_MIME_RE.test(dataUrl); }

// CSV decoder is shared with the manual UI via app/lib/csv-utils.ts.

// ── Server-side pm:stocks read-modify-write ────────────────────────

/**
 * Apply a StockPatch[] to the stock blobs directly (no React). Returns the
 * count of stocks actually touched. Read-modify-write so no other fields are
 * dropped.
 *
 * Two stores, one pass: a patch lands on the pm:stocks record when the book
 * holds the ticker, otherwise on the pm:stocks-suggested staging record. The
 * BOOK ALWAYS WINS — if the same name somehow exists in both (a manual add
 * between two syncs), the book record is the one that gets the data and the
 * staging copy is left untouched for the next sync to drop. Each store is
 * rewritten only when something in it actually changed.
 */
async function applyPatchesToRedis(patches: StockPatch[]): Promise<{ touched: number; touchedSuggested: number }> {
  if (patches.length === 0) return { touched: 0, touchedSuggested: 0 };
  const redis = await getRedis();
  const raw = await redis.get("pm:stocks");
  // An unreadable pm:stocks means we can't tell book from staging — do
  // nothing rather than risk writing a book name's data onto a staging record.
  if (!raw) return { touched: 0, touchedSuggested: 0 };
  const stocks = JSON.parse(raw) as Stock[];

  let suggested: SuggestedStock[] = [];
  try {
    const sugRaw = await redis.get(SUGGESTED_STOCKS_KEY);
    const parsed = sugRaw ? JSON.parse(sugRaw) : [];
    if (Array.isArray(parsed)) suggested = parsed as SuggestedStock[];
  } catch {
    suggested = [];
  }

  let touched = 0;
  let touchedSuggested = 0;
  const byTicker = new Map<string, Stock>();
  for (const s of stocks) byTicker.set(s.ticker, s);
  const suggestedByTicker = new Map<string, SuggestedStock>();
  for (const s of suggested) suggestedByTicker.set(s.ticker, s);

  for (const p of patches) {
    const inBook = byTicker.get(p.ticker);
    const s = inBook ?? suggestedByTicker.get(p.ticker);
    if (!s) continue;
    // Field merge.
    if (Object.keys(p.fields).length > 0) {
      Object.assign(s, p.fields);
      if (inBook) touched += 1;
      else touchedSuggested += 1;
    }
    // Score updates.
    if (p.scoreUpdates && p.scoreUpdates.length > 0) {
      const nextScores = { ...s.scores };
      for (const su of p.scoreUpdates) {
        nextScores[su.key as ScoreKey] = su.value;
      }
      s.scores = nextScores;
    }
  }
  if (touched > 0) await redis.set("pm:stocks", JSON.stringify(stocks));
  if (touchedSuggested > 0) await redis.set(SUGGESTED_STOCKS_KEY, JSON.stringify(suggested));
  return { touched, touchedSuggested };
}

async function readStocks(): Promise<Stock[]> {
  try {
    const redis = await getRedis();
    const raw = await redis.get("pm:stocks");
    if (!raw) return [];
    return JSON.parse(raw) as Stock[];
  } catch {
    return [];
  }
}

/**
 * The pool the PROVIDER ingests match against: the book plus the Suggested
 * staging records. A suggested name is exported to SIA / MarketEdge / BoostedAI
 * alongside the watchlist, so its rows have to land somewhere — without this
 * they were parsed, counted as unmatched, and dropped.
 *
 * Book records come first so a ticker present in both matches the book.
 * Deliberately NOT used by the book-only paths (street takeaways, coverage
 * scoping): staging names stay out of those.
 */
async function readStocksWithSuggested(): Promise<Stock[]> {
  const [book, suggested] = await Promise.all([readStocks(), readSuggestedRecords()]);
  const seen = new Set(book.map((s) => s.ticker));
  return [...book, ...suggested.filter((s) => !seen.has(s.ticker))];
}

/** Drop staging records from a mixed pool. */
function bookOnly(stocks: Stock[]): Stock[] {
  return stocks.filter(isBookStock);
}

async function readSuggestedRecords(): Promise<SuggestedStock[]> {
  try {
    const raw = await (await getRedis()).get(SUGGESTED_STOCKS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as SuggestedStock[]) : [];
  } catch {
    return [];
  }
}

// ── Strategist attachments — direct write to pm:attachments ────────

type AttachmentManifestEntry = {
  id: string;
  label: string;
  section: string;
  addedAt: string;
};

/** Pick the manifest id (and thus Blob path) for a strategist attachment.
 *  Two FIXED author slots — a file naming "Newton" (Mark Newton) or "Lee"
 *  (Tom Lee) reuses a stable id, so a fresh presentation OVERWRITES the prior
 *  one (the dropbox holds at most one of each). Anything else gets a unique
 *  id and appends to the general Strategist dropbox as before. */
function strategistSlotId(label: string): string {
  const l = label.toLowerCase();
  if (/\bnewton\b/.test(l)) return "strategist-newton";
  if (/\blee\b/.test(l)) return "strategist-lee";
  return `inbox-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Append (or, for an author slot, OVERWRITE) a strategist attachment in the
 *  Brief's dropbox. Lightweight manifest in pm:attachments (Redis); the
 *  per-file dataUrl is archived in Vercel Blob at attachments/<id> (no longer
 *  Redis — multi-MB base64 was an OOM source). */
async function addStrategistAttachment(dataUrl: string, label: string): Promise<{ id: string }> {
  const redis = await getRedis();
  const id = strategistSlotId(label);
  // 1) per-file payload → Blob. A fixed author-slot id maps to a stable path
  //    (putDataUrl defaults to allowOverwrite), so it replaces the old file.
  await putDataUrl(`attachments/${id}`, dataUrl);
  // 2) manifest: drop any existing entry with this id (the author slot being
  //    replaced), then append the fresh one.
  const raw = await redis.get("pm:attachments");
  const existing: AttachmentManifestEntry[] = raw ? JSON.parse(raw) : [];
  const entry: AttachmentManifestEntry = {
    id,
    label: label.slice(0, 200),
    section: "strategistReports",
    addedAt: new Date().toISOString(),
  };
  await redis.set("pm:attachments", JSON.stringify([...existing.filter((e) => e.id !== id), entry]));
  return { id };
}

// ── Strategist notes (Newton / Lee body-text email) ────────────────

/** The RBC work-email system appends a bilingual compliance footer
 *  (unsubscribe + confidentiality, EN then FR) to EVERY outbound email — it
 *  can't be removed at compose time. Truncate at the first marker so only the
 *  pasted report text is stored; each block gets its own marker so the note
 *  survives even if the mail system reorders or drops one of them. Matching
 *  is case-insensitive on distinctive full phrases — generic separators like
 *  underscore rules are deliberately NOT markers, since a pasted report could
 *  plausibly contain one. */
const EMAIL_FOOTER_MARKERS = [
  "respecting your privacy and preferences for electronic communications",
  "this email may be privileged and/or confidential",
  "le respect de votre vie privée et de vos préférences",
  "ce courrier électronique est confidentiel et protégé",
];

export function stripEmailFooter(text: string): { text: string; stripped: boolean } {
  const lower = text.toLowerCase();
  let cut = text.length;
  for (const marker of EMAIL_FOOTER_MARKERS) {
    const i = lower.indexOf(marker);
    if (i >= 0 && i < cut) cut = i;
  }
  if (cut === text.length) return { text: text.trim(), stripped: false };
  // Drop any separator line ("____", "--", whitespace) left dangling just
  // above the footer.
  return { text: text.slice(0, cut).replace(/[\s_\-–—*]+$/, "").trim(), stripped: true };
}

/**
 * A strategy / technical / currency report from RBC, JPM or another firm
 * ("Strategy: RBC – …", "Technical: JPM – …", "FX: Other – …"). The PDF's
 * text layer is read locally (an image-only PDF is handed to the model as a
 * document instead); a pasted email body works too. One model call writes the
 * short and the full summary; the text goes to Blob and the record to its own
 * Redis key, kept a year. Writes nothing else — no score, no model, no brief.
 */
export async function handleStrategyReport(subject: string, bodyText: string, dataUrl?: string): Promise<DispatchResult> {
  const kind: InboxKind = "strategy-report";
  const parsed = parseReportSubject(subject.trim().replace(/^(?:\s*(?:fw|fwd|re|tr|wg|aw|rv)\s*:\s*)+/i, ""));
  if (!parsed) return { ok: false, kind, status: 400, message: "Subject is not a Strategy: / Technical: / FX: report" };

  let text = "";
  let source: "pdf" | "body" | "image" = "body";
  let pdfForModel: string | undefined;
  let imageForModel: string | undefined;
  let pageTexts: string[] = [];
  const detail: Record<string, unknown> = { firm: parsed.firm, reportKind: parsed.kind };

  if (dataUrl && isPdfDataUrl(dataUrl)) {
    source = "pdf";
    try {
      const pdf = await extractPdfText(dataUrl, 0);
      text = pdf.text;
      detail.pages = pdf.totalPages;
      pageTexts = await extractPdfPageTexts(dataUrl).catch(() => []);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, kind, status: 400, message: `Report PDF could not be parsed: ${msg}` };
    }
    // The model reads the PDF as pages (text AND charts); the text layer is kept for the archive and as the fallback.
    pdfForModel = dataUrl;
    if (text.length < 200) {
      text = "";
      detail.imageOnly = true;
    }
  } else if (dataUrl && isImageDataUrl(dataUrl)) {
    // A screenshot or photo of the report (SIA's Asset Class Rank arrives this way): read as a picture.
    if (!REPORT_IMAGE_RE.test(dataUrl)) return { ok: false, kind, status: 400, message: "That picture type cannot be read. Send a PNG or JPEG screenshot, or the PDF." };
    source = "image";
    imageForModel = dataUrl;
    detail.image = true;
  } else {
    const stripped = stripEmailFooter((bodyText ?? "").trim());
    text = stripped.text;
    if (text.length < 200) {
      return { ok: false, kind, status: 400, message: `Report email had no usable content (${text.length} chars) — attach the PDF or a screenshot, or paste the report text into the body.` };
    }
  }

  const res = await fileStrategistReport({
    parsed, subject, text, source, today: easternToday(), pdfDataUrl: pdfForModel, imageDataUrl: imageForModel,
    ...(typeof detail.pages === "number" ? { pages: detail.pages } : {}),
    tailText: (fromPage) => pageTexts.slice(fromPage).map((t) => t.trim()).filter(Boolean).join("\n\n"),
  });
  if (!res.ok) return { ok: false, kind, status: 500, message: res.error };
  const r = res.report;
  const who = [r.firm === "Other" ? r.firmName || "Other" : r.firm, r.author].filter(Boolean).join(" · ");
  detail.id = r.id;
  detail.date = r.date;
  if (res.repaired) return { ok: true, kind, message: `${who}: summary added to the report already on file (${r.date}, "${r.title}") · stance: ${r.summary?.stance ?? "not stated"}`, detail };
  if (res.duplicate && !r.summary) return { ok: true, kind, message: `${who}: on file WITHOUT a summary, and reading it failed again (${r.summaryError ?? "summary unavailable"})`, detail };
  if (res.duplicate) return { ok: true, kind, message: `${who}: already on file (${r.date}, "${r.title}") — not stored twice`, detail };
  if (r.summary?.charts?.length) detail.charts = r.summary.charts.length;
  if (r.readPages && r.pages && r.readPages < r.pages) detail.readAsPages = `${r.readPages} of ${r.pages}`;
  const tail = r.summary ? `stance: ${r.summary.stance}` : `stored WITHOUT a summary (${r.summaryError ?? "summary unavailable"})`;
  return { ok: true, kind, message: `${who} ${r.kind} report filed for ${r.date} — "${r.title}" · ${tail}`, detail };
}

/** "Fund: FID5982" / "Fund report: FID5982 – Morningstar" → the fund code; null when the subject is not one. */
export function fundReportCode(subject: string): string | null {
  const m = /^fund(?:\s+report)?\s*[:\-–—]\s*([A-Za-z0-9.\-]{2,14})\b/i.exec(subject.trim());
  return m ? m[1].toUpperCase() : null;
}

/**
 * A Morningstar fund report for one fund (PDF). Read as page images, checked,
 * then filed onto that fund's record (pm:stocks, one record) with the full
 * extraction kept in pm:fund-reports. Refused when it is for another fund or
 * its holdings do not add up. Never touches a model, a position or a score.
 */
export async function handleFundReport(code: string, dataUrl: string | undefined, filename?: string): Promise<DispatchResult> {
  const kind: InboxKind = "fund-report";
  if (!code) return { ok: false, kind, status: 400, message: "No fund code in the subject. Use \"Fund: <CODE>\", e.g. \"Fund: FID5982\"." };
  if (!dataUrl || !isPdfDataUrl(dataUrl)) return { ok: false, kind, status: 400, message: "A fund report needs the Morningstar PDF attached." };
  const res = await fileFundReport({ code, pdfDataUrl: dataUrl, fileName: filename, confirm: true });
  if (!res.ok) return { ok: false, kind, status: 400, message: res.error, detail: { code, issues: res.issues ?? [] } };
  return { ok: true, kind, message: describeFundReport(res), detail: { code, ticker: res.ticker, mode: res.mode, holdingsAsOf: res.report.holdingsAsOf ?? null, unresolved: res.unresolved } };
}

/** Fundstrat's daily notes always end with the SAME two disclosure pages.
 *  They carry no market content and would otherwise be fed to the Morning
 *  Brief prompt as if they were part of Newton's or Lee's view. */
const DISCLOSURE_PAGES = 2;

/**
 * Store a Fundstrat daily note into pm:market.strategistNotes — the exact
 * field the Brief's manual paste UI writes — plus the rolling 30-day history
 * via appendStrategistNote (same pairing as the PUT /api/kv/market path, so
 * the two entry points stay equivalent).
 *
 * TWO input shapes, both supported:
 *   - PDF attachment (preferred): the report is forwarded unedited. The text
 *     layer is read locally with pdf.js — no Anthropic spend — and the last
 *     DISCLOSURE_PAGES pages are dropped. Charts are not interpreted; text
 *     only, which is what the manual paste produced anyway.
 *   - Email body: the pasted text, with the RBC compliance footer stripped.
 *     Kept as the fallback for a note that arrives without the PDF.
 *
 * Date: an ISO YYYY-MM-DD anywhere in the subject wins ("Lee 2026-09-01"
 * backfills a note sent late); otherwise today's EASTERN date, matching the
 * "done today" check in the Brief UI.
 *
 * Timing tags are preserved if already set and defaulted otherwise to each
 * strategist's documented pattern (Newton → prior-close, Lee → pre-market);
 * the UI selector remains the override.
 */
async function handleStrategistNote(
  strategist: "newton" | "lee",
  bodyText: string,
  subject: string,
  dataUrl?: string,
): Promise<DispatchResult> {
  const kind: InboxKind = strategist === "newton" ? "newton-note" : "lee-note";
  const who = strategist === "newton" ? "Newton" : "Lee";

  let text = "";
  let sourceNote = "";
  const detail: Record<string, unknown> = { strategist };

  if (dataUrl && isPdfDataUrl(dataUrl)) {
    let pdf;
    try {
      pdf = await extractPdfText(dataUrl, DISCLOSURE_PAGES);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, kind, status: 400, message: `${who} PDF could not be parsed: ${msg}` };
    }
    text = pdf.text;
    detail.totalPages = pdf.totalPages;
    detail.usedPages = pdf.usedPages;
    detail.droppedPages = pdf.droppedPages;
    // An image-only PDF (no text layer) extracts to nothing. Say so plainly
    // rather than storing an empty note — the fallback is to paste the text.
    if (text.length < 100) {
      return {
        ok: false,
        kind,
        status: 400,
        message:
          `${who} PDF yielded almost no text (${text.length} chars from ${pdf.usedPages} of ${pdf.totalPages} pages). ` +
          `It's likely image-only with no text layer — paste the report text into the email body instead.`,
      };
    }
    sourceNote =
      pdf.droppedPages > 0
        ? `PDF pages 1-${pdf.usedPages} of ${pdf.totalPages}, last ${pdf.droppedPages} disclosure pages dropped`
        : `PDF, all ${pdf.totalPages} pages (too short to trim disclosures)`;
    detail.source = "pdf";
  } else {
    const stripped = stripEmailFooter((bodyText ?? "").trim());
    text = stripped.text;
    detail.footerStripped = stripped.stripped;
    detail.source = "body";
    // A real note is hundreds of words; a short body means neither a PDF nor
    // a paste made it into the email. Refuse (4xx = permanent, so the Apps
    // Script never retry-loops it).
    if (text.length < 100) {
      return {
        ok: false,
        kind,
        status: 400,
        message: `${who} email had no usable content (${text.length} chars) — attach the report PDF, or paste its text into the body.`,
      };
    }
    sourceNote = stripped.stripped ? "email body, compliance footer stripped" : "email body";
  }

  const date = subject.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? easternToday();

  // Read-modify-write pm:market, merging BOTH levels: the top-level blob and
  // the nested strategistNotes object, so the other strategist's note and
  // every unrelated market field survive. Missing-key fallback mirrors the
  // PUT /api/kv/market route (defaultMarketData), not an empty object.
  const redis = await getRedis();
  const raw = await redis.get("pm:market");
  const market = raw ? (JSON.parse(raw) as Record<string, unknown>) : { ...defaultMarketData } as Record<string, unknown>;
  const prev = (market.strategistNotes ?? {}) as Record<string, unknown>;
  const strategistNotes =
    strategist === "newton"
      ? { ...prev, newton: text, newtonDate: date, newtonTiming: prev.newtonTiming ?? "prior-close" }
      : { ...prev, lee: text, leeDate: date, leeTiming: prev.leeTiming ?? "pre-market" };
  await redis.set("pm:market", JSON.stringify({ ...market, strategistNotes }));

  // Rolling 30-day history — best-effort, same as the kv/market PUT path.
  await appendStrategistNote(strategist, text, date).catch((err) =>
    console.error(`[Inbox] ${who} note history append failed:`, err),
  );

  // Lee's note carries the Fundstrat Large-Cap / SMID Core lists — apply a
  // newer list to the Research tab. Best-effort: a failure here must never
  // fail the note itself, which is already stored.
  let coreNote = "";
  if (strategist === "lee") {
    try {
      const core = await syncCoreListsFromLeeNote(text);
      if (core.length > 0) {
        detail.coreLists = core;
        coreNote = ` ${describeCoreSync(core)}.`;
      }
    } catch (err) {
      console.error("[Inbox] Lee core-list sync failed:", err);
    }
  }

  const words = text.split(/\s+/).length;
  detail.date = date;
  detail.words = words;
  detail.chars = text.length;
  return {
    ok: true,
    kind,
    message: `${who} note stored for ${date} (${words} words from ${sourceNote}). It will feed the next Morning Brief.${coreNote}`,
    detail,
  };
}

// ── Street Takeaways (FactSet body-text email) ─────────────────────

/**
 * Parse a FactSet "Street Takeaways" alert and file it against the ticker.
 * Body-text only (these emails carry no attachment). Scoped to the book:
 * a name we don't own or watch is skipped cleanly rather than stored.
 */
async function handleStreetTakeaways(bodyText: string, subject: string): Promise<DispatchResult> {
  // News flashes are a paragraph, not a multi-page roundup, so the old 200-char
  // floor rejected legitimate items. The guard only needs to catch "the Apps
  // Script forwarded attachments but no body".
  if (!bodyText || bodyText.trim().length < 120) {
    return {
      ok: false,
      kind: "street-takeaways",
      status: 400,
      message: "FactSet alert had no readable body text (the Apps Script must forward the body, not just attachments).",
    };
  }
  // FactSet's own identifier first ("Primary Identifiers: IBM-US" on the
  // earnings alerts, "Related Identifiers:" on the news flashes). A manual
  // "News: AVGO …" forward carries neither, so the subject convention is the
  // fallback — it is the only ticker such an email has.
  const identifier = extractPrimaryIdentifier(bodyText) ?? subjectTicker(subject);
  if (!identifier) {
    return {
      ok: false,
      kind: "street-takeaways",
      status: 400,
      message:
        "Couldn't find a ticker: no FactSet identifier (e.g. 'Related Identifiers: AVGO-US') in the body, and the subject doesn't use the 'News: <TICKER> …' convention.",
    };
  }
  const stocks = await readStocks();
  const bookTickers = stocks
    .filter((s) => s.bucket === "Portfolio" || s.bucket === "Watchlist")
    .map((s) => s.ticker)
    .filter(Boolean);
  const ticker = factsetIdToTicker(identifier, bookTickers);
  if (!ticker) {
    // Phase 2: a THEME BELLWETHER (not in the book) is kept as theme evidence
    // in its own store — never in pm:street-takeaways. Previews are skipped.
    const bellwethers = await bellwetherTickers().catch(() => [] as string[]);
    const bw = bellwethers.length ? factsetIdToTicker(identifier, bellwethers) : null;
    if (bw && !isEarningsPreview(subject, bodyText)) {
      const parsedBw = await parseStreetTakeaway(bodyText, subject);
      const ev = { ...parsedBw, id: `te-${bw.toUpperCase()}-${parsedBw.date}-${Date.now()}`, ticker: bw.toUpperCase(), ingestedAt: new Date().toISOString(), subject };
      const { count } = await appendThemeEvidence(ev);
      return {
        ok: true,
        kind: "street-takeaways",
        status: 200,
        message: `Theme bellwether ${bw.toUpperCase()}: ${factsetKindLabel(ev as StreetTakeaway)} filed as theme evidence (${count} on file).`,
        detail: { ticker: bw.toUpperCase(), bellwether: true, count },
      };
    }
    return {
      ok: true,
      kind: "street-takeaways",
      status: 200,
      message: `Skipped ${identifier} — not in the Portfolio or Watchlist.`,
      detail: { identifier, skipped: true },
    };
  }

  // Earnings PREVIEWS (expectations, not results) go to their own store —
  // read against the results schema they would be filed as actuals.
  if (isEarningsPreview(subject, bodyText)) {
    const p = await parseEarningsPreview(bodyText);
    const preview: EarningsPreview = {
      ...p,
      id: `pv-${ticker.toUpperCase()}-${p.date}-${Date.now()}`,
      ticker: ticker.toUpperCase(),
      subject,
      ingestedAt: new Date().toISOString(),
    };
    const { replaced, count } = await appendPreview(preview);
    return {
      ok: true,
      kind: "street-takeaways",
      status: 200,
      message: `Earnings preview ${replaced ? "replaced the earlier copy" : "filed"}: ${describePreview(preview)}`,
      detail: { ticker: preview.ticker, alertKind: "preview", count, lines: preview.lines.length },
    };
  }

  const parsed = await parseStreetTakeaway(bodyText, subject);
  const entry: StreetTakeaway = {
    ...parsed,
    id: `st-${ticker.toUpperCase()}-${parsed.date}-${Date.now()}`,
    ticker: ticker.toUpperCase(),
    ingestedAt: new Date().toISOString(),
    subject,
  };
  const { added, replaced, count } = await appendStreetTakeaway(entry);
  // Earnings-comparison watcher: runs AFTER the response (agents key), so a
  // watcher problem can never fail or slow the ingest. It never throws.
  if (added && (entry.kind === "metrics" || entry.kind === "news")) {
    after(async () => {
      if (entry.kind === "metrics") await runEarningsCompare(entry);
      // Phase 2: a results recap or a news item for a name with a thesis
      // opens a thesis review now instead of waiting for the nightly sweep
      // (main key, hash-gated — unchanged facts cost nothing; a name without
      // a thesis returns before any model call). Proposes only; the PM signs.
      try {
        const r = await reviewThesis(entry.ticker);
        if (r.error && r.error !== "no thesis on file") console.warn(`[Inbox] thesis review ${entry.ticker}: ${r.error}`);
      } catch (e) {
        console.warn(`[Inbox] thesis review ${entry.ticker} failed:`, e);
      }
    });
  }
  // Phase 3 reconcile: any new FactSet alert squares a provisional
  // holdings-watch explanation for the same name (agents key, after the
  // response; returns at once when nothing is waiting). Never throws.
  if (added) after(() => reconcileHoldingsEvents(entry).then(() => undefined));
  const label = factsetKindLabel(entry);
  return {
    ok: true,
    kind: "street-takeaways",
    status: 200,
    message: added
      ? `${label} ${replaced ? "replaced the earlier same-quarter entry" : "filed"}: ${describeTakeaway(entry)}`
      : `${label} for ${entry.ticker} (${entry.date}) already on file — skipped duplicate.`,
    detail: { ticker: entry.ticker, added, count, alertKind: entry.kind, firms: entry.firms.length },
  };
}

// ── Public dispatch result ─────────────────────────────────────────

export type DispatchResult = {
  ok: boolean;
  kind: InboxKind;
  /** One-line summary for the inbox-log + the route response. */
  message: string;
  /** When ok=true and we touched user data, this carries the bookkeeping. */
  detail?: Record<string, unknown>;
  /** HTTP status the route should return. */
  status?: number;
};

// ── Handlers ───────────────────────────────────────────────────────

/**
 * Record one reading per HELD name into pm:sia-history.
 *
 * Held names only: the point of the log is "is one of MY names rolling
 * over?", and logging all 566 universe rows weekly would grow the key without
 * serving that. Failures are swallowed — a monitoring log must never fail an
 * ingest that has already written the scores.
 */
async function logSiaHistory(
  ranked: Array<{ ticker: string; smax?: number; percentile?: number; rank?: number; universeSize?: number }>,
  stocks: Stock[],
  universeMode: boolean,
): Promise<string> {
  try {
    // SAME match rule as applySiaEntries: an index export must use exact
    // ticker identity, or the S&P's Loews (L) is logged as Loblaw (L.TO).
    const matches = universeMode ? tickersEqual : sameCompanyLoose;
    const readings: Record<string, { smax?: number; percentile?: number; rank?: number; universeSize?: number }> = {};
    for (const r of ranked) {
      const held = stocks.find((s) => matches(s.ticker, r.ticker));
      if (!held) continue;
      readings[held.ticker.toUpperCase()] = {
        smax: r.smax,
        percentile: r.percentile,
        rank: r.rank,
        universeSize: r.universeSize,
      };
    }
    const res = await appendSiaHistory(readings);
    return res.appended > 0 ? ` · logged ${res.appended} history readings` : "";
  } catch (e) {
    console.error("[Inbox] sia-history append failed (continuing):", e);
    return "";
  }
}

async function handleSia(att: AttachmentInput, label: string): Promise<DispatchResult> {
  // Routing by content, NOT by MIME label: image/PDF → vision path;
  // ANYTHING ELSE → attempt CSV. We don't trust the MIME type because
  // mail clients tag a .csv inconsistently (text/csv, text/plain,
  // application/vnd.ms-excel, or — very common from Outlook —
  // application/octet-stream). CSV is the preferred path anyway (instant,
  // $0, 100% reliable); if the bytes genuinely aren't a SIA CSV, the
  // parser reports a clear error.
  if (!isImageDataUrl(att.dataUrl) && !isPdfDataUrl(att.dataUrl)) {
    const text = decodeBase64DataUrl(att.dataUrl);
    const parsed = parseSiaCsv(text);
    if (parsed.errors.length > 0) {
      return { ok: false, kind: "sia", status: 400, message: `SIA attachment isn't a readable CSV (${parsed.errors.join("; ")}). Expecting a SIA CSV export, a screenshot (PNG/JPG), or a PDF.` };
    }
    // Book + Suggested staging records: the SIA export covers both lists.
    const stocks = await readStocksWithSuggested();
    const expected = stocks.filter(isScoreable);
    // A full-index export (S&P 500 / TSX) also feeds the universe snapshot
    // store, which is the ONLY place the non-held rows survive — applySiaEntries
    // drops them by design. Held names keep patching exactly as before.
    // Either big enough to be self-evidently an index, or it says which index
    // it is. The TSX 60 is only the latter.
    const named = isNamedUniverseExport(label);
    // Third form of evidence. An unedited SIA download is called
    // "tableExport-7.csv", so it names no index, and the TSX 60 sits far under
    // the row gate — the two existing tests both miss it and its non-held rows
    // were being discarded in silence. A complete 1..N ranked block is an
    // index cut; a holdings report carries scattered universe ranks instead.
    const completeCut = looksLikeCompleteIndexCut(parsed.ranked.map((r) => r.rank));
    const isUniverse = parsed.rows.length >= UNIVERSE_MIN_ROWS || named || completeCut;
    const { patches, summary } = applySiaEntries(expected, parsed.rows, new Date().toISOString(), stocks, isUniverse);
    const { touched } = await applyPatchesToRedis(patches);
    let snapshotNote = "";
    if (isUniverse) {
      const rows: Record<string, SiaRow> = {};
      for (const r of parsed.ranked) {
        const { ticker, ...rest } = r;
        rows[ticker.toUpperCase()] = rest;
      }
      const snap = await writeSiaSnapshot(rows, { named: named || completeCut });
      snapshotNote = snap.written
        ? ` · universe snapshot ${snap.date} (${snap.tickers} tickers${snap.merged ? ", merged" : ""})`
        : ` · snapshot skipped (${snap.reason})`;
    } else {
      // Say so out loud. These rows are dropped by design, but a silent drop
      // is how a whole index went missing from the suggested watchlist.
      const dropped = summary.rowsParsed - summary.matched;
      if (dropped > 0) snapshotNote = ` · held names only — ${dropped} other rows not stored (not recognised as an index export)`;
    }
    // Log this week's reading for the names the PM holds. Monitoring only —
    // nothing here touches a score. First reading of the day wins, so the
    // holdings exports (which carry SIA's percentile) take precedence over the
    // index exports (which carry rank) when both cover the same name.
    // Book only, deliberately: pm:sia-history is the drift evidence for names
    // the PM actually tracks, and CLAUDE.md keeps its scope tight. A staging
    // name gets its SMAX on the record; it just doesn't accrue history until
    // it's promoted.
    const histNote = await logSiaHistory(parsed.ranked, bookOnly(stocks), isUniverse);
    return {
      ok: true,
      kind: "sia",
      message: `SIA CSV: ${summary.matched} matched / ${summary.rowsParsed} rows · ${summary.updated} updated${summary.expectedButMissing.length ? ` · ${summary.expectedButMissing.length} expected names missing` : ""}${snapshotNote}${histNote}.`,
      detail: { label, source: "csv", summary, touched },
    };
  }
  const { entries, cached } = await extractSiaFromAttachments([att]);
  const stocks = await readStocksWithSuggested();
  const expected = stocks.filter(isScoreable);
  // Pass full pm:stocks pool so held ETFs/funds in the screenshot drop
  // out of "unmatched" silently (they don't feed relativeStrength).
  const { patches, summary } = applySiaEntries(expected, entries, new Date().toISOString(), stocks);
  const { touched } = await applyPatchesToRedis(patches);
  return {
    ok: true,
    kind: "sia",
    message: `SIA${cached ? " (cached)" : ""}: ${summary.matched} matched · ${summary.updated} updated${summary.inScreenshotButUnreadable.length ? ` · ${summary.inScreenshotButUnreadable.length} unreadable` : ""}${summary.expectedButMissing.length ? ` · ${summary.expectedButMissing.length} expected names missing` : ""}.`,
    detail: { label, source: "vision", cached, summary, touched },
  };
}

async function handleBoosted(att: AttachmentInput, label: string): Promise<DispatchResult> {
  // Route by content: image/PDF → vision; anything else → CSV (preferred:
  // the Boosted.ai unified-data export is more reliable than a screenshot).
  // MIME is untrusted (mail clients tag a .csv inconsistently).
  if (!isImageDataUrl(att.dataUrl) && !isPdfDataUrl(att.dataUrl)) {
    const text = decodeBase64DataUrl(att.dataUrl);
    const parsed = parseBoostedCsv(text);
    if (parsed.errors.length > 0) {
      return { ok: false, kind: "boosted", status: 400, message: `BoostedAI attachment isn't a readable CSV (${parsed.errors.join("; ")}). Expecting the Boosted.ai unified-data CSV export, a screenshot (PNG/JPG), or a PDF.` };
    }
    const stocks = await readStocksWithSuggested();
    const expected = stocks.filter(isScoreable);
    const { patches, summary } = applyBoostedEntries(expected, parsed.rows, new Date().toISOString(), stocks);
    const { touched } = await applyPatchesToRedis(patches);
    return {
      ok: true,
      kind: "boosted",
      message: `BoostedAI CSV: ${summary.matched} matched / ${summary.rowsParsed} rows · ${summary.updated} updated${summary.expectedButMissing.length ? ` · ${summary.expectedButMissing.length} expected names missing` : ""}.`,
      detail: { label, source: "csv", summary, touched },
    };
  }
  const { entries, cached } = await extractBoostedFromAttachments([att]);
  const stocks = await readStocksWithSuggested();
  const expected = stocks.filter(isScoreable);
  const { patches, summary } = applyBoostedEntries(expected, entries, new Date().toISOString(), stocks);
  const { touched } = await applyPatchesToRedis(patches);
  return {
    ok: true,
    kind: "boosted",
    message: `BoostedAI${cached ? " (cached)" : ""}: ${summary.matched} matched · ${summary.updated} updated${summary.inScreenshotButUnreadable.length ? ` · ${summary.inScreenshotButUnreadable.length} unreadable` : ""}${summary.expectedButMissing.length ? ` · ${summary.expectedButMissing.length} expected names missing` : ""}.`,
    detail: { label, source: "vision", cached, summary, touched },
  };
}

async function handleMarketEdge(att: AttachmentInput, label: string): Promise<DispatchResult> {
  // MarketEdge is CSV-only. Attempt to parse regardless of MIME label —
  // mail clients tag a .csv inconsistently (often application/octet-stream
  // from Outlook). If it's an image or other non-CSV, the parser reports a
  // clear "missing Symbol column" error.
  if (isImageDataUrl(att.dataUrl) || isPdfDataUrl(att.dataUrl)) {
    return { ok: false, kind: "marketedge", status: 400, message: "MarketEdge expects the ChartScout Likes CSV export — got an image/PDF instead." };
  }
  const text = decodeBase64DataUrl(att.dataUrl);
  const parsed = parseMarketEdgeCsv(text);
  if (parsed.errors.length > 0) {
    return { ok: false, kind: "marketedge", status: 400, message: `MarketEdge attachment isn't a readable CSV (${parsed.errors.join("; ")}). Expecting the ChartScout Likes CSV export.` };
  }
  const stocks = await readStocksWithSuggested();
  const { patches, summary } = applyMarketEdgeRows(stocks, parsed.rows);
  const { touched } = await applyPatchesToRedis(patches);
  return {
    ok: true,
    kind: "marketedge",
    message: `MarketEdge CSV: ${summary.matched} matched / ${summary.rowsParsed} rows · ${summary.updated} updated.`,
    detail: { label, summary, touched },
  };
}

/**
 * RBC EQUATE rank sheet → pm:equate:{region} (+ the Research list).
 *
 * Stores the parsed rows rather than folding them straight into the CANDIDATE
 * list. The three sheets arrive as separate emails/attachments, and the
 * candidate merge needs to know which sources reported in one pass — merging
 * per-file would make each arrival look like a week where only that source
 * reported, and every other source's names would appear to have fallen off.
 * The weekly refresh reads these stores and merges once.
 *
 * The RESEARCH list is different and IS written here. equateCad / equateUsd
 * are per-source lists with no cross-source pass to wait for, and the merge
 * already carries its own replace/additive safety, so the top decile lands as
 * soon as the sheet does. This replaced a vision parse of the Equate PDF's
 * CORE 40 model portfolio: same two lists, deterministic source, no tokens.
 */
async function handleEquate(att: AttachmentInput, label: string): Promise<DispatchResult> {
  if (isImageDataUrl(att.dataUrl) || isPdfDataUrl(att.dataUrl)) {
    return { ok: false, kind: "equate", status: 400, message: "EQUATE expects the .xlsx rank sheet — got an image/PDF instead." };
  }
  try {
    const XLSX = await import("xlsx");
    const b64 = att.dataUrl.includes(",") ? att.dataUrl.split(",")[1] : att.dataUrl;
    const wb = XLSX.read(Buffer.from(b64, "base64"), { type: "buffer" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
    // Sheet name is the most reliable descriptor ("RBC EQUATE US All Cap");
    // fall back to the filename/subject.
    const sheet = parseEquateRows(rows, `${wb.SheetNames[0]} ${label}`);
    if (sheet.errors.length > 0) {
      return { ok: false, kind: "equate", status: 400, message: `EQUATE sheet unreadable (${sheet.errors.join("; ")}).` };
    }
    const stored = await writeEquateSheet(sheet);

    // ── Research list: the top decile becomes equateCad / equateUsd ──
    // Read-modify-write through the SAME merge the scrape path used, so the
    // rest of pm:research is preserved verbatim and the replace/additive
    // safety threshold still applies. Removals are deliberately NOT logged to
    // the Change Monitor: a name leaving the top decile is ordinary weekly
    // churn (~10% of the list), and the Conviction board already tracks each
    // name's rank directly. Large Cap is a subset of All Cap — it must never
    // overwrite the list.
    let researchSummary: ResearchMergeSummary | undefined;
    if (!sheet.largeCapOnly) {
      try {
        const researchRows = equateResearchRows(sheet);
        const source: ResearchSourceKey = sheet.region === "canada" ? "rbc-equate-cad" : "rbc-equate-usd";
        const state = await readResearch();
        const { nextState, summary } = applyResearchEntries(state, source, researchRows);
        await writeResearch(nextState);
        researchSummary = summary;
      } catch (e) {
        // The ranks are already stored; a research-merge failure must not fail
        // the ingest or lose the sheet.
        console.error("[Inbox] EQUATE research merge failed (ranks still stored):", e);
      }
    }

    const researchLabel = researchSummary
      ? ` · Research list: ${researchSummary.rowsParsed} top-decile names (${researchSummary.matched} held, ${researchSummary.added} new${researchSummary.mode === "additive" ? `, ⚠ additive: ${researchSummary.fallbackReason ?? "same-day re-ingest"}` : ""})`
      : "";
    return {
      ok: true,
      kind: "equate",
      message: `EQUATE ${sheet.region === "canada" ? "Canada" : "US"}${sheet.largeCapOnly ? " Large Cap" : " All Cap"}: ${sheet.rows.length} ranks stored${sheet.largeCapOnly ? " (Large Cap is a subset of All Cap — kept for reference, not scored)" : ""}.${researchLabel}`,
      detail: { label, region: sheet.region, largeCapOnly: sheet.largeCapOnly, rows: sheet.rows.length, stored, research: researchSummary },
    };
  } catch (e) {
    return { ok: false, kind: "equate", status: 400, message: `EQUATE sheet could not be read: ${String(e)}` };
  }
}

async function handleStrategist(att: AttachmentInput, label: string): Promise<DispatchResult> {
  if (!isImageDataUrl(att.dataUrl) && !isPdfDataUrl(att.dataUrl)) {
    return { ok: false, kind: "strategist", status: 400, message: "Strategist email expects a PDF or image attachment." };
  }
  const { id } = await addStrategistAttachment(att.dataUrl, label);
  return {
    ok: true,
    kind: "strategist",
    message: `Strategist report stored in the Brief's Analyst / Strategist Reports dropbox (id=${id}).`,
    detail: { label, id },
  };
}

// ── Research list handler (Fundstrat / RBC / Alpha Picks / FEW) ─────

/** Read pm:research, falling back to the default empty state. */
async function readResearch(): Promise<ResearchState> {
  try {
    const redis = await getRedis();
    const raw = await redis.get("pm:research");
    if (!raw) return defaultResearch;
    return JSON.parse(raw) as ResearchState;
  } catch {
    return defaultResearch;
  }
}

/** Read-modify-write helper for pm:research. The dispatcher's research
 *  handler reads the current state, calls applyResearchEntries, and writes
 *  back — so unrelated lists on the blob are preserved verbatim. */
async function writeResearch(state: ResearchState): Promise<void> {
  const redis = await getRedis();
  await redis.set("pm:research", JSON.stringify(state));
}

async function handleResearch(
  source: ResearchSourceKey,
  att: AttachmentInput,
  label: string,
): Promise<DispatchResult> {
  if (!isImageDataUrl(att.dataUrl) && !isPdfDataUrl(att.dataUrl)) {
    return {
      ok: false,
      kind: { kind: "research", source },
      status: 400,
      message: "Research email expects a screenshot (PNG/JPG) or PDF attachment.",
    };
  }
  // The Equate lists are built from the weekly xlsx rank sheets now, so an
  // "Equate CAD / USD" PDF email would clobber a 166-name top-decile list with
  // a 40-name CORE 40 vision read. Refused with a 4xx (not the 5xx the
  // extractResearchEntries backstop would throw) so the Apps Script treats it
  // as a permanent verdict and stops retrying the thread.
  if (source === "rbc-equate-cad" || source === "rbc-equate-usd") {
    return {
      ok: false,
      kind: { kind: "research", source },
      status: 410,
      message: "RBC Equate lists are no longer built from the PDF — they come from the weekly EQUATE xlsx rank sheets (top decile). Forward the 'RBC EQUATE Quantitative Ranks' spreadsheets instead; this PDF was ignored.",
    };
  }
  // Reuse the SAME vision + hash-gated cache the manual /api/research-scrape
  // route uses — re-uploading an unchanged screenshot costs $0.
  const { entries, cached } = await extractResearchEntries(source, [att]);
  const state = await readResearch();
  const { nextState, summary } = applyResearchEntries(state, source, entries);
  await writeResearch(nextState);
  // Record tickers dropped by the replace merge so the Dashboard Change
  // Monitor can surface "dropped from <list>" events. Best-effort.
  if (summary.removedTickers.length > 0) {
    await logResearchRemovals(await getRedis(), summary.removedTickers, source);
  }
  const cachedLabel = cached ? " (cached)" : "";
  const modeLabel = summary.mode === "additive"
    ? (summary.sameDayAccumulate ? " · same-day (accumulated)" : " · ADDITIVE FALLBACK")
    : "";
  const removedLabel = summary.mode === "replace" && summary.removed > 0 ? ` · ${summary.removed} removed` : "";
  const reasonLabel = summary.fallbackReason ? ` ⚠ ${summary.fallbackReason}` : "";
  return {
    ok: true,
    kind: { kind: "research", source },
    message: `${source}${cachedLabel}${modeLabel}: ${summary.matched} matched · ${summary.added} added${removedLabel} / ${summary.rowsParsed} rows.${reasonLabel}`,
    detail: { label, source, cached, summary },
  };
}

// ── Public entry point ─────────────────────────────────────────────

/**
 * Dispatch one inbound email attachment to the appropriate handler. Returns
 * a DispatchResult the route uses for both the HTTP response and the
 * pm:inbox-log entry. Returns `kind: "analyst-report"` UNHANDLED so the
 * caller falls through to the existing analyst-report routing logic.
 *
 * The route is responsible for auth + body parsing; this function is pure
 * dispatch given (kind, attachment).
 */
export async function dispatchInbox(args: {
  kind: InboxKind;
  subject: string;
  filename?: string;
  dataUrl: string;
  /** Plain-text email body. Only body-text kinds (street-takeaways) use it;
   *  every other kind is attachment-driven and ignores it. */
  bodyText?: string;
}): Promise<DispatchResult | null> {
  const label = args.filename || args.subject;
  const att: AttachmentInput = { id: "inbox", label, dataUrl: args.dataUrl };
  // Research kinds arrive as an object — handle them first.
  if (typeof args.kind === "object" && args.kind.kind === "research") {
    return await handleResearch(args.kind.source, att, label);
  }
  switch (args.kind) {
    case "sia":          return await handleSia(att, label);
    case "boosted":      return await handleBoosted(att, label);
    case "marketedge":   return await handleMarketEdge(att, label);
    case "equate":       return await handleEquate(att, label);
    case "strategist":   return await handleStrategist(att, label);
    case "street-takeaways": return await handleStreetTakeaways(args.bodyText ?? "", args.subject);
    case "strategy-report": return await handleStrategyReport(args.subject, args.bodyText ?? "", args.dataUrl);
    case "fund-report": return await handleFundReport(fundReportCode(args.subject.trim().replace(/^(?:\s*(?:fw|fwd|re|tr|wg|aw|rv)\s*:\s*)+/i, "")) ?? "", args.dataUrl, args.filename);
    case "newton-note":  return await handleStrategistNote("newton", args.bodyText ?? "", args.subject, args.dataUrl);
    case "lee-note":     return await handleStrategistNote("lee", args.bodyText ?? "", args.subject, args.dataUrl);
    case "analyst-report": return null;  // existing flow handles this
    case "unknown":      return null;    // existing route returns its "couldn't determine source" error
  }
  // TS-exhaustiveness fallback (the ResearchKind branch was handled above).
  return null;
}
