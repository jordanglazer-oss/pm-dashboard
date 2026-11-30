import { NextResponse } from "next/server";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { LEGACY_T_RE, findLegacyTickers, planRename } from "@/app/lib/ticker-rename-plan";

/**
 * GET /api/admin/ticker-suffix-audit — READ-ONLY. Writes nothing.
 *
 * Step one of storing Canadian tickers as ".TO" everywhere: shows where the
 * legacy "-T" form is stored today, so the rename can be scoped from the real
 * data rather than from a guess.
 *
 *   tickers  every distinct "-T" ticker on file, what it would become, its
 *            FactSet identifier before and after (they must be equal), and
 *            any reason to leave it as it is.
 *   stores   every key that holds one, with how often it appears as a record
 *            key (lookups by exact key are the ones a rename can orphan) and
 *            as a value.
 *
 * Skipped: regenerable caches, rollback stashes, per-file binaries.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const log = createLogger("Ticker-suffix-audit");
const SKIP = [/\.pre-/, /^pm:edgar-/, /^pm:backup:/, /^pm:ratelimit:/, /^pm:analyst-report-pdf:/, /^pm:attachment:/, /-cache($|:)/, /^pm:factset-/, /^pm:fund-data-negative:/, /:lock$/];
const MAX_BYTES = 12 * 1024 * 1024;

export async function GET() {
  const redis = await getRedis();
  const keys: string[] = [];
  for await (const k of redis.scanIterator({ MATCH: "pm:*", COUNT: 500 })) {
    if (Array.isArray(k)) keys.push(...k);
    else keys.push(k);
  }
  const all = new Set<string>();
  const stores: { key: string; asRecordKey: number; asValue: number; alreadyDotTo: number; tickers: string[] }[] = [];
  const inKeyName: string[] = [];
  const notRead: string[] = [];
  let scanned = 0;
  for (const key of keys.sort()) {
    if (SKIP.some((re) => re.test(key))) continue;
    // A ticker in the key's own name (pm:analyst-report-history:CNR-T).
    const tail = key.split(":").pop() ?? "";
    if (LEGACY_T_RE.test(tail)) {
      inKeyName.push(key);
      all.add(tail);
    }
    try {
      if ((await redis.strLen(key)) > MAX_BYTES) {
        notRead.push(`${key} (too large to read here)`);
        continue;
      }
      const raw = await redis.get(key);
      if (!raw || (raw[0] !== "{" && raw[0] !== "[")) continue;
      scanned++;
      const hits = findLegacyTickers(JSON.parse(raw));
      const tickers = Array.from(new Set([...Object.keys(hits.asKey), ...Object.keys(hits.asValue)])).sort();
      if (!tickers.length) continue;
      tickers.forEach((t) => all.add(t));
      const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
      stores.push({ key, asRecordKey: sum(hits.asKey), asValue: sum(hits.asValue), alreadyDotTo: hits.dotTo, tickers });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "unreadable";
      if (!/WRONGTYPE/.test(msg)) notRead.push(`${key} (${msg.slice(0, 80)})`); // a counter or list holds no ticker records
    }
  }
  const tickers = Array.from(all).sort().map(planRename);
  log.info(`${tickers.length} legacy tickers across ${stores.length} stores`);
  return NextResponse.json({
    mode: "READ-ONLY: nothing was changed",
    summary: {
      legacyTickers: tickers.length,
      wouldRename: tickers.filter((t) => !t.hold).length,
      leftAsStored: tickers.filter((t) => t.hold).length,
      factsetIdentifierUnchanged: tickers.filter((t) => !t.hold).every((t) => t.factsetSame),
      storesHoldingOne: stores.length,
      keysNamedByTicker: inKeyName.length,
      keysRead: scanned,
    },
    tickers,
    stores: stores.sort((a, b) => b.asRecordKey + b.asValue - (a.asRecordKey + a.asValue)),
    keysNamedByTicker: inKeyName,
    notRead,
  });
}
