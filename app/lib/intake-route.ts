/**
 * Where a file dropped on the page belongs, from its NAME (Dec 2026). The
 * drop box turns the answer into the same subject line an email would carry,
 * and the file then goes through the email intake unchanged — one set of
 * rules for both ways in.
 *
 * `routeForFile` is pure. A file whose name says nothing (a Fundstrat PDF is
 * named FND<letters and numbers>, a screenshot "Screenshot 2026-12-01") gets
 * no route: a PDF is then read for its opening text (`routeFromText`), and
 * anything still unplaced is asked about on the page. Nothing is guessed.
 */

import { classifySubject } from "./inbox-dispatch";
import { parseReportSubject } from "./strategist-reports";

export type IntakeRoute = { subject: string; label: string };

/** Report series recognised by words in the file name or in the opening of the document. First match wins. */
const SERIES: { re: RegExp; subject: (name: string) => string; label: string }[] = [
  { re: /canadian\s+compass|mahaffy/i, subject: () => "Strategy: RBC – Canadian Compass", label: "Strategists · Sara Mahaffy (RBC Canadian Compass)" },
  { re: /pulse\s+of\s+the\s+market|calvasina/i, subject: () => "Strategy: RBC – The Pulse of the Market", label: "Strategists · Lori Calvasina (RBC The Pulse of the Market)" },
  { re: /eye\s+on\s+the\s+market|cembalest/i, subject: () => "Strategy: JPM – Eye on the Market", label: "Strategists · Michael Cembalest (J.P. Morgan Eye on the Market)" },
  { re: /lakos|(?:jpm|j\.?p\.?\s?morgan).*(?:us\s+equity\s+strategy|equity\s+outlook)|(?:us\s+equity\s+strategy|equity\s+outlook).*(?:jpm|j\.?p\.?\s?morgan)/i, subject: () => "Strategy: JPM – US Equity Strategy", label: "Strategists · Dubravko Lakos-Bujas (J.P. Morgan US Equity Strategy)" },
  { re: /trend\s*(?:&|and)\s*cycle|the\s+long\s+view|technical\s+market\s+update|portfolio\s+advisory\s+group|sluymer/i, subject: (n) => `Technical: RBC – ${n}`, label: "Technicals · Robert Sluymer (RBC technical, PAG)" },
  { re: /asset\s+class\s+rank|equity\s+action\s+call/i, subject: () => "Strategy: Other – SIA – Equity Action Call", label: "Strategists · SIA equity action call" },
  { re: /bienville/i, subject: (n) => `Strategy: Other – Bienville Capital – ${n}`, label: "Strategists · Bienville Capital" },
  { re: /timmer/i, subject: () => "Strategy: Other – Fidelity – Timmer", label: "Strategists · Jurrien Timmer (Fidelity)" },
  { re: /(?:rbc).*(?:currency|fx\b|foreign\s+exchange)|(?:currency|fx\b|foreign\s+exchange).*(?:rbc)/i, subject: (n) => `FX: RBC – ${n}`, label: "Strategists · RBC FX forecast" },
];

const KIND_LABEL: Record<string, string> = {
  sia: "SIA rankings",
  marketedge: "MarketEdge",
  equate: "RBC Equate rankings",
  "newton-note": "Technicals · Mark Newton (daily note)",
  "lee-note": "Strategists · Tom Lee (daily note)",
  "strategy-report": "Strategists · report",
  "fund-report": "Morningstar fund report",
  strategist: "The Brief's report dropbox",
};
const RESEARCH_LABEL: Record<string, string> = {
  "fundstrat-top": "Fundstrat Large-Cap Top Ideas",
  "fundstrat-bottom": "Fundstrat Large-Cap Bottom Ideas",
  "fundstrat-smid-top": "Fundstrat SMID Top Ideas",
  "fundstrat-smid-bottom": "Fundstrat SMID Bottom Ideas",
  "fundstrat-lc-core-list": "Fundstrat Large-Cap Core List",
  "fundstrat-smid-core-list": "Fundstrat SMID Core List",
  "rbc-focus": "RBC Canadian Focus List",
  "rbc-us-focus": "RBC US Focus List",
  "rbc-cad-smallcap": "RBC Canadian Small Cap Conviction List",
  "rbccm-few": "RBCCM Canadian FEW Portfolio",
  "jpm-us-analyst-focus": "J.P. Morgan US Analyst Focus List",
  "veritas-vlist": "Veritas V-List",
  "seeking-alpha-picks": "Seeking Alpha: Alpha Picks",
};

const THEMATIC_LABEL = "Thematic outlooks (its own block, kept two years, with the full PDF)";
const OUTLOOK_LABEL = "Year-ahead outlooks (kept a year, with the full PDF)";
/** A year next to "outlook" (either order, a few words apart), or "year ahead". */
const OUTLOOK_NAME_RE = /\b20\d\d\b[^.]{0,40}\boutlook\b|\boutlook\b[^.]{0,25}\b20\d\d\b|\byear[\s-]ahead\b/i;

