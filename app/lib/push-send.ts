import { sendNotification } from "web-push";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { activeDevices, sendOutcome, type PushDevice, type PushPayload } from "@/app/lib/push-shared";
import { listDevices, markGone, noteResult } from "@/app/lib/push-store";

/**
 * Sends a push notification to every phone that turned them on (Dec 2026).
 *
 * Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, set ONLY as Vercel environment
 * variables (never in the repo). With either missing nothing is sent and
 * every caller carries on. The content is encrypted for the phone; the push
 * service (Apple, Google, Mozilla) only relays it.
 *
 * Every function here is best-effort and NEVER throws: a push that fails must
 * not fail whatever raised it. Redis: reads the device keys, writes ONE
 * device's last result (push-store.ts) and the daily counter
 * pm:agent-state:push-count:<date> (expires after 3 days; safe to nuke).
 */

const log = createLogger("Push");
const SITE = "https://www.dfwdashboard.app";
const TIMEOUT_MS = 8000;
/** At most this many pushes a day from automatic checks, so a misbehaving check cannot flood the phones. */
export const MAX_PUSHES_PER_DAY = 30;

const etDay = (d: Date = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);

export function vapidPublicKey(): string | null {
  const pub = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || "").trim();
  return pub && priv ? pub : null;
}

function vapid(): { subject: string; publicKey: string; privateKey: string } | null {
  const publicKey = vapidPublicKey();
  if (!publicKey) return null;
  return { subject: SITE, publicKey, privateKey: (process.env.VAPID_PRIVATE_KEY || "").trim() };
}

export type PushResult = { configured: boolean; devices: number; sent: number; failed: number; gone: number; capped?: boolean; errors: string[] };
const NOTHING: PushResult = { configured: false, devices: 0, sent: 0, failed: 0, gone: 0, errors: [] };

async function sendOne(d: PushDevice, body: string, keys: NonNullable<ReturnType<typeof vapid>>): Promise<{ outcome: "ok" | "gone" | "failed"; error?: string }> {
  try {
    const res = await sendNotification({ endpoint: d.endpoint, keys: d.keys }, body, { vapidDetails: keys, TTL: 12 * 3600, urgency: "high", timeout: TIMEOUT_MS });
    return { outcome: sendOutcome(res.statusCode) };
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    const outcome = sendOutcome(status);
    return { outcome: outcome === "ok" ? "failed" : outcome, error: `${status ?? "no answer"}${e instanceof Error && e.message ? `: ${e.message}` : ""}`.slice(0, 200) };
  }
}

/**
 * Send one push. `onlyId` sends to that single device (the "Send a test"
 * button). `counted` pushes (the automatic ones) stop at MAX_PUSHES_PER_DAY.
 */
export async function sendPush(payload: PushPayload, opts: { onlyId?: string; counted?: boolean } = {}): Promise<PushResult> {
  try {
    const keys = vapid();
    if (!keys) return NOTHING;
    const all = activeDevices(await listDevices());
    const targets = opts.onlyId ? all.filter((d) => d.id === opts.onlyId) : all;
    const result: PushResult = { configured: true, devices: targets.length, sent: 0, failed: 0, gone: 0, errors: [] };
    if (!targets.length) return result;

    if (opts.counted) {
      const redis = await getRedis();
      const counter = `pm:agent-state:push-count:${etDay()}`;
      const n = await redis.incr(counter);
      if (n === 1) await redis.expire(counter, 3 * 86400);
      if (n > MAX_PUSHES_PER_DAY) return { ...result, capped: true };
    }

    const body = JSON.stringify(payload);
    await Promise.all(
      targets.map(async (d) => {
        const r = await sendOne(d, body, keys);
        if (r.outcome === "ok") {
          result.sent++;
          await noteResult(d.id, { ok: true });
        } else if (r.outcome === "gone") {
          result.gone++;
          await markGone(d.id);
        } else {
          result.failed++;
          if (r.error) result.errors.push(`${d.name}: ${r.error}`);
          await noteResult(d.id, { ok: false, error: r.error ?? "failed" });
        }
      }),
    );
    if (result.failed || result.gone) log.warn(`sent ${result.sent}, failed ${result.failed}, gone ${result.gone}`);
    return result;
  } catch (e) {
    log.error("push failed:", e);
    return { ...NOTHING, errors: [e instanceof Error ? e.message : String(e)] };
  }
}
