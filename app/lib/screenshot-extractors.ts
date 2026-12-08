/**
 * Server-callable wrapper for the SIA screenshot vision call. (The Boosted.ai
 * reader was removed on 2026-11-29; its cache key pm:boosted-ai-scrape-cache is
 * simply no longer read or written.)
 *
 * The /api/sia-scrape route is a thin handler over this function; the inbox-email webhook also imports them so an
 * email-attached screenshot follows the EXACT same vision + parsing path
 * as a manual upload.
 *
 * Hash-gated by image fingerprint — re-running an unchanged screenshot
 * costs zero Anthropic tokens.
 */

import Anthropic from "@anthropic-ai/sdk";
import { dashboardClient } from "@/app/lib/agents/gateway";
import { createHash } from "crypto";
import { getRedis } from "./redis";
import { SONNET_MODEL, THINKING_OFF } from "@/app/lib/claude-model";

const client = dashboardClient("screenshot-extractors");

const SIA_CACHE_KEY = "pm:sia-scrape-cache";

export type AttachmentInput = { id: string; label: string; dataUrl: string };

export type ScrapedSia = {
  ticker: string;
  smax?: number; // 0..10 integer
};

type CachedScrape<T> = {
  hash: string;
  entries: T[];
  analyzedAt: string;
};

// ── Shared image-block builder ──────────────────────────────────────

export function hashAttachments(atts: AttachmentInput[]): string {
  if (!atts || atts.length === 0) return "none";
  const ids = atts.map((a) => a.dataUrl.slice(-100)).sort().join("|");
  return createHash("md5").update(ids).digest("hex");
}

export function buildImageBlocks(atts: AttachmentInput[]): Anthropic.Messages.ContentBlockParam[] {
  const blocks: Anthropic.Messages.ContentBlockParam[] = [];
  for (const att of atts) {
    const pdfMatch = att.dataUrl.match(/^data:application\/pdf;base64,(.+)$/);
    if (pdfMatch) {
      const data = pdfMatch[1].replace(/\s/g, "");
      blocks.push({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data },
      });
      blocks.push({ type: "text", text: `(PDF: ${att.label})` });
      continue;
    }
    const match = att.dataUrl.match(/^data:(image\/[^;]+);base64,(.+)$/);
    if (!match) continue;
    const rawMediaType = match[1];
    const allowed = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
    const mediaType = (allowed as readonly string[]).includes(rawMediaType)
      ? (rawMediaType as (typeof allowed)[number])
      : "image/png";
    const data = match[2].replace(/\s/g, "");
    blocks.push({
      type: "image",
      source: { type: "base64", media_type: mediaType, data },
    });
    blocks.push({ type: "text", text: `(Image: ${att.label})` });
  }
  return blocks;
}

// ── SIA ─────────────────────────────────────────────────────────────

function parseSiaRows(text: string): ScrapedSia[] {
  const cleaned = text.replace(/```json\s*|```/g, "");
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((r) => r && typeof r === "object" && typeof r.ticker === "string" && r.ticker.trim())
      .map((r) => {
        const ticker = String(r.ticker).trim().toUpperCase().replace(/\//g, "-").replace(/^\$+/, "");
        const out: ScrapedSia = { ticker };
        if (r.smax != null) {
          const n = Number(String(r.smax).replace(/[^0-9.\-]/g, ""));
          if (Number.isFinite(n)) {
            out.smax = Math.max(0, Math.min(10, Math.round(n)));
          }
        }
        return out;
      });
  } catch {
    return [];
  }
}

const SIA_PROMPT = `You are reading a SIACharts watchlist screenshot. It is a TABLE of stocks with a SIA SMAX score for each.

Extract every visible row and return ONLY:
  - ticker (string, UPPERCASE, required) — the stock's ticker symbol. Strip any leading "$". Convert slash class notation to dash ("BRK/B" → "BRK-B"). For Canadian listings shown with ".TO" or "-T", PRESERVE the suffix as shown.
  - smax (integer 0-10) — the SMAX score column. Look for a column labeled "SMAX", "Smax", "S-MAX", or just a 0-10 integer per row.

CRITICAL rules:
  - Extract EVERY ticker row you can see, even if the SMAX column is blank or unreadable for some rows.
  - If the SMAX value is unreadable, missing, or you are not confident about it, OMIT the smax key entirely for that row. Do NOT guess. The caller will treat the missing value as "not read" and warn the user.
  - SMAX is always a single integer 0-10. If you see a decimal, round to the nearest integer.
  - Do not invent rows that aren't visibly in the screenshot.

Respond with ONLY a JSON array — no prose, no markdown fences.

Example:
[{"ticker":"AAPL","smax":7},{"ticker":"NVDA","smax":9},{"ticker":"CLS-T","smax":10},{"ticker":"BLURRED_ROW"}]

If you genuinely cannot read the screenshot at all, respond with: []`;

/** Server-callable SIA extractor. Returns `{ entries, cached, hash }`. */
export async function extractSiaFromAttachments(
  attachments: AttachmentInput[],
  opts: { force?: boolean } = {},
): Promise<{ entries: ScrapedSia[]; cached: boolean; hash: string; rawText?: string }> {
  if (attachments.length === 0) return { entries: [], cached: false, hash: "none" };
  const hash = hashAttachments(attachments);
  if (!opts.force) {
    try {
      const redis = await getRedis();
      const raw = await redis.get(SIA_CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as CachedScrape<ScrapedSia>;
        if (cached.hash === hash) {
          return { entries: cached.entries, cached: true, hash };
        }
      }
    } catch { /* fall through */ }
  }
  const imageBlocks = buildImageBlocks(attachments);
  if (imageBlocks.length === 0) return { entries: [], cached: false, hash };
  const msg = await client.messages.create({
    model: SONNET_MODEL,
    thinking: THINKING_OFF,
    max_tokens: 4096,
    messages: [{ role: "user", content: [{ type: "text", text: SIA_PROMPT }, ...imageBlocks] }],
  });
  const text = msg.content[0]?.type === "text" ? msg.content[0].text : "";
  console.log("[sia-extract] raw vision output:", text.slice(0, 4000));
  const entries = parseSiaRows(text);
  try {
    const redis = await getRedis();
    await redis.set(SIA_CACHE_KEY, JSON.stringify({ hash, entries, analyzedAt: new Date().toISOString() } satisfies CachedScrape<ScrapedSia>));
  } catch (e) {
    console.error("Failed to cache SIA scrape:", e);
  }
  return { entries, cached: false, hash, rawText: text };
}
