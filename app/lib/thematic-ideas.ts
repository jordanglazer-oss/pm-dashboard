/**
 * Thematic outlooks as a source of ideas (Dec 2026, the team's request). Pure.
 *
 * A thematic report's summary lists the stocks it names and how it speaks of
 * each (`summary.stocks`, set when the report is filed). A stock the report
 * is POSITIVE on counts on Ideas like a research-list mention: one per
 * report, for as long as the report is inside `countDays` of its own date.
 * Neutral and negative mentions never count. READ-ONLY: nothing is written to
 * pm:research, pm:stocks or the Suggested store, and it never feeds a score,
 * a weight or a trade.
 */

export const THEMATIC_SOURCE = "Thematic";

export type ThematicReportLike = {
  id: string;
  date: string;
  title: string;
  kind?: string;
  summary?: { stocks?: { ticker: string; name: string; stance: string; theme: string; why: string }[] } | null;
};
export type ThematicMention = { ticker: string; name: string; reports: { id: string; title: string; date: string; theme: string; why: string }[] };

const root = (t: string) => t.trim().toUpperCase().replace(/(-T|\.TO|\.U|-U\.TO)$/i, "");
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** Every stock a thematic report on file is positive on, with the reports that name it (newest first). */
export function thematicMentions(reports: ThematicReportLike[], today: string, countDays: number): ThematicMention[] {
  const out = new Map<string, ThematicMention>();
  const recent = reports
    .filter((r) => (r.kind ?? "thematic") === "thematic" && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && daysBetween(r.date, today) <= countDays)
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const r of recent) {
    for (const s of r.summary?.stocks ?? []) {
      if (s.stance !== "positive" || !s.ticker) continue;
      const k = root(s.ticker);
      let m = out.get(k);
      if (!m) {
        m = { ticker: s.ticker, name: s.name || s.ticker, reports: [] };
        out.set(k, m);
      }
      if (!m.reports.some((x) => x.id === r.id)) m.reports.push({ id: r.id, title: r.title, date: r.date, theme: s.theme, why: s.why });
    }
  }
  return [...out.values()];
}
