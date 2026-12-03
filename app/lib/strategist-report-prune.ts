/**
 * Keep emailed strategist / technical / currency reports for RETENTION_DAYS
 * (90, the PM's call 2026-11-29) and no longer — so neither the database nor
 * file storage grows without limit.
 *
 * Run once a night from the backup job, AFTER the backup is written:
 *   1. FILES (Vercel Blob, `strategist-reports/…`): the report text (.txt) and
 *      the kept PDF (.pdf) older than the window are deleted.
 *   2. RECORDS (Redis `pm:strategist-report:<id>`): new reports already expire
 *      at filing; a record filed under the earlier one-year rule has its
 *      expiry SHORTENED to the window (EXPIRE only — never DEL, never a write
 *      to the record itself).
 *
 * The Fundstrat daily notes (Newton / Lee, ids ending -fundstrat-newton|lee)
 * are NOT touched: tiny text, kept for a year as before.
 * Best-effort: never throws, never fails the backup.
 */

import { list, del } from "@vercel/blob";
import { blobConfigured } from "./blob-store";
import { getRedis } from "./redis";
import { OUTLOOK_FOLDER, OUTLOOK_RETENTION_DAYS, REPORT_KEY_PREFIX, RETENTION_DAYS, THEMATIC_FOLDER, THEMATIC_RETENTION_DAYS, isShelfKind } from "./strategist-reports";
import { createLogger } from "./logger";

const log = createLogger("Strategist-report-prune");
const DAY = 86_400_000;
const PREFIX = "strategist-reports/";

/** A Fundstrat daily note's file or id — kept on its own, longer schedule. */
export const isFundstratNote = (pathnameOrId: string) => /-fundstrat-(newton|lee)(\.txt)?$/.test(pathnameOrId);

/** PURE: should this stored file go? Only files under the reports folder, past the window, and not a Fundstrat note. */
export function fileIsStale(pathname: string, uploadedAtMs: number, nowMs: number, days = RETENTION_DAYS): boolean {
  if (!pathname.startsWith(PREFIX) || isFundstratNote(pathname)) return false;
  return Number.isFinite(uploadedAtMs) && nowMs - uploadedAtMs > days * DAY;
}

/** PURE: a year-ahead outlook's file (its own folder) goes only after OUTLOOK_RETENTION_DAYS. */
export function outlookFileIsStale(pathname: string, uploadedAtMs: number, nowMs: number, days = OUTLOOK_RETENTION_DAYS): boolean {
  if (!pathname.startsWith(OUTLOOK_FOLDER)) return false;
  return Number.isFinite(uploadedAtMs) && nowMs - uploadedAtMs > days * DAY;
}

/** PURE: a thematic outlook's file (its own folder) goes only after THEMATIC_RETENTION_DAYS. */
export function thematicFileIsStale(pathname: string, uploadedAtMs: number, nowMs: number, days = THEMATIC_RETENTION_DAYS): boolean {
  if (!pathname.startsWith(THEMATIC_FOLDER)) return false;
  return Number.isFinite(uploadedAtMs) && nowMs - uploadedAtMs > days * DAY;
}

/** PURE: seconds an emailed report's record should still live, from when it was received. Null = leave it alone. */
export function remainingSeconds(report: { source?: string; receivedAt?: string; kind?: string }, nowMs: number, days = RETENTION_DAYS): number | null {
  // A daily note, a year-ahead outlook and a thematic outlook are on their own, longer schedules: never shortened here.
  if (report.source === "note" || isShelfKind(report.kind)) return null;
  const at = Date.parse(report.receivedAt ?? "");
  if (!Number.isFinite(at)) return null;
  return Math.max(60, Math.ceil((at + (days + 1) * DAY - nowMs) / 1000));
}

export async function pruneStrategistReports(now = Date.now()): Promise<{ filesDeleted: number; recordsShortened: number }> {
  let filesDeleted = 0;
  let recordsShortened = 0;
  try {
    if (blobConfigured()) {
      const token = process.env.BLOB_READ_WRITE_TOKEN;
      let cursor: string | undefined;
      do {
        const res = await list({ prefix: PREFIX, cursor, token });
        for (const b of res.blobs) {
          const at = b.uploadedAt instanceof Date ? b.uploadedAt.getTime() : Date.parse(String(b.uploadedAt));
          if (!fileIsStale(b.pathname, at, now)) continue;
          try {
            await del(b.url, { token });
            filesDeleted++;
          } catch {
            /* best-effort */
          }
        }
        cursor = res.hasMore ? res.cursor : undefined;
      } while (cursor);
      // Year-ahead outlooks and thematic outlooks: their own folders, their own (longer) windows.
      for (const shelf of [{ prefix: OUTLOOK_FOLDER, stale: outlookFileIsStale }, { prefix: THEMATIC_FOLDER, stale: thematicFileIsStale }]) {
        let next: string | undefined;
        do {
          const res = await list({ prefix: shelf.prefix, cursor: next, token });
          for (const b of res.blobs) {
            const at = b.uploadedAt instanceof Date ? b.uploadedAt.getTime() : Date.parse(String(b.uploadedAt));
            if (!shelf.stale(b.pathname, at, now)) continue;
            try {
              await del(b.url, { token });
              filesDeleted++;
            } catch {
              /* best-effort */
            }
          }
          next = res.hasMore ? res.cursor : undefined;
        } while (next);
      }
    }
  } catch (e) {
    log.warn("file prune failed:", e);
  }
  try {
    const redis = await getRedis();
    const keys: string[] = [];
    for await (const k of redis.scanIterator({ MATCH: `${REPORT_KEY_PREFIX}*`, COUNT: 200 })) {
      if (Array.isArray(k)) keys.push(...k);
      else keys.push(k);
    }
    for (const key of keys) {
      if (isFundstratNote(key)) continue;
      const raw = await redis.get(key);
      if (!raw) continue;
      let want: number | null = null;
      try {
        want = remainingSeconds(JSON.parse(raw) as { source?: string; receivedAt?: string; kind?: string }, now);
      } catch {
        continue; // an unreadable record is left alone
      }
      if (want == null) continue;
      const ttl = await redis.ttl(key);
      // Only ever SHORTEN an expiry (or set one where there is none).
      if (ttl === -1 || ttl > want + 3600) {
        await redis.expire(key, want);
        recordsShortened++;
      }
    }
  } catch (e) {
    log.warn("record expiry failed:", e);
  }
  if (filesDeleted || recordsShortened) log.info(`${filesDeleted} files deleted, ${recordsShortened} records set to expire`);
  return { filesDeleted, recordsShortened };
}
