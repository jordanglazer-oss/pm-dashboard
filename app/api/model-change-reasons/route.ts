import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { MODEL_CHANGE_REASONS_KEY, appendReason, buildEntry, cleanReason, parseReasonStore, setReason } from "@/app/lib/model-change-reasons";

/**
 * Why a name was added to or removed from a model.
 * GET  — { entries: [] } on a missing key or a read error; never seeds.
 * POST { date, symbol, action: "added" | "removed", reason, groupId?, by?, trade? }
 *        → appends ONE entry.
 *      { id, reason } → sets the reason on ONE existing entry.
 *      Read-merge-write of pm:model-change-reasons; an unreadable store is
 *      left alone (409); nothing is deleted. Touches no other key.
 */

export const dynamic = "force-dynamic";
const log = createLogger("Model-change-reasons");

export async function GET() {
  try {
    const parsed = parseReasonStore(await (await getRedis()).get(MODEL_CHANGE_REASONS_KEY));
    return NextResponse.json({ entries: parsed.ok ? parsed.store.entries : [] });
  } catch {
    return NextResponse.json({ entries: [] });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
    const now = new Date().toISOString();
    const redis = await getRedis();
    const parsed = parseReasonStore(await redis.get(MODEL_CHANGE_REASONS_KEY));
    // An unreadable store is left alone rather than overwritten.
    if (!parsed.ok) return NextResponse.json({ error: "The saved reasons could not be read, so nothing was changed." }, { status: 409 });

    if (typeof body.id === "string" && body.id) {
      const reason = cleanReason(body.reason);
      if (!reason) return NextResponse.json({ error: "Write the reason." }, { status: 400 });
      const next = setReason(parsed.store, body.id, reason, now);
      if (!next) return NextResponse.json({ error: "That entry is not on file." }, { status: 404 });
      await redis.set(MODEL_CHANGE_REASONS_KEY, JSON.stringify(next));
      return NextResponse.json({ ok: true, entry: next.entries.find((e) => e.id === body.id) });
    }

    const built = buildEntry(
      { date: body.date, symbol: body.symbol, action: body.action, reason: body.reason, groupId: body.groupId, by: body.by, trade: body.trade },
      `${now.slice(0, 10)}-${randomBytes(5).toString("hex")}`,
      now,
    );
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });
    await redis.set(MODEL_CHANGE_REASONS_KEY, JSON.stringify(appendReason(parsed.store, built.entry)));
    log.info(`${built.entry.symbol} ${built.entry.action} (${built.entry.date})`);
    return NextResponse.json({ ok: true, entry: built.entry });
  } catch (e) {
    log.error("save failed:", e);
    return NextResponse.json({ error: "Could not save the reason." }, { status: 500 });
  }
}
