"use client";

/**
 * "Why?" after a model change (Nov 26 2026 team session).
 *
 * Listens for the `pim-models:membership` event the context raises AFTER a
 * model save has succeeded (or after a Stage changes apply has been reloaded)
 * and shows one small card per name that entered or left a model: one text
 * box, Save and Skip. The model change is already saved by the time a card
 * appears and never depends on it; Skip records nothing.
 *
 * Also exports <WhyForm>, the same one-box form, for the Trade Log.
 */

import React, { useEffect, useState } from "react";
import type { ChangeAction, ModelChangeReason, TradeKind } from "@/app/lib/model-change-reasons";

const BTN = "inline-flex h-7 items-center rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_P = "inline-flex h-7 items-center rounded-control border border-accent bg-accent px-2.5 text-[12.5px] font-semibold !text-white hover:opacity-90 disabled:opacity-50";

const easternToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(new Date());

export async function saveReason(payload: { date: string; symbol: string; action: ChangeAction; reason: string; trade?: TradeKind }): Promise<ModelChangeReason> {
  const r = await fetch("/api/model-change-reasons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const d = (await r.json().catch(() => null)) as { entry?: ModelChangeReason; error?: string } | null;
  if (!r.ok || !d?.entry) throw new Error(d?.error ?? "Could not save the reason.");
  return d.entry;
}

/** One text box with Save and a second button (Skip / Cancel). */
export function WhyForm({
  label,
  date,
  symbol,
  action,
  trade,
  cancelLabel = "Skip",
  onSaved,
  onCancel,
}: {
  label: string;
  date: string;
  symbol: string;
  action: ChangeAction;
  trade?: TradeKind;
  cancelLabel?: string;
  onSaved: (e: ModelChangeReason) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    saveReason({ date, symbol, action, reason: text, ...(trade ? { trade } : {}) })
      .then(onSaved)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not save the reason."))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-1.5 text-left">
      <span className="text-[12.5px] font-semibold text-ink">{label}</span>
      <textarea aria-label={label} value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={600} className="w-full rounded-control border border-line bg-surface px-2 py-1.5 text-[13px] text-ink" />
      <div className="flex items-center gap-2">
        <button type="button" className={BTN_P} disabled={busy || !text.trim()} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" className={BTN} disabled={busy} onClick={onCancel}>{cancelLabel}</button>
        {error && <span className="text-[12.5px] text-neg">{error}</span>}
      </div>
    </div>
  );
}

type Pending = { key: string; symbol: string; action: ChangeAction; date: string };

export function ModelChangeWhy() {
  const [pending, setPending] = useState<Pending[]>([]);

  useEffect(() => {
    const onChange = (ev: Event) => {
      const d = (ev as CustomEvent<{ added?: string[]; removed?: string[] }>).detail;
      const date = easternToday();
      const stamp = Date.now();
      const fresh: Pending[] = [
        ...(d?.added ?? []).map((symbol) => ({ key: `added:${symbol}:${stamp}`, symbol, action: "added" as const, date })),
        ...(d?.removed ?? []).map((symbol) => ({ key: `removed:${symbol}:${stamp}`, symbol, action: "removed" as const, date })),
      ];
      if (!fresh.length) return;
      // A name already asked about and still waiting is not asked twice.
      setPending((prev) => [...prev, ...fresh.filter((f) => !prev.some((p) => p.symbol === f.symbol && p.action === f.action))]);
    };
    window.addEventListener("pim-models:membership", onChange);
    return () => window.removeEventListener("pim-models:membership", onChange);
  }, []);

  if (!pending.length) return null;
  const done = (key: string) => setPending((prev) => prev.filter((p) => p.key !== key));
  return (
    <div role="region" aria-label="Why the model changed" className="fixed bottom-4 right-4 z-40 flex max-h-[70vh] w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-auto rounded-card border border-line bg-surface p-3 shadow-[var(--shadow-card)]">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-bold text-ink">Model change saved</span>
        {pending.length > 1 && <button type="button" className={BTN} onClick={() => setPending([])}>Skip all</button>}
      </div>
      {pending.map((p) => (
        <WhyForm key={p.key} label={`Why was ${p.symbol} ${p.action}?`} date={p.date} symbol={p.symbol} action={p.action} onSaved={() => done(p.key)} onCancel={() => done(p.key)} />
      ))}
    </div>
  );
}
