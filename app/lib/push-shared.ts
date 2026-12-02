/**
 * Push notifications: the pure parts (Dec 2026). No Redis, no network, safe to
 * import from the browser. Tested in tests/push.test.ts.
 *
 * A "device" is one phone (or browser) that turned notifications on. The site
 * has one shared password, so there are no people here, only named devices.
 */

import { displayTicker } from "@/app/lib/ticker";
import { tidyTitle } from "@/app/lib/agents/notify-text";

export type PushKeys = { p256dh: string; auth: string };

export type PushDevice = {
  /** First 32 hex characters of SHA-256(endpoint): the same phone re-enabling replaces its own record. */
  id: string;
  name: string;
  endpoint: string;
  keys: PushKeys;
  /** The site address the phone installed the app from (live site or a preview). */
  origin?: string;
  addedAt: string;
  lastOkAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  /** Set when someone pressed Remove, or the phone's push service said the subscription is gone. */
  removedAt?: string;
  removedWhy?: "removed" | "gone";
};

/** What the page is shown: never the endpoint or the keys. */
export type PushDeviceView = Pick<PushDevice, "id" | "name" | "origin" | "addedAt" | "lastOkAt" | "lastError" | "lastErrorAt">;

export type PushPayload = { title: string; body: string; url: string; tag?: string };

/** Push services a subscription may point at. The server only ever posts to these. */
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 2000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

const B64URL = /^[A-Za-z0-9_-]{8,200}$/;

/** The subscription a browser hands back, checked. null when it is not one we can send to. */
export function parseSubscription(raw: unknown): { endpoint: string; keys: PushKeys } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (!isPushEndpoint(r.endpoint)) return null;
  const p256dh = r.keys?.p256dh;
  const auth = r.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || !B64URL.test(p256dh) || !B64URL.test(auth)) return null;
  return { endpoint: r.endpoint, keys: { p256dh, auth } };
}

/** A device name as typed, tidied: one line, at most 40 characters, "This device" when empty. */
export function cleanDeviceName(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim() : "";
  return s || "This device";
}

/** A stored record read back. null when it is not a device (never guessed at). */
export function parseDevice(raw: string | null | undefined): PushDevice | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<PushDevice>;
    if (!d || typeof d.id !== "string" || typeof d.endpoint !== "string" || !d.keys || typeof d.keys.p256dh !== "string" || typeof d.keys.auth !== "string") return null;
    return d as PushDevice;
  } catch {
    return null;
  }
}

/** Devices a push goes to: not removed, and pointing at a real push service. */
export const activeDevices = (list: PushDevice[]): PushDevice[] => list.filter((d) => !d.removedAt && isPushEndpoint(d.endpoint));

export const deviceView = (d: PushDevice): PushDeviceView => ({
  id: d.id,
  name: d.name,
  ...(d.origin ? { origin: d.origin } : {}),
  addedAt: d.addedAt,
  ...(d.lastOkAt ? { lastOkAt: d.lastOkAt } : {}),
  ...(d.lastError ? { lastError: d.lastError, lastErrorAt: d.lastErrorAt } : {}),
});

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** The push for one notification item. Tapping it opens the Notifications page. */
export function flagPush(f: { id: string; ticker?: string; title: string; detail: string }): PushPayload {
  const title = tidyTitle(f.title, f.ticker) || f.title;
  return {
    title: clip(`${f.ticker ? `${displayTicker(f.ticker)}: ` : ""}${title}`, 110),
    body: clip(f.detail.replace(/\s+/g, " ").trim(), 220),
    url: "/notifications",
    tag: `flag-${f.id}`,
  };
}

/** The push for an intraday price alert: the biggest move as the title, the rest as lines. */
export function intradayPush(lines: string[], head: string, day: string): PushPayload {
  const more = lines.length > 1 ? ` +${lines.length - 1} more` : "";
  return {
    title: clip(`Price alert: ${head}${more}`, 110),
    body: clip(lines.slice(0, 4).join("\n"), 300),
    url: "/holdings",
    tag: `intraday-${day}`,
  };
}

/** What a push service's answer means for the device: keep it, or it is gone for good. */
export function sendOutcome(statusCode: number | undefined): "ok" | "gone" | "failed" {
  if (statusCode != null && statusCode >= 200 && statusCode < 300) return "ok";
  if (statusCode === 404 || statusCode === 410) return "gone";
  return "failed";
}
