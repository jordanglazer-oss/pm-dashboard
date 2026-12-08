/**
 * Free sources for the holdings watch (Dec 2026, after the TSLA / SpaceX miss
 * of 2026-12-07: the watch saw that day's 8-K but never opened it, had no
 * headlines, and could only answer "explained" or "not explained").
 *
 *   - the TEXT of a same-day 8-K / 6-K and its press-release exhibits (SEC);
 *   - the day's headlines for the ticker (Yahoo's search feed: publisher,
 *     title, time; titles only, so a headline is a lead, not proof);
 *   - the list of established outlets, the ONE place that says whose report
 *     may stand as a "reported" cause. Forums, social sites and blogs never do.
 *
 * Everything here is READ-ONLY and stores nothing. The pure parts are tested
 * in tests/holdings-sources.test.ts.
 */

const YAHOO_BASE = "https://query2.finance.yahoo.com";

// ── Established outlets ─────────────────────────────────────────────────────

export type Outlet = { name: string; hosts: string[]; match: RegExp };

/** Whose reporting may explain a move when the company has not confirmed it.
 *  A starting list; add an outlet here and nowhere else. */
export const ESTABLISHED_OUTLETS: Outlet[] = [
  { name: "Reuters", hosts: ["reuters.com"], match: /\breuters\b/i },
  { name: "Bloomberg", hosts: ["bloomberg.com", "bnnbloomberg.ca"], match: /\bbloomberg\b/i },
  { name: "The Wall Street Journal", hosts: ["wsj.com"], match: /wall street journal|\bwsj\b/i },
  { name: "Dow Jones", hosts: ["dowjones.com"], match: /\bdow jones newswires?\b/i },
  { name: "Financial Times", hosts: ["ft.com"], match: /financial times|^ft$|\bft\.com\b/i },
  { name: "CNBC", hosts: ["cnbc.com"], match: /\bcnbc\b/i },
  { name: "Associated Press", hosts: ["apnews.com"], match: /associated press|^ap$|\bap news\b/i },
  { name: "Barron's", hosts: ["barrons.com"], match: /\bbarron'?s\b/i },
  { name: "MarketWatch", hosts: ["marketwatch.com"], match: /\bmarketwatch\b/i },
  { name: "The New York Times", hosts: ["nytimes.com"], match: /new york times|\bnyt\b/i },
  { name: "The Washington Post", hosts: ["washingtonpost.com"], match: /washington post/i },
  { name: "The Globe and Mail", hosts: ["theglobeandmail.com"], match: /globe and mail/i },
  { name: "Financial Post", hosts: ["financialpost.com"], match: /financial post/i },
  { name: "The Canadian Press", hosts: ["thecanadianpress.com"], match: /canadian press/i },
  { name: "Nikkei", hosts: ["asia.nikkei.com", "nikkei.com"], match: /\bnikkei\b/i },
  { name: "The Information", hosts: ["theinformation.com"], match: /^the information$|theinformation\.com/i },
  { name: "Axios", hosts: ["axios.com"], match: /\baxios\b/i },
  { name: "Investor's Business Daily", hosts: ["investors.com"], match: /investor'?s business daily/i },
];

export function outletByName(name: string | undefined): Outlet | undefined {
  const s = (name ?? "").trim();
  return s ? ESTABLISHED_OUTLETS.find((o) => o.match.test(s)) : undefined;
}

export function outletByUrl(url: string | undefined): Outlet | undefined {
  let host = "";
  try {
    host = new URL(url ?? "").hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
  return ESTABLISHED_OUTLETS.find((o) => o.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
}

/**
 * Which of the outlets the model NAMED actually appeared in what it was shown.
 * `seenPublishers` = publishers of the headlines handed to it; `seenUrls` =
 * every search result / citation address. A named outlet that is not on the
 * list, or that never appeared, does not count.
 *
 * `urlsKnown: false` (the search ran but its result addresses could not be
 * read) accepts a listed outlet on its name alone: the fact-checker still
 * reads the finding against its sources.
 */
export function reportedByEstablished(named: string[], seenPublishers: string[], seenUrls: string[], urlsKnown = true): string[] {
  const seen = new Set<string>();
  for (const p of seenPublishers) {
    const o = outletByName(p);
    if (o) seen.add(o.name);
  }
  for (const u of seenUrls) {
    const o = outletByUrl(u);
    if (o) seen.add(o.name);
  }
  const out: string[] = [];
  for (const n of named) {
    const o = outletByName(n);
    if (!o || out.includes(o.name)) continue;
    if (seen.has(o.name) || !urlsKnown) out.push(o.name);
  }
  return out;
}

// ── Headlines ───────────────────────────────────────────────────────────────

export type Headline = { at: number; publisher: string; title: string; url?: string; established: boolean };

/** Shape Yahoo's `news` array: on or after `sinceSec`, newest first, one per title. */
export function shapeHeadlines(raw: unknown, sinceSec: number, max = 14): Headline[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Headline[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const title = typeof r?.title === "string" ? r.title.trim() : "";
    const publisher = typeof r?.publisher === "string" ? r.publisher.trim() : "";
    const at = typeof r?.providerPublishTime === "number" ? r.providerPublishTime : 0;
    if (!title || !publisher || at < sinceSec) continue;
    const k = title.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ at, publisher, title: title.slice(0, 220), ...(typeof r.link === "string" ? { url: r.link } : {}), established: !!outletByName(publisher) });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, max);
}

export function headlineLine(h: Headline): string {
  const when = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(h.at * 1000));
  return `${when} ET · ${h.publisher}${h.established ? " [established outlet]" : ""} · ${h.title}`;
}

/** The day's headlines for a Yahoo symbol. [] on any failure. */
export async function fetchHeadlines(yahooSymbol: string, sinceSec: number): Promise<Headline[]> {
  try {
    const url = `${YAHOO_BASE}/v1/finance/search?q=${encodeURIComponent(yahooSymbol)}&quotesCount=0&newsCount=20`;
    const res = await fetch(url, { cache: "no-store", headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    return shapeHeadlines((await res.json())?.news, sinceSec);
  } catch {
    return [];
  }
}

// ── SEC filing text ─────────────────────────────────────────────────────────

/** Forms whose text is read: the ones that announce an event. */
export const READ_FORMS = new Set(["8-K", "8-K/A", "6-K", "6-K/A"]);
const DOC_CHARS = 6000;
const MAX_DOCS = 3;

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|ix:header)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|tr|li|h[1-6])>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;|&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&#39;|&#8217;|&rsquo;|&apos;/gi, "'")
    .replace(/&#8212;|&mdash;/gi, " - ")
    .replace(/&#?[a-z0-9]+;/gi, " ")
    .replace(/[ \t\r\f]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** From a filing's file list: the main document, then its press-release
 *  exhibits (EX-99.x), text files only. */
export function pickFilingDocs(names: string[], primary: string | undefined): string[] {
  const readable = (n: string) => /\.(htm|html|txt)$/i.test(n) && !/index|\.xsd$|_(cal|def|lab|pre)\./i.test(n);
  const out: string[] = [];
  if (primary && readable(primary)) out.push(primary);
  for (const n of names) {
    if (out.length >= MAX_DOCS) break;
    if (!readable(n) || out.includes(n)) continue;
    if (/ex[-_]?99|exhibit[-_]?99|press|release/i.test(n)) out.push(n);
  }
  return out;
}

/** The readable text of one filing (main document + press release). "" on any failure. */
export async function filingText(cikPadded: string, accession: string, primary: string | undefined, userAgent: string): Promise<string> {
  try {
    const cik = String(parseInt(cikPadded, 10));
    const acc = accession.replace(/-/g, "");
    if (!cik || !/^\d{18}$/.test(acc)) return "";
    const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}`;
    const headers = { "User-Agent": userAgent, Accept: "application/json, text/html" };
    let names: string[] = [];
    try {
      const idx = await fetch(`${base}/index.json`, { headers, cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (idx.ok) {
        const items = (await idx.json())?.directory?.item;
        if (Array.isArray(items)) names = items.map((i: { name?: unknown }) => (typeof i?.name === "string" ? i.name : "")).filter(Boolean);
      }
    } catch {
      /* the main document alone is still worth reading */
    }
    const parts: string[] = [];
    for (const name of pickFilingDocs(names, primary)) {
      const res = await fetch(`${base}/${name}`, { headers, cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!res.ok) continue;
      const text = htmlToText(await res.text());
      if (text.length > 80) parts.push(`[${name}]\n${text.slice(0, DOC_CHARS)}`);
    }
    return parts.join("\n\n");
  } catch {
    return "";
  }
}
