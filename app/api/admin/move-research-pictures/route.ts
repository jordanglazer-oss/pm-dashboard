import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/app/lib/redis";
import { blobConfigured, getDataUrl, putDataUrl } from "@/app/lib/blob-store";
import { moveInlinePictures, planMove, stripCopied } from "@/app/lib/research-attachment-move";
import { createLogger } from "@/app/lib/logger";

/**
 * GET /api/admin/move-research-pictures            → DRY RUN: lists the screenshots saved inside pm:research and
 *                                                     what the move would free. Writes nothing.
 * GET /api/admin/move-research-pictures?confirm=YES → does the move:
 *   1. copies each inline screenshot to file storage (`attachments/<id>`, where the Sources page already reads
 *      screenshots from) and reads it back; one mismatch stops everything with nothing changed;
 *   2. saves the store as it was to pm:research.pre-picture-move-<ts> (the undo; cleared by the nightly job
 *      after 14 days);
 *   3. re-reads pm:research and writes it back with ONLY those `dataUrl`s emptied. Every list and every other
 *      field is written exactly as read. A picture whose inline data changed meanwhile is left as it is.
 *
 * GET /api/admin/move-research-pictures?undo=<stashKey>&confirm=YES → puts pm:research back exactly as it was
 *   before the move (the store as it is now is saved first to pm:research.pre-picture-undo-<ts>). Without
 *   confirm=YES it only says what it would restore. The copies in file storage are harmless either way.
 * Touches no other key. See app/lib/research-attachment-move.ts (tested).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const KEY = "pm:research";
const log = createLogger("Move-research-pictures");
const kb = (n: number) => +(n / 1024).toFixed(1);

export async function GET(req: NextRequest) {
  const confirm = req.nextUrl.searchParams.get("confirm") === "YES";
  const undo = req.nextUrl.searchParams.get("undo");
  try {
    const redis = await getRedis();
    if (undo) {
      if (!/^pm:research\.pre-picture-move-\d{10,16}$/.test(undo)) return NextResponse.json({ ok: false, error: "That is not a saved copy from this move." }, { status: 400 });
      const saved = await redis.get(undo);
      if (!saved) return NextResponse.json({ ok: false, error: "That saved copy is no longer on file (they are cleared after 14 days)." }, { status: 404 });
      const now = await redis.get(KEY);
      const info = { savedCopyKb: kb(saved.length), storeNowKb: kb((now ?? "").length), screenshotsInSavedCopy: planMove(saved).inline.length };
      if (!confirm) return NextResponse.json({ ok: true, mode: "DRY RUN", wroteAnything: false, ...info, toApply: "add &confirm=YES" });
      const undoStash = `${KEY}.pre-picture-undo-${Date.now()}`;
      if (now) await redis.set(undoStash, now);
      await redis.set(KEY, saved);
      log.info(`restored pm:research from ${undo}; previous copy at ${undoStash}`);
      return NextResponse.json({ ok: true, mode: "RESTORED", ...info, previousCopy: undoStash, note: "Lists filed after the move are in previousCopy, not in the restored store." });
    }
    const raw = await redis.get(KEY);
    if (!raw) return NextResponse.json({ ok: true, mode: "DRY RUN", note: "pm:research is empty: nothing to move." });
    const plan = planMove(raw);
    const summary = {
      storeKb: kb(raw.length),
      screenshotsInside: plan.inline.length,
      screenshotsAlreadyInFileStorage: plan.alreadyOut,
      wouldFreeKb: kb(plan.bytesInline),
      storeAfterKb: kb(raw.length - plan.bytesInline),
      screenshots: plan.inline.map((a) => ({ id: a.id, label: a.label ?? "", section: a.section ?? "", kb: kb(a.bytes) })),
    };
    if (!confirm) return NextResponse.json({ ok: true, mode: "DRY RUN", wroteAnything: false, ...summary, toApply: "add ?confirm=YES" });
    if (!plan.inline.length) return NextResponse.json({ ok: true, mode: "APPLIED", wroteAnything: false, note: "No screenshots are saved inside the store: nothing to do.", ...summary });
    if (!blobConfigured()) return NextResponse.json({ ok: false, error: "File storage is not set up here, so nothing was moved." }, { status: 500 });

    const moved = await moveInlinePictures(raw, { put: (id, dataUrl) => putDataUrl(`attachments/${id}`, dataUrl), get: (id) => getDataUrl(`attachments/${id}`) });
    if (!moved.ok) {
      log.warn("verify failed; nothing changed:", moved.failed);
      return NextResponse.json({ ok: false, wroteAnything: false, error: moved.error, failed: moved.failed }, { status: 500 });
    }

    const stashKey = `${KEY}.pre-picture-move-${Date.now()}`;
    await redis.set(stashKey, raw);
    // Re-read right before the write: a list filed meanwhile is kept, and only pictures still identical to the
    // copies made above are emptied.
    const fresh = (await redis.get(KEY)) ?? raw;
    const nextRaw = stripCopied(fresh, moved.copied);
    await redis.set(KEY, nextRaw);
    const after = planMove(nextRaw);
    log.info(`moved ${moved.moved.length} pictures; ${kb(fresh.length)} KB -> ${kb(nextRaw.length)} KB; stash ${stashKey}`);
    return NextResponse.json({
      ok: true,
      mode: "APPLIED",
      moved: moved.moved.length,
      storeBeforeKb: kb(fresh.length),
      storeAfterKb: kb(nextRaw.length),
      screenshotsStillInside: after.inline.length,
      attachmentsListed: after.totalAttachments,
      changedMeanwhile: fresh !== raw,
      undo: { stashKey, link: `/api/admin/move-research-pictures?undo=${stashKey}&confirm=YES` },
      screenshots: summary.screenshots,
    });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
