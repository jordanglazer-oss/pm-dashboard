"use client";

/**
 * Notifications (Dec 2 2026; replaces "Watchers" in the sidebar). ONE list of
 * what needs a look, most important first, each with the fact behind it and
 * Done / Dismiss. Then live housekeeping (nothing to dismiss: it clears when
 * the thing is done), this week's memo, and what was handled.
 *
 * Which checks raise an item and which also email is decided in ONE file,
 * app/lib/agents/notify-policy.ts. This page READS the flags and writes only
 * the PM's Done / Dismiss on ONE flag through the existing route
 * (POST /api/agents/flags/<id>, read-modify-write of that flag's own key).
 * Nothing here trades or changes the book. The older page with every check's
 * run log, spend and settings is still at /monitor.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useStocks } from "@/app/lib/StockContext";
import { displayTicker } from "@/app/lib/ticker";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { Explain } from "@/app/components/Explain";
import { manualStatus } from "@/app/components/redesign/facts";
import { Card, Empty, Loading, Page, fmtAsOf, todayET } from "@/app/components/redesign/ui";
import type { AgentFlag } from "@/app/lib/agents/flags";
import type { Memo } from "@/app/lib/agents/sunday-memo";
import type { FundDataWithReport } from "@/app/lib/fund-report-shared";
import { GROUP_LABEL, emailKind, groupOf, isSilenced, type NotifyGroup } from "@/app/lib/agents/notify-policy";
import { tidyTitle, toBullets } from "@/app/lib/agents/notify-text";
import { PushCard } from "./PushCard";

const RANK: Record<AgentFlag["priority"], number> = { high: 0, medium: 1, low: 2 };
const DOT: Record<AgentFlag["priority"], string> = { high: "bg-neg", medium: "bg-warn", low: "bg-ink-3" };
const PRIORITY_WORD: Record<AgentFlag["priority"], string> = { high: "High", medium: "Medium", low: "Low" };
const BTN = "inline-flex h-9 items-center rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-ink-2 hover:bg-surface-hover disabled:opacity-50";
const BTN_PRIMARY = "inline-flex h-9 items-center rounded-control border border-accent bg-accent px-3.5 text-[13.5px] font-semibold text-white hover:opacity-90 disabled:opacity-50";
const root = (t: string) => t.toUpperCase().replace(/(\.TO|-T)$/, "");
const FUND_REPORT_DUE_DAYS = 30;

/** The open items a person should see: open, and not a kind the team switched off. */
export const visibleOpen = (flags: AgentFlag[]) => flags.filter((f) => f.status === "open" && !isSilenced(f)).sort((a, b) => RANK[a.priority] - RANK[b.priority] || b.createdAt.localeCompare(a.createdAt));

/** The sections of "Needs a look", in the order shown. */
const GROUP_ORDER: NotifyGroup[] = ["holdings", "earnings", "ideas", "analysts", "hedging", "funds", "weekly", "thesis", "other"];

