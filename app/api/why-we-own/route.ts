import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { WHY_KEY, WHY_SOURCES, cleanPoints, cleanRisks, mergeWhy, normalizeEntry, normalizeStore, whyKey, type WhySource, type WhyStore } from "@/app/lib/why-we-own";

/**
 * "Why we own it" points, their sub-points and the key risks.
 * GET  — the whole store ({ entries: {} } on a missing key or read error; never
 *        seeds). Entries saved in the earlier shape (points as plain strings)
 *        are returned in the current shape; nothing is written back.
 * POST { symbol, points, risks?, status: "draft" | "approved", source?, approvedBy? }
 *      — saves ONE holding by read-merge-write of pm:why-we-own; the prior
 *      version goes to that entry's history. `points` may be plain strings or
 *      { text, pillarId?, support[] }. Touches no other key.
 */

export const dynamic = "force-dynamic";
const log = createLogger("Why-we-own");

async function read(): Promise<WhyStore> {
  try {
    const raw = await (await getRedis()).get(WHY_KEY);
    const v = raw ? (JSON.parse(raw) as WhyStore) : null;
    return v && typeof v === "object" && v.entries && typeof v.entries === "object" ? normalizeStore(v) : { entries: {} };
  } catch {
    return { entries: {} };
  }
}

export async function GET() {
  return NextResponse.json(await read());
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { symbol?: unknown; points?: unknown; risks?: unknown; status?: unknown; source?: unknown; approvedBy?: unknown } | null;
    const symbol = typeof body?.symbol === "string" ? whyKey(body.symbol) : "";
    if (!symbol || symbol.length > 24) return NextResponse.json({ error: "A holding symbol is needed." }, { status: 400 });
    const points = cleanPoints(body?.points);
    if (!points.length) return NextResponse.json({ error: "Write at least one point." }, { status: 400 });
    const risks = cleanRisks(body?.risks);
    const status = body?.status === "approved" ? "approved" : "draft";
    const source = WHY_SOURCES.includes(body?.source as WhySource) ? (body!.source as WhySource) : "written by hand";
    const now = new Date().toISOString();
    const approvedBy = status === "approved" && typeof body?.approvedBy === "string" ? body.approvedBy.trim().slice(0, 60) : undefined;

    const redis = await getRedis();
    const raw = await redis.get(WHY_KEY);
    let store: WhyStore = { entries: {} };
    if (raw) {
      try {
        const v = JSON.parse(raw) as WhyStore;
        if (!v || typeof v !== "object" || !v.entries || typeof v.entries !== "object") throw new Error("unexpected shape");
        store = v;
      } catch {
        // An unreadable store is left alone rather than overwritten.
        return NextResponse.json({ error: "The saved points could not be read, so nothing was changed." }, { status: 409 });
      }
    }
    // Only this holding's entry changes; every other entry is written back exactly as stored.
    const next = mergeWhy(store, symbol, { points, ...(risks.length ? { risks } : {}), status, source, ...(status === "approved" ? { approvedBy, approvedAt: now } : {}), updatedAt: now });
    await redis.set(WHY_KEY, JSON.stringify(next));
    log.info(`${symbol}: saved ${points.length} points, ${risks.length} risks (${status})`);
    return NextResponse.json({ ok: true, entry: normalizeEntry(next.entries[symbol]) });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
