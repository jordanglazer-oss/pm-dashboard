import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { activeDevices, deviceView, parseSubscription } from "@/app/lib/push-shared";
import { addDevice, listDevices, removeDevice } from "@/app/lib/push-store";
import { sendPush, vapidPublicKey } from "@/app/lib/push-send";

/**
 * Push notifications: the phones that turned them on.
 *
 *   GET  → { configured, publicKey, devices: [{ id, name, origin, addedAt, lastOkAt, lastError }] }
 *          Read-only. Never returns a phone's endpoint or keys.
 *   POST { action: "subscribe", name, subscription } → adds / refreshes ONE device
 *   POST { action: "remove", id }                    → marks ONE device removed
 *   POST { action: "test", id }                      → sends a test push to ONE device
 *
 * Redis: only the per-device keys pm:push-sub:<id> (app/lib/push-store.ts),
 * one device at a time; there is no whole-list write. Behind the login cookie
 * like every other /api route (middleware.ts).
 */

export const dynamic = "force-dynamic";
const log = createLogger("Push-api");

async function view() {
  return activeDevices(await listDevices()).map(deviceView);
}

export async function GET() {
  const publicKey = vapidPublicKey();
  return NextResponse.json({ configured: !!publicKey, publicKey, devices: await view() });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { action?: string; name?: unknown; subscription?: unknown; id?: unknown } | null;
    if (!body?.action) return NextResponse.json({ error: "action required" }, { status: 400 });

    if (body.action === "subscribe") {
      if (!vapidPublicKey()) return NextResponse.json({ error: "Push is not set up yet (the keys are missing in Vercel)." }, { status: 503 });
      const sub = parseSubscription(body.subscription);
      if (!sub) return NextResponse.json({ error: "That is not a push subscription this site can send to." }, { status: 400 });
      const origin = req.headers.get("origin") || undefined;
      const r = await addDevice({ ...sub, name: body.name, origin });
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
      return NextResponse.json({ ok: true, id: r.device.id, devices: await view() });
    }

    if (body.action === "remove") {
      if (typeof body.id !== "string") return NextResponse.json({ error: "id required" }, { status: 400 });
      const removed = await removeDevice(body.id);
      if (!removed) return NextResponse.json({ error: "No such device." }, { status: 404 });
      return NextResponse.json({ ok: true, devices: await view() });
    }

    if (body.action === "test") {
      if (typeof body.id !== "string") return NextResponse.json({ error: "id required" }, { status: 400 });
      const r = await sendPush({ title: "DFW Dashboard", body: "Test notification. This phone is set up.", url: "/notifications", tag: "test" }, { onlyId: body.id });
      const ok = r.sent > 0;
      const error = ok ? undefined : !r.configured ? "Push is not set up yet (the keys are missing in Vercel)." : r.gone ? "This device's subscription has expired. Turn notifications on again." : r.errors[0] || "No such device.";
      return NextResponse.json({ ok, error, devices: await view() }, { status: ok ? 200 : 502 });
    }

    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ error: "Could not save that. Nothing was changed." }, { status: 500 });
  }
}