function Item({ flag, busy, onAct, showGroup = false }: { flag: AgentFlag; busy: boolean; onAct: (action: "act" | "dismiss" | "reopen") => void; showGroup?: boolean }) {
  const open = flag.status === "open";
  const title = tidyTitle(flag.title, flag.ticker) || GROUP_LABEL[groupOf(flag)];
  const bullets = toBullets(flag.detail);
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft px-5 py-4 last:border-b-0 md:flex-row md:items-start md:gap-5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-ink-3">
          <span className="inline-flex items-center gap-1.5 font-semibold text-ink-2"><span className={`h-2 w-2 rounded-full ${DOT[flag.priority]}`} />{PRIORITY_WORD[flag.priority]}</span>
          {showGroup && <span className="rounded-full border border-line bg-surface-2 px-2 py-0.5 font-medium text-ink-2">{GROUP_LABEL[groupOf(flag)]}</span>}
          <span>{fmtAsOf((flag.detailAt ?? flag.createdAt).slice(0, 10))}</span>
          {emailKind(flag) && flag.emailedAt && <span title="This item was also emailed when it was raised">emailed</span>}
          {flag.pushedAt && <span title="This item was also sent to the phones as a notification">sent to phones</span>}
          {!open && <span className="font-medium text-ink-2">{flag.status === "acted" ? "Done" : "Dismissed"}{flag.resolvedAt ? ` ${fmtAsOf(flag.resolvedAt.slice(0, 10))}` : ""}</span>}
        </div>
        <div className="mt-1 text-[16px] font-semibold leading-snug text-ink">
          {flag.ticker && <Link href={`/stock/${encodeURIComponent(flag.ticker.toLowerCase())}`} className="!text-accent hover:underline">{displayTicker(flag.ticker)}</Link>}
          {flag.ticker ? " · " : ""}{title}
        </div>
        {bullets.length > 0 && (
          <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-5 text-[14.5px] leading-snug text-ink-2 marker:text-ink-3">
            {bullets.map((b, i) => <li key={i}>{b}</li>)}
          </ul>
        )}
        {flag.suggestion && <p className="mt-1 text-[14px] leading-relaxed text-ink-3"><span className="font-semibold text-ink-2">Consider:</span> {flag.suggestion}</p>}
        {flag.factCheck && (flag.factCheck.verdict === "partly" || flag.factCheck.verdict === "unsupported") && (
          <p className="mt-1 text-[14px] font-medium text-warn">Not fully confirmed against its sources{flag.factCheck.problems.length ? `: ${flag.factCheck.problems[0]}` : "."}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {open ? (
          <>
            <button type="button" disabled={busy} onClick={() => onAct("act")} className={BTN_PRIMARY}>Done</button>
            <button type="button" disabled={busy} onClick={() => onAct("dismiss")} className={BTN}>Dismiss</button>
          </>
        ) : (
          <button type="button" disabled={busy} onClick={() => onAct("reopen")} className={BTN}>Reopen</button>
        )}
      </div>
    </div>
  );
}

type Backup = { status?: "ok" | "warning" | "critical"; ageHours?: number | null; message?: string };

/** Things that clear on their own once done: no flag, no dismissing. */
function Housekeeping() {
  const { marketData, scoredStocks, pimModels } = useStocks();
  const [backup, setBackup] = useState<Backup | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    fetch("/api/admin/backup-health").then((r) => r.json()).then((j) => alive && setBackup(j as Backup)).catch(() => alive && setBackup(null));
    return () => { alive = false; };
  }, []);
  const today = todayET();
  const inputs = manualStatus(marketData, today);
  const stale = inputs.filter((r) => !r.today);
  const funds = useMemo(() => {
    const held = new Set<string>();
    for (const g of pimModels.groups ?? []) for (const h of g.holdings ?? []) held.add(root(h.symbol));
    return scoredStocks
      .filter((s) => s.instrumentType === "mutual-fund" && held.has(root(s.ticker)))
      .map((s) => {
        const filedAt = (s.fundData as FundDataWithReport | undefined)?.morningstar?.filedAt ?? null;
        const age = filedAt ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${filedAt.slice(0, 10)}T00:00:00Z`)) / 86_400_000) : null;
        return { ticker: s.ticker, due: age == null || age > FUND_REPORT_DUE_DAYS };
      });
  }, [scoredStocks, pimModels, today]);
  const due = funds.filter((f) => f.due);

  const rows: { label: string; ok: boolean; text: string; href: string; action: string }[] = [
    {
      label: "Daily inputs",
      ok: stale.length === 0,
      text: stale.length === 0 ? `All ${inputs.length} hand-entered numbers were updated today.` : `${stale.length} of ${inputs.length} hand-entered numbers not updated today.`,
      href: "/sentiment",
      action: "Enter them on Sentiment",
    },
    {
      label: "Morningstar fund reports",
      ok: due.length === 0,
      text: funds.length === 0 ? "No mutual funds in the models." : due.length === 0 ? `All ${funds.length} funds have a report from the last ${FUND_REPORT_DUE_DAYS} days.` : `${due.length} of ${funds.length} funds need an updated report: ${due.map((f) => displayTicker(f.ticker)).join(", ")}.`,
      href: "/managers",
      action: "Upload on Third-Party Managers",
    },
    {
      label: "Nightly backup",
      ok: backup?.status === "ok",
      text: backup === undefined ? "Checking…" : backup === null || !backup.status ? "Could not check the backup." : backup.status === "ok" ? `Last backup ${Math.round(backup.ageHours ?? 0)} hours ago.` : backup.message || `Last backup ${backup.ageHours != null ? `${Math.round(backup.ageHours)} hours ago` : "not found"}.`,
      href: "/admin/health",
      action: "Open Health",
    },
  ];
  const open = rows.filter((r) => !r.ok).length;
  return (
    <Card title="Housekeeping" sub={open ? `${open} to do` : "all done"} pad={false}>
      {rows.map((r) => (
        <div key={r.label} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line-soft px-5 py-3 last:border-b-0">
          <span className={`h-2 w-2 shrink-0 rounded-full ${r.ok ? "bg-pos" : "bg-warn"}`} />
          <span className="w-[210px] shrink-0 text-[14.5px] font-semibold text-ink">{r.label}</span>
          <span className="min-w-0 flex-1 text-[14.5px] text-ink-2">{r.text}</span>
          {!r.ok && <Link href={r.href} className="text-[14px] font-semibold !text-accent underline">{r.action}</Link>}
        </div>
      ))}
    </Card>
  );
}

function WeeklyMemo() {
  const [memo, setMemo] = useState<Memo | null | undefined>(undefined);
  const [open, toggle] = usePersistedOpen("notifications.memo", false);
  useEffect(() => {
    let alive = true;
    fetch("/api/agents/sunday-memo").then((r) => r.json()).then((j) => alive && setMemo(((j as { memos?: Memo[] }).memos ?? [])[0] ?? null)).catch(() => alive && setMemo(null));
    return () => { alive = false; };
  }, []);
  if (!memo) return null;
  return (
    <Card title="This week's memo" sub={`written ${fmtAsOf(memo.date)}`} right={<button type="button" onClick={toggle} aria-expanded={open} className={BTN}>{open ? "Hide" : "Read"}</button>} pad={false}>
      <p className="px-5 py-3 text-[15px] font-semibold leading-snug text-ink">{memo.headline}</p>
      {open && (
        <ul className="flex flex-col gap-2.5 border-t border-line-soft px-5 py-3.5">
          {memo.items.map((it, i) => (
            <li key={i}>
              <div className="text-[14.5px] font-semibold text-ink">{it.title}</div>
              <p className="text-[14.5px] leading-relaxed text-ink-2">{it.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function NotificationsPage() {
  const [flags, setFlags] = useState<AgentFlag[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handledOpen, toggleHandled] = usePersistedOpen("notifications.handled", false);
  const { uiPrefs, setUiPref } = useStocks();

  const load = useCallback(async () => {
    try {
      const j = (await fetch("/api/agents/flags").then((r) => r.json())) as { flags?: AgentFlag[] };
      setFlags(j.flags ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const act = async (flag: AgentFlag, action: "act" | "dismiss" | "reopen") => {
    setBusy(flag.id);
    setError(null);
    try {
      const res = await fetch(`/api/agents/flags/${flag.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const j = (await res.json().catch(() => null)) as { flag?: AgentFlag; error?: string } | null;
      if (!res.ok || !j?.flag) setError(j?.error ?? "Could not save that. Nothing was changed.");
      else {
        setFlags((prev) => (prev ?? []).map((f) => (f.id === flag.id ? (j.flag as AgentFlag) : f)));
        // Tell the sidebar count to refresh.
        window.dispatchEvent(new Event("pm:notifications-changed"));
      }
    } catch {
      setError("Could not save that. Nothing was changed.");
    } finally {
      setBusy(null);
    }
  };

  const open = useMemo(() => visibleOpen(flags ?? []), [flags]);
  const handled = useMemo(() => (flags ?? []).filter((f) => f.status !== "open" && !isSilenced(f)).sort((a, b) => (b.resolvedAt ?? b.updatedAt).localeCompare(a.resolvedAt ?? a.updatedAt)).slice(0, 40), [flags]);
  const high = open.filter((f) => f.priority === "high").length;
  // The types that have something open, in the page's order; the chosen one persists (pm:ui-prefs).
  const groups = GROUP_ORDER.filter((g) => open.some((f) => groupOf(f) === g));
  const saved = uiPrefs["notifications.type"];
  const picked: "all" | NotifyGroup = typeof saved === "string" && groups.includes(saved as NotifyGroup) ? (saved as NotifyGroup) : "all";
  const shown = picked === "all" ? open : open.filter((f) => groupOf(f) === picked);

  return (
    <Page title="Notifications" lede="What needs a look. Done or Dismiss clears an item.">
      <Card title="Needs a look" sub={flags == null ? (failed ? "could not load" : "loading") : open.length ? `${open.length} open${high ? ` · ${high} high` : ""}` : "nothing open"} pad={false}>
        {error && <p className="border-b border-line-soft px-5 py-2.5 text-[14px] text-neg">{error}</p>}
        {flags == null ? (
          <div className="px-5 py-4">{failed ? <Empty>The notifications could not be loaded. Refresh the page.</Empty> : <Loading what="Loading notifications" />}</div>
        ) : open.length === 0 ? (
          <div className="px-5 py-4"><Empty>Nothing needs a look right now.</Empty></div>
        ) : (
          <>
            {/* One type at a time; the red badge is how many are open in each. */}
            <div className="flex flex-wrap items-center gap-2 border-b border-line-soft px-5 py-3" role="tablist" aria-label="Notification type">
              {(["all", ...groups] as ("all" | NotifyGroup)[]).map((g) => {
                const n = g === "all" ? open.length : open.filter((f) => groupOf(f) === g).length;
                const on = picked === g;
                return (
                  <button key={g} type="button" role="tab" aria-selected={on} onClick={() => setUiPref("notifications.type", g)}
                    className={`inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13.5px] font-semibold ${on ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-2 hover:bg-surface-hover"}`}>
                    <span>{g === "all" ? "All" : GROUP_LABEL[g]}</span>
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-neg px-1.5 text-[12px] font-bold leading-none text-white">{n}</span>
                  </button>
                );
              })}
            </div>
            {shown.map((f) => <Item key={f.id} flag={f} busy={busy === f.id} onAct={(a) => void act(f, a)} showGroup={picked === "all"} />)}
          </>
        )}
      </Card>

      <PushCard />
      <Housekeeping />
      <WeeklyMemo />

      <Card title="Handled" sub={`${handled.length} most recent`} right={<button type="button" onClick={toggleHandled} aria-expanded={handledOpen} className={BTN}>{handledOpen ? "Hide" : "Show"}</button>} pad={false}>
        {handledOpen && (handled.length ? handled.map((f) => <Item key={f.id} flag={f} busy={busy === f.id} onAct={(a) => void act(f, a)} showGroup />) : <div className="px-5 py-3"><Empty>Nothing handled yet.</Empty></div>)}
      </Card>

      <div className="flex flex-col gap-1.5 px-1">
        <Explain prefKey="explain.notifications.rules" label="What is checked, and what is emailed">
          <p><span className="font-semibold">Emailed as it happens:</span> a holding&apos;s sharp move that the market and its sector do not explain; earnings results against what was expected; a watchlist name at or below its target buy price. Intraday price alerts and the backup alarm also email.</p>
          <p className="mt-1"><span className="font-semibold">Sent to the phones:</span> the same three, and the intraday price alerts, on every device that turned notifications on above.</p>
          <p className="mt-1"><span className="font-semibold">Shown here only:</span> analyst target cuts, the monthly fund manager review, a hedge within three weeks of expiry, hedging unusually cheap (3-month volatility in the lowest fifth of its full history, about 16 years), theme reviews and the Sunday memo.</p>
          <p className="mt-1"><span className="font-semibold">No longer raised:</span> weight drift, concentration, thesis housekeeping and regime label changes. The monthly devil&apos;s advocate write-ups are on the <Link href="/review" className="font-semibold !text-accent underline">Review</Link> page.</p>
          <p className="mt-1">Each check&apos;s run log, the month&apos;s AI spend and the on / off switches are on the <Link href="/monitor" className="font-semibold !text-accent underline">checks and settings</Link> page.</p>
        </Explain>
      </div>
    </Page>
  );
}
