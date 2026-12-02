"use client";

/**
 * The hedge log on the Hedging page (Dec 2026; moved from the AI brief's
 * Hedging cell when the brief left the sidebar). Hedges ACTUALLY put on:
 * log one, close one. Same store and route as before (`pm:hedges`,
 * `POST /api/kv/hedges`, which MERGES by id): this sends ONLY the row that
 * changed and takes the full list back, so a stale tab never writes old rows
 * over newer ones. Nothing is ever deleted; a closed hedge stays on file.
 */

import React, { useEffect, useState } from "react";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { Card } from "@/app/components/redesign/ui";
import type { HedgePos } from "@/app/components/brief/hedge-ledger";

const todayET = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const BTN = "inline-flex h-9 items-center rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const INPUT = "h-9 w-full rounded-control border border-line bg-surface px-2.5 text-[13.5px] text-ink";
const TH = "border-b border-line px-3 py-2 text-[11.5px] font-semibold uppercase tracking-wide text-ink-3 whitespace-nowrap";
const TD = "border-b border-line-soft px-3 py-2 text-[13.5px] tabular-nums";
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : undefined;
};
const isActive = (h: HedgePos, today: string) => h.status === "active" && (!h.expiry || !/^\d{4}-\d{2}-\d{2}$/.test(h.expiry) || h.expiry >= today);

const FIELDS: [keyof HedgePos, string, string][] = [
  ["implementedAt", "Date put on", "date"],
  ["tenorLabel", "Tenor (e.g. 3 months)", "text"],
  ["expiry", "Expiry", "date"],
  ["strikePctOtm", "Strike, % out of the money", "number"],
  ["strikePrice", "Strike price $", "number"],
  ["spotAtEntry", "SPY when put on $", "number"],
  ["premiumUsd", "Premium $ per contract", "number"],
  ["premiumPctOfSpot", "Premium, % of SPY", "number"],
  ["contracts", "Contracts", "number"],
];

