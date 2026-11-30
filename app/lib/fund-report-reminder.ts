/**
 * Monthly reminder to send in updated Morningstar fund reports (Nov 2026, at
 * the PM's request). One email on the first weekday run of each month listing
 * every mutual fund held in a model with the date of the report on file (or
 * "none on file"), and how to send a new one. A new report for a fund
 * replaces the previous one (the prior versions stay in pm:fund-reports history).
 *
 * READ-ONLY apart from the once-a-month marker pm:fund-report-reminder:<YYYY-MM>
 * (70-day expiry; safe to nuke) and the queued email. Never throws.
 */

import { getRedis } from "./redis";
import { enqueueMail } from "./mail-outbox";
import { createLogger } from "./logger";

const log = createLogger("Fund-report-reminder");
/** A report filed longer ago than this is listed as due. */
export const FUND_REPORT_DUE_DAYS = 30;

export type ReminderFund = { code: string; name: string };
export type ReminderLine = { code: string; name: string; filedOn: string | null; holdingsAsOf: string | null; due: boolean };

const root = (t: string) => t.toUpperCase().replace(/(\.TO|-T)$/, "");
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** PURE: one line per fund, due ones first. `latest` maps a fund code to its report on file. */
export function reminderLines(funds: ReminderFund[], latest: Record<string, { filedAt?: string; holdingsAsOf?: string } | undefined>, today: string): ReminderLine[] {
  const byRoot = new Map(Object.entries(latest).map(([k, v]) => [root(k), v]));
  return funds
    .map((f) => {
      const r = byRoot.get(root(f.code));
      const filedOn = r?.filedAt?.slice(0, 10) ?? null;
      return { code: f.code, name: f.name, filedOn, holdingsAsOf: r?.holdingsAsOf ?? null, due: !filedOn || days(filedOn, today) > FUND_REPORT_DUE_DAYS };
    })
    .sort((a, b) => Number(b.due) - Number(a.due) || a.code.localeCompare(b.code));
}

/** PURE: the email. Null when there are no funds to ask about. */
export function reminderEmail(lines: ReminderLine[], month: string): { subject: string; text: string } | null {
  if (!lines.length) return null;
  const due = lines.filter((l) => l.due);
  const row = (l: ReminderLine) => `  ${l.code}  ${l.name}\n      ${l.filedOn ? `report filed ${l.filedOn}${l.holdingsAsOf ? `, holdings as of ${l.holdingsAsOf}` : ""}` : "no Morningstar report on file"}`;
  const text = [
    `Morningstar fund reports: ${due.length} of ${lines.length} funds are due for a new report (${month}).`,
    "",
    ...(due.length ? ["DUE", ...due.map(row), ""] : []),
    ...(lines.length > due.length ? ["UP TO DATE", ...lines.filter((l) => !l.due).map(row), ""] : []),
    "HOW TO SEND ONE",
    "  1. Save the fund's Morningstar page as a PDF named  <CODE> - Morningstar.pdf  (for example  FID5982 - Morningstar.pdf).",
    "  2. Email it to the dashboard inbox with the subject  Analyst Report: <CODE>  (one fund per email).",
    "  3. Or open the fund's page on the dashboard and use \"Upload the Morningstar report\".",
    "",
    "A new report replaces the one on file for that fund; the earlier versions are kept as history.",
  ].join("\n");
  return { subject: `Fund reports due: ${due.length} of ${lines.length} (${month})`, text };
}

type StockLite = { ticker: string; name?: string; instrumentType?: string };

/** Mutual funds held in any model: codes from pm:pim-models, names and type from pm:stocks. */
async function heldFunds(): Promise<ReminderFund[]> {
  const redis = await getRedis();
  const [modelsRaw, stocksRaw] = await Promise.all([redis.get("pm:pim-models"), redis.get("pm:stocks")]);
  if (!modelsRaw || !stocksRaw) return [];
  const models = JSON.parse(modelsRaw) as { groups?: { holdings?: { symbol?: string }[] }[] };
  const stocks = JSON.parse(stocksRaw) as StockLite[];
  if (!Array.isArray(stocks)) return [];
  const held = new Set<string>();
  for (const g of models.groups ?? []) for (const h of g.holdings ?? []) if (h.symbol) held.add(root(h.symbol));
  const out = new Map<string, ReminderFund>();
  for (const s of stocks) if (s.instrumentType === "mutual-fund" && held.has(root(s.ticker))) out.set(root(s.ticker), { code: root(s.ticker), name: s.name ?? "" });
  return [...out.values()];
}

export async function previewFundReportReminder(today: string): Promise<{ lines: ReminderLine[]; email: { subject: string; text: string } | null }> {
  const redis = await getRedis();
  const funds = await heldFunds();
  const raw = await redis.get("pm:fund-reports");
  const store = raw ? (JSON.parse(raw) as { reports?: Record<string, { latest?: { filedAt?: string; report?: { holdingsAsOf?: string } } }> }) : {};
  const latest = Object.fromEntries(Object.entries(store.reports ?? {}).map(([k, v]) => [k, { filedAt: v.latest?.filedAt, holdingsAsOf: v.latest?.report?.holdingsAsOf }]));
  const lines = reminderLines(funds, latest, today);
  return { lines, email: reminderEmail(lines, today.slice(0, 7)) };
}

/** Queue this month's reminder once. Never throws. */
export async function sendFundReportReminderIfDue(today: string): Promise<{ queued: boolean; reason?: string }> {
  try {
    const to = process.env.ALERT_EMAIL_TO;
    if (!to) return { queued: false, reason: "ALERT_EMAIL_TO not set" };
    const month = today.slice(0, 7);
    const { email } = await previewFundReportReminder(today);
    if (!email) return { queued: false, reason: "no mutual funds in the models" };
    const redis = await getRedis();
    const first = await redis.set(`pm:fund-report-reminder:${month}`, new Date().toISOString(), { NX: true, EX: 70 * 86_400 });
    if (first === null) return { queued: false, reason: "already sent this month" };
    const queued = await enqueueMail({ id: `fund-reports-${month}`, to, subject: email.subject, text: email.text, queuedAt: new Date().toISOString() });
    return { queued, ...(queued ? {} : { reason: "not queued" }) };
  } catch (e) {
    log.warn("failed:", e);
    return { queued: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
