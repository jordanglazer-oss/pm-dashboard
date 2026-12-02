/**
 * Notification rules (Dec 2 2026, the team's decisions, one by one). The ONE
 * place that says which checks still raise an item and which items email.
 * Pure: no Redis, no fetch. Changing a decision = changing this file.
 *
 *   EMAIL as it happens (the "top three"):
 *     - a holding's sharp move the market / sector does not explain
 *     - earnings results against what was expected
 *     - a watchlist name at or below its target buy price
 *   (Intraday price alerts and the backup alarms are separate mails and stay
 *    on; see STILL_SENT in app/lib/mail-outbox.ts.)
 *
 *   PUSH to the phones (Dec 2026): the same three, as they happen, beside the
 *   email (`pushesNow`), plus the intraday price alerts (sent from the
 *   intraday monitor). The backup alarms stay email only.
 *
 *   IN THE APP ONLY: analyst target cuts, the fund manager review, a hedge
 *     close to expiry, hedging cost unusually low, theme
 *     reviews, the Sunday memo. Missing fund reports and daily inputs not yet
 *     entered are shown live on the Notifications page (no flag to dismiss).
 *
 *   NOT RAISED ANY MORE: weight drift, concentration, thesis housekeeping
 *     (no signed / stale thesis, pillar on watch or broken), the stance watch
 *     (regime label changes), and the "devil's advocate is ready" notice
 *     (the write-ups are read on the Review page, with their context).
 */

export type NotifyFlag = { watcher: string; dedupeKey?: string };

/** Holdings-watch flags come from these watcher ids (the stage that raised it). */
const HOLDINGS_WATCHERS = new Set(["triage", "holdings-investigate", "reconcile"]);

/** Which of the three emailed kinds a flag is, or null (shown in the app only). */
export function emailKind(f: NotifyFlag): "holding-move" | "earnings" | "target-buy" | null {
  const key = f.dedupeKey ?? "";
  if (HOLDINGS_WATCHERS.has(f.watcher) && (key.startsWith("holdings-") || key.startsWith("reconcile-"))) return "holding-move";
  if (f.watcher === "earnings-compare") return "earnings";
  if (f.watcher === "watchlist-watch" && key.startsWith("watchlist-target-")) return "target-buy";
  return null;
}

/** True when this flag is emailed as soon as it is raised. */
export const emailsNow = (f: NotifyFlag): boolean => emailKind(f) !== null;

/**
 * True when this flag is also sent as a push notification to the phones that
 * turned them on (Dec 2026). The SAME three kinds as the email, by design: the
 * email is to be retired once push has proven reliable (the PM's call), and
 * that is done by changing `emailsNow`, not this.
 */
export const pushesNow = (f: NotifyFlag): boolean => emailKind(f) !== null;

/** Checks that no longer run at all. */
export const RETIRED_WATCHERS = new Set(["stance-watch"]);

/** dedupeKey prefixes of findings that are no longer raised. */
const SILENCED_KEYS = [
  "audit-position-drift-", // weight drift
  "audit-stock-over-cap-", // concentration: one stock too large
  "audit-top5-concentration-", // concentration: top five
  "audit-sector-concentration-", // concentration: one sector
  "audit-few-sectors-", // concentration: too few sectors
  "devils-advocate-", // the monthly "write-ups are ready" notice
];

/** True when a finding must NOT become a flag. */
export function isSilenced(f: NotifyFlag): boolean {
  if (RETIRED_WATCHERS.has(f.watcher)) return true;
  const key = f.dedupeKey ?? "";
  // From the portfolio audit ONLY the analyst trend is still raised: weight drift, concentration and
  // the thesis housekeeping items (no signed thesis, stale thesis, pillar on watch / broken, breaker
  // tripped) were all switched off by the team on Dec 2 2026.
  if (f.watcher === "portfolio-audit") return !key.startsWith("audit-analyst-trend-");
  return SILENCED_KEYS.some((p) => key.startsWith(p));
}

/** Notification groups on the page, in display order. */
export type NotifyGroup = "holdings" | "earnings" | "ideas" | "analysts" | "hedging" | "funds" | "thesis" | "weekly" | "other";
export const GROUP_LABEL: Record<NotifyGroup, string> = {
  holdings: "Holding moves",
  earnings: "Earnings",
  ideas: "Watchlist",
  analysts: "Analysts",
  hedging: "Hedging",
  funds: "Fund managers",
  thesis: "Thesis housekeeping",
  weekly: "Themes and weekly memo",
  other: "Other",
};

export function groupOf(f: NotifyFlag): NotifyGroup {
  const key = f.dedupeKey ?? "";
  const kind = emailKind(f);
  if (kind === "holding-move") return "holdings";
  if (kind === "earnings") return "earnings";
  if (f.watcher === "watchlist-watch") return "ideas";
  if (key.startsWith("audit-analyst-trend-")) return "analysts";
  if (f.watcher === "hedge-window") return "hedging";
  if (f.watcher === "manager-watch") return "funds";
  if (f.watcher === "portfolio-audit") return "thesis";
  if (f.watcher === "theme-review" || f.watcher === "theme-detect" || f.watcher === "sunday-memo") return "weekly";
  return "other";
}
