import { createHash } from "node:crypto";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";
import { activeDevices, cleanDeviceName, parseDevice, type PushDevice, type PushKeys } from "@/app/lib/push-shared";

/**
 * The phones that turned notifications on (Dec 2026).
 *
 * Redis: ONE JSON-string key per device, `pm:push-sub:<id>` (id = first 32 hex
 * of SHA-256 of the push endpoint), listed by SCAN, the same shape as the
 * flag log. One key per device means two phones signing up at the same moment
 * cannot overwrite each other, and there is no whole-list write anywhere.
 *
 *   - addDevice: writes that ONE device's key (the same phone re-enabling
 *     replaces its own record and keeps its first-added date).
 *   - removeDevice / markGone: read-modify-write of that ONE key. The record
 *     is kept and marked `removedAt` (nothing is deleted here); a removed
 *     record expires by itself after REMOVED_KEEP_DAYS.
 *   - noteResult: read-modify-write of ONE key (last success / last error).
 *
 * Nothing here reads or writes any other key. String values, so the nightly
 * backup's GET reads them. Losing them only means each phone presses
 * "Turn on" again.
 */

const log = createLogger("Push-store");
const PREFIX = "pm:push-sub:";
const ID_RE = /^[a-f0-9]{32}$/;
const REMOVED_KEEP_DAYS = 30;
/** A runaway guard, far above a small team's phones and laptops. */
export const MAX_DEVICES = 40;

export const deviceIdFor = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex").slice(0, 32);
const key = (id: string) => `${PREFIX}${id}`;

/** Every device record on file, removed ones included. [] on a read error; never seeds. */
export async function listDevices(): Promise<PushDevice[]> {
  try {
    const redis = await getRedis();
    const keys: string[] = [];
    for await (const k of redis.scanIterator({ MATCH: `${PREFIX}*`, COUNT: 200 })) {
      if (Array.isArray(k)) keys.push(...k);
      else keys.push(k);
    }
    if (!keys.length) return [];
    const vals = await redis.mGet(keys);
    const out: PushDevice[] = [];
    for (const v of vals) {
      const d = parseDevice(v);
      if (d) out.push(d);
    }
    return out.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  } catch (e) {
    log.error("could not list devices:", e);
    return [];
  }
}

export type AddResult = { ok: true; device: PushDevice } | { ok: false; error: string };

/** Add (or refresh) ONE device. */
export async function addDevice(input: { endpoint: string; keys: PushKeys; name: unknown; origin?: string }): Promise<AddResult> {
  const redis = await getRedis();
  const id = deviceIdFor(input.endpoint);
  const prior = parseDevice(await redis.get(key(id)));
  if (!prior && activeDevices(await listDevices()).length >= MAX_DEVICES) return { ok: false, error: `There are already ${MAX_DEVICES} devices. Remove one first.` };
  const now = new Date().toISOString();
  const device: PushDevice = {
    id,
    name: cleanDeviceName(input.name),
    endpoint: input.endpoint,
    keys: input.keys,
    ...(input.origin ? { origin: input.origin } : {}),
    addedAt: prior && !prior.removedAt ? prior.addedAt : now,
    ...(prior?.lastOkAt ? { lastOkAt: prior.lastOkAt } : {}),
  };
  // A plain SET also clears the expiry a removed record carried.
  await redis.set(key(id), JSON.stringify(device));
  return { ok: true, device };
}

async function markRemoved(id: string, why: "removed" | "gone"): Promise<PushDevice | null> {
  if (!ID_RE.test(id)) return null;
  const redis = await getRedis();
  const prior = parseDevice(await redis.get(key(id)));
  if (!prior) return null;
  if (prior.removedAt) return prior;
  const next: PushDevice = { ...prior, removedAt: new Date().toISOString(), removedWhy: why };
  await redis.set(key(id), JSON.stringify(next), { EX: REMOVED_KEEP_DAYS * 86400 });
  return next;
}

/** Someone pressed Remove for ONE device. null when there is no such device. */
export const removeDevice = (id: string) => markRemoved(id, "removed");

/** The phone's push service said this subscription no longer exists. Best-effort. */
export async function markGone(id: string): Promise<void> {
  try {
    await markRemoved(id, "gone");
  } catch (e) {
    log.warn("could not mark a device gone:", e);
  }
}

/** Record the last send result on ONE device. Best-effort; never throws. */
export async function noteResult(id: string, result: { ok: true } | { ok: false; error: string }): Promise<void> {
  try {
    if (!ID_RE.test(id)) return;
    const redis = await getRedis();
    const prior = parseDevice(await redis.get(key(id)));
    if (!prior || prior.removedAt) return;
    const now = new Date().toISOString();
    const next: PushDevice = result.ok
      ? { ...prior, lastOkAt: now, lastError: undefined, lastErrorAt: undefined }
      : { ...prior, lastError: result.error.slice(0, 200), lastErrorAt: now };
    await redis.set(key(id), JSON.stringify(next));
  } catch (e) {
    log.warn("could not record a send result:", e);
  }
}