/** The file name without its extension, with underscores read as spaces. */
export function cleanName(filename: string): string {
  return filename
    .replace(/\.(pdf|png|jpe?g|gif|webp|csv|tsv|xlsx?|txt)$/i, "")
    .replace(/\.(pdf|png|jpe?g)$/i, "") // "name.pdf.pdf"
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A report series named in this text (a file name, or the opening of a document). */
function seriesIn(text: string, name: string): IntakeRoute | null {
  const hit = SERIES.find((s) => s.re.test(text));
  return hit ? { subject: hit.subject(name), label: hit.label } : null;
}

/** Where a file belongs, from its name alone. Null when the name does not say. */
export function routeForFile(filename: string): IntakeRoute | null {
  const name = cleanName(filename);
  if (!name) return null;

  // "Strategy - RBC - …" / "Technical - JPM - …" / "FX - RBC - …": a report named the way its email subject would be.
  // Checked first, so "Technical - JPM" is never read as a J.P. Morgan report on a stock called TECHNICAL.
  if (classifySubject(name) === "strategy-report") {
    // "Outlook - RBC - 2027 …": a year-ahead outlook goes to its own shelf, whatever series it names.
    const shelf = parseReportSubject(name)?.kind;
    // "Thematic Outlook - REPORT NAME": its own block, titled by the report name.
    if (shelf === "thematic") return { subject: name, label: THEMATIC_LABEL };
    if (shelf === "outlook") return { subject: name, label: OUTLOOK_LABEL };
    return seriesIn(name, name) ?? { subject: name, label: KIND_LABEL["strategy-report"] };
  }

  // A report on one stock or fund: "AVGO_RBC.pdf", "AVGO JPM.pdf", "FID5982 - Morningstar.pdf".
  const report = /^([A-Za-z0-9.\-]{1,12})[\s\-]+(rbc|jpm|morn|morningstar)\b/i.exec(name);
  if (report && /\.pdf$/i.test(filename)) {
    const firm = /^morn/i.test(report[2]) ? "Morningstar" : report[2].toUpperCase();
    return { subject: `Analyst Report: ${report[1].toUpperCase()}`, label: `${firm} report on ${report[1].toUpperCase()}` };
  }

  // A year-ahead outlook named by the firm ("JPM 2027 US Equity Outlook", "RBC Year Ahead 2027"): a year beside
  // the word outlook, or "year ahead". Checked before the report series, so a strategist's annual outlook goes
  // to the outlooks shelf and their regular notes stay on their card. The page asks to confirm either way.
  if (OUTLOOK_NAME_RE.test(name) && /\.(pdf|png|jpe?g|gif|webp)$/i.test(filename)) {
    // Newton and Lee both write for Fundstrat: the name stays in the title, which is what tells their outlooks apart.
    const firm = /\brbc/i.test(name) ? "RBC" : /\bjpm|j\.?\s?p\.?\s?morgan/i.test(name) ? "JPM" : /\bfundstrat|\bfs\s*insight|\bnewton\b|\b(?:tom\s+)?lee\b/i.test(name) ? "Fundstrat" : "Other";
    return { subject: `Outlook: ${firm} – ${name}`, label: OUTLOOK_LABEL };
  }

  // A named report series (checked before the general rules, so "RBCCM Canadian Compass" is not read as the RBC Canadian list).
  const series = seriesIn(name, name);
  if (series) return series;

  // The two SIA exports and the MarketEdge export, by the names those sites give them.
  if (/\.(csv|tsv)$/i.test(filename)) {
    if (/table\s*export|sia/i.test(name)) return { subject: "SIA", label: KIND_LABEL.sia };
    if (/chartscout|likes|market\s*edge/i.test(name)) return { subject: "MarketEdge", label: KIND_LABEL.marketedge };
  }

  // Anything named the way an email subject would be ("Fundstrat Top …", "RBC Canadian …", "V-List …", "Lee - 2026-09-04").
  const kind = classifySubject(name);
  if (typeof kind === "object") return { subject: name, label: `Research list · ${RESEARCH_LABEL[kind.source] ?? kind.source}` };
  if (kind === "sia" || kind === "marketedge" || kind === "equate" || kind === "newton-note" || kind === "lee-note" || kind === "strategy-report" || kind === "fund-report" || kind === "strategist") {
    return { subject: name, label: KIND_LABEL[kind] };
  }
  return null;
}

/** Where a PDF belongs, from the opening of its text, when its name did not say. */
export function routeFromText(head: string, filename: string): IntakeRoute | null {
  const t = head.slice(0, 6000);
  const name = cleanName(filename);
  // The two Fundstrat dailies name their author on the first page.
  if (/fundstrat|fs\s*insight/i.test(t)) {
    if (/mark\s+(?:l\.?\s+)?newton/i.test(t)) return { subject: "Newton", label: KIND_LABEL["newton-note"] };
    if (/(?:tom|thomas)\s+(?:j\.?\s+)?lee/i.test(t)) return { subject: "Lee", label: KIND_LABEL["lee-note"] };
  }
  return seriesIn(t, name);
}

export { DESTINATIONS } from "./intake-destinations";
