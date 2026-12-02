"use client";

/**
 * "Notifications on this phone" (Dec 2026): turns push notifications on or off
 * for THIS device, lists every device that has them on (with Remove), sends a
 * test, and shows the three-step guide for the team.
 *
 * Writes only through POST /api/push, ONE device at a time (its own
 * pm:push-sub:<id> key). The phone's own permission and subscription live in
 * the phone; nothing here uses localStorage. Which items are pushed is
 * decided in app/lib/agents/notify-policy.ts, not here.
 */

import React, { useCallback, useEffect, useState } from "react";
import { Explain } from "@/app/components/Explain";
import { Card, fmtAsOf } from "@/app/components/redesign/ui";
import type { PushDeviceView } from "@/app/lib/push-shared";

const BTN = "inline-flex h-9 items-center rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_PRIMARY = "inline-flex h-10 items-center rounded-control border border-accent bg-accent px-4 text-[14px] font-semibold text-white hover:opacity-90 disabled:opacity-50";

type Status = { configured: boolean; publicKey: string | null; devices: PushDeviceView[] };

const supported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIOS = () => typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
const isInstalled = () => typeof window !== "undefined" && (window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

/** The server's id for a subscription: first 32 hex of SHA-256(endpoint). */
async function idFor(endpoint: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function Guide() {
  return (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[14.5px] leading-snug text-ink-2 marker:font-semibold marker:text-ink">
      <li><span className="font-semibold text-ink">Add to Home Screen.</span> On the iPhone, open this site in Safari, tap the Share button, then &ldquo;Add to Home Screen&rdquo;.</li>
      <li><span className="font-semibold text-ink">Sign in.</span> Open &ldquo;DFW Dashboard&rdquo; from the new icon and sign in once more (the app keeps its own sign-in).</li>
      <li><span className="font-semibold text-ink">Allow notifications.</span> In the app, open Notifications, press &ldquo;Turn on notifications&rdquo; and tap Allow.</li>
    </ol>
  );
}

export function PushCard() {
  const [status, setStatus] = useState<Status | null | undefined>(undefined);
  const [thisId, setThisId] = useState<string | null>(null);
  const [env, setEnv] = useState<{ supported: boolean; ios: boolean; installed: boolean; permission: NotificationPermission | "unknown" } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const j = (await fetch("/api/push").then((r) => r.json())) as Status;
      setStatus({ configured: !!j.configured, publicKey: j.publicKey ?? null, devices: j.devices ?? [] });
    } catch {
      setStatus(null);
    }
    const ok = supported();
    setEnv({ supported: ok, ios: isIOS(), installed: isInstalled(), permission: ok ? Notification.permission : "unknown" });
    if (!ok) return;
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      const sub = await reg.pushManager.getSubscription();
      setThisId(sub ? await idFor(sub.endpoint) : null);
    } catch {
      setThisId(null);
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(refresh);
  }, [refresh]);

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; devices?: PushDeviceView[] } | null;
    if (j?.devices) setStatus((s) => (s ? { ...s, devices: j.devices as PushDeviceView[] } : s));
    return { ok: res.ok && !!j?.ok, error: j?.error };
  };

  const turnOn = async () => {
    if (!status?.publicKey) return;
    setBusy(true);
    setNote(null);
    try {
      // Asked first, straight from the tap: iOS only shows the prompt from a tap.
      const permission = await Notification.requestPermission();
      setEnv((e) => (e ? { ...e, permission } : e));
      if (permission !== "granted") {
        setNote({ ok: false, text: "Notifications were not allowed on this device." });
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const options = { userVisibleOnly: true, applicationServerKey: keyBytes(status.publicKey) };
      let sub: PushSubscription;
      try {
        sub = await reg.pushManager.subscribe(options);
      } catch {
        // An older subscription made with other keys: drop it on this device and subscribe again.
        const old = await reg.pushManager.getSubscription();
        if (old) await old.unsubscribe();
        sub = await reg.pushManager.subscribe(options);
      }
      const r = await post({ action: "subscribe", name, subscription: sub.toJSON() });
      if (!r.ok) {
        setNote({ ok: false, text: r.error ?? "Could not save this device. Nothing was changed." });
        return;
      }
      setThisId(await idFor(sub.endpoint));
      setNote({ ok: true, text: "Notifications are on for this device. Press Send a test to check." });
    } catch {
      setNote({ ok: false, text: "Could not turn notifications on. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await post({ action: "remove", id });
      if (!r.ok) {
        setNote({ ok: false, text: r.error ?? "Could not remove it. Nothing was changed." });
        return;
      }
      if (id === thisId) {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        if (sub) await sub.unsubscribe();
        setThisId(null);
      }
    } catch {
      setNote({ ok: false, text: "Could not remove it. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  };

  const test = async (id: string) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await post({ action: "test", id });
      setNote(r.ok ? { ok: true, text: "Test sent. It should arrive within a few seconds." } : { ok: false, text: r.error ?? "The test could not be sent." });
    } catch {
      setNote({ ok: false, text: "The test could not be sent." });
    } finally {
      setBusy(false);
    }
  };

  const devices = status?.devices ?? [];
  const on = !!thisId && devices.some((d) => d.id === thisId);
  const here = typeof window !== "undefined" ? window.location.origin : "";

  // Why the button cannot be offered on this device, if it cannot.
  let blocked: string | null = null;
  if (status === null) blocked = "Could not check the notification settings. Refresh the page.";
  else if (status && !status.configured) blocked = "Push is not set up yet: the keys have not been added in Vercel.";
  else if (env && !env.supported) blocked = env.ios && !env.installed ? "On an iPhone, notifications only work from the home-screen app (iOS 16.4 or later). Follow step 1 below, then open this page from the new icon." : "This browser does not support notifications.";
  else if (env && env.ios && !env.installed) blocked = "On an iPhone, notifications only work from the home-screen app. Follow step 1 below, then open this page from the new icon.";
  else if (env?.permission === "denied") blocked = "Notifications are blocked for this app on this device. Allow them in the phone's Settings › Notifications › DFW Dashboard, then come back.";

  return (
    <Card title="Notifications on this phone" sub={status === undefined || !env ? "checking" : on ? "on for this device" : "off for this device"}>
      <div className="flex flex-col gap-3.5">
        {!on && (
          <>
            {blocked ? (
              <p className="text-[14.5px] font-medium text-warn">{blocked}</p>
            ) : status && env ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Name this device, e.g. Jordan's iPhone" aria-label="Name this device"
                  className="h-10 min-w-0 flex-1 rounded-control border border-line bg-surface px-3 text-[16px] text-ink placeholder:text-ink-3 md:max-w-[320px]" />
                <button type="button" disabled={busy} onClick={() => void turnOn()} className={BTN_PRIMARY}>Turn on notifications</button>
              </div>
            ) : null}
            <Guide />
          </>
        )}

        {note && <p className={`text-[14.5px] font-medium ${note.ok ? "text-pos" : "text-neg"}`}>{note.text}</p>}

        {devices.length > 0 && (
          <div className="overflow-hidden rounded-control border border-line-soft">
            {devices.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-soft px-3.5 py-2.5 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px] font-semibold text-ink">{d.name}{d.id === thisId ? <span className="font-medium text-ink-3"> · this device</span> : null}</div>
                  <div className="text-[13px] text-ink-3">
                    on since {fmtAsOf(d.addedAt.slice(0, 10))}
                    {d.lastOkAt ? ` · last sent ${fmtAsOf(d.lastOkAt.slice(0, 10))}` : ""}
                    {d.origin && here && d.origin !== here ? " · installed from another address (a preview)" : ""}
                  </div>
                  {d.lastError && <div className="text-[13px] font-medium text-warn">Last send failed{d.lastErrorAt ? ` ${fmtAsOf(d.lastErrorAt.slice(0, 10))}` : ""}.</div>}
                </div>
                <button type="button" disabled={busy} onClick={() => void test(d.id)} className={BTN}>Send a test</button>
                <button type="button" disabled={busy} onClick={() => void remove(d.id)} className={BTN}>Remove</button>
              </div>
            ))}
          </div>
        )}

        <Explain prefKey="explain.notifications.push" label={on ? "How to set up another phone, and what is sent" : "What is sent"}>
          {on && <div className="mb-2"><Guide /></div>}
          <p><span className="font-semibold">Sent to the phone as it happens:</span> a holding&apos;s sharp move that the market and its sector do not explain; earnings results against what was expected; a watchlist name at or below its target buy price; and the intraday price alerts. Tapping one opens the dashboard.</p>
          <p className="mt-1">Everything else stays on this page only. The emails for the same items are still sent for now. iPhone notifications need iOS 16.4 or later and only work from the home-screen app, not from Safari.</p>
        </Explain>
      </div>
    </Card>
  );
}