export default function HedgeLogPanel() {
  const [hedges, setHedges] = useState<HedgePos[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<Partial<Record<keyof HedgePos, string>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showClosed, toggleClosed] = usePersistedOpen("hedging.log.closed", false);
  const today = todayET();

  useEffect(() => {
    let alive = true;
    fetch("/api/kv/hedges")
      .then((r) => r.json())
      .then((j) => { if (alive) { if (Array.isArray(j?.hedges)) setHedges(j.hedges as HedgePos[]); else setFailed(true); } })
      .catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, []);

  // Sends ONE row; the server merges it by id and returns the whole ledger.
  const send = async (row: HedgePos) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/kv/hedges", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hedges: [row] }) });
      const j = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(j?.hedges)) { setError(j?.error ?? "Could not save. Nothing was changed."); return false; }
      setHedges(j.hedges as HedgePos[]);
      return true;
    } catch {
      setError("Could not save. Nothing was changed.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!form) return;
    const spot = num(form.spotAtEntry);
    const prem = num(form.premiumUsd);
    const row: HedgePos = {
      id: `hedge-${Date.now()}`,
      status: "active",
      implementedAt: form.implementedAt || today,
      tenorLabel: form.tenorLabel || undefined,
      expiry: form.expiry || undefined,
      strikePctOtm: num(form.strikePctOtm),
      strikePrice: num(form.strikePrice),
      spotAtEntry: spot,
      premiumUsd: prem,
      premiumPctOfSpot: num(form.premiumPctOfSpot) ?? (prem != null && spot ? Math.round((prem / spot) * 10000) / 100 : undefined),
      contracts: num(form.contracts),
      notes: form.notes || undefined,
    };
    if (await send(row)) setForm(null);
  };

  const all = hedges ?? [];
  const active = all.filter((h) => isActive(h, today));
  const past = all.filter((h) => !isActive(h, today)).sort((a, b) => b.implementedAt.localeCompare(a.implementedAt));
  const dash = <span className="text-ink-3">—</span>;

  const table = (rows: HedgePos[], canClose: boolean) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse" style={{ minWidth: 760 }}>
        <thead>
          <tr>
            <th className={`${TH} text-left`}>Put on</th>
            <th className={`${TH} text-left`}>Tenor</th>
            <th className={`${TH} text-left`}>Expiry</th>
            <th className={`${TH} text-right`}>Strike</th>
            <th className={`${TH} text-right`}>Premium</th>
            <th className={`${TH} text-right`}>Contracts</th>
            <th className={`${TH} text-left`}>Notes</th>
            <th className={TH} />
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.id}>
              <td className={`${TD} text-left`}>{h.implementedAt}</td>
              <td className={`${TD} text-left`}>{h.tenorLabel || dash}</td>
              <td className={`${TD} text-left`}>{h.expiry || dash}</td>
              <td className={`${TD} text-right`}>{h.strikePrice != null ? `$${h.strikePrice}` : dash}{h.strikePctOtm != null ? <span className="text-ink-3"> · {h.strikePctOtm}% OTM</span> : null}</td>
              <td className={`${TD} text-right`}>{h.premiumPctOfSpot != null ? `${h.premiumPctOfSpot}%` : dash}{h.premiumUsd != null ? <span className="text-ink-3"> · ${h.premiumUsd}</span> : null}</td>
              <td className={`${TD} text-right`}>{h.contracts ?? dash}</td>
              <td className={`${TD} max-w-[260px] text-left text-ink-2`}>{h.notes || dash}</td>
              <td className={`${TD} text-right`}>
                {canClose ? <button type="button" disabled={busy} onClick={() => void send({ ...h, status: "closed" })} className={BTN}>Close</button> : <span className="text-[12.5px] text-ink-3">{h.status === "closed" ? "closed" : "expired"}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <Card
      title="Hedges on the books"
      sub={hedges == null ? (failed ? "could not load" : "loading") : `${active.length} active · ${past.length} closed or expired`}
      right={!form && hedges != null ? <button type="button" onClick={() => setForm({ implementedAt: today })} className="h-9 rounded-control border border-accent bg-accent px-3.5 text-[13.5px] font-semibold text-white hover:opacity-90">Log a hedge</button> : undefined}
      pad={false}
    >
      {error && <p className="border-b border-line-soft px-5 py-2 text-[13.5px] text-neg">{error}</p>}
      {failed && <p className="px-5 py-3 text-[13.5px] text-neg">The hedge log could not be loaded. Refresh the page before logging anything.</p>}

      {form && (
        <div className="border-b border-line px-5 py-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {FIELDS.map(([key, label, type]) => (
              <label key={key} className="flex flex-col gap-1 text-[12.5px] text-ink-3">
                {label}
                <input type={type} value={form[key] ?? ""} onChange={(e) => setForm((f) => ({ ...(f ?? {}), [key]: e.target.value }))} className={INPUT} />
              </label>
            ))}
            <label className="col-span-2 flex flex-col gap-1 text-[12.5px] text-ink-3 md:col-span-3">
              Notes
              <input type="text" value={form.notes ?? ""} onChange={(e) => setForm((f) => ({ ...(f ?? {}), notes: e.target.value }))} className={INPUT} />
            </label>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" onClick={() => void save()} disabled={busy} className="h-9 rounded-control border border-accent bg-accent px-3.5 text-[13.5px] font-semibold text-white hover:opacity-90 disabled:opacity-50">{busy ? "Saving…" : "Save hedge"}</button>
            <button type="button" onClick={() => setForm(null)} className={BTN}>Cancel</button>
          </div>
        </div>
      )}

      {hedges != null && (active.length ? table(active, true) : <p className="px-5 py-3 text-[13.5px] text-ink-2">No active hedge on the books.</p>)}

      {past.length > 0 && (
        <div className="border-t border-line-soft">
          <button type="button" onClick={toggleClosed} aria-expanded={showClosed} className="px-5 py-2.5 text-[13.5px] font-semibold text-accent underline">{showClosed ? "Hide" : "Show"} {past.length} closed or expired</button>
          {showClosed && table(past, false)}
        </div>
      )}
    </Card>
  );
}
