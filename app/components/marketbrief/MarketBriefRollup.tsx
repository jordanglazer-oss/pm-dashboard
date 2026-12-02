"use client";

/**
 * Market Brief — a one-minute read (Nov 27 2026 team session, on top of the
 * Nov 26 roll-up). Top to bottom:
 *
 *   1. the market line (eight figures, no scrolling);
 *   2. what the strategists and the technicians are saying, with THEIR
 *      support / resistance levels for the broad market (S&P 500, Nasdaq,
 *      small caps); every other instrument's levels one click deeper;
 *   3. sentiment and the cost of hedging, one line each;
 *   4. the calendar: Earnings (our names and market bellwethers) and Macro.
 *
 * Facts and the strategists' own views only: no regime call, no "deploy"
 * recommendation, no opinion of ours. READ-ONLY: it makes no model call of
 * its own and no option-price request (Hedging reads the saved history).
 * The AI-written brief at /brief keeps generating in the background.
 */

import { LevelTable, type LevelRow } from "@/app/components/LevelTable";
import { MorningNotePanel } from "@/app/components/brief/MorningNotePanel";
import React, { useMemo } from "react";
import Link from "next/link";
import type { StrategistReport } from "@/app/lib/strategist-reports";
import type { FundstratView } from "@/app/api/fundstrat-view/route";
import type { HedgingHistory } from "@/app/api/kv/hedging-history/route";
import type { ActiveLevel } from "@/app/lib/fundstrat-levels";
import type { MarketBriefData } from "@/app/lib/market-brief-load";
import { collectLevels, fmtLineChange, fmtLineValue, splitLevels, type BriefEarningsRow, type BriefLevel, type MarketLineItem } from "@/app/lib/market-brief";
import { STRATEGIST_SOURCES, latestRead, resolveStance, strategistRollup, type FundstratReads, type StanceOverrides } from "@/app/lib/strategist-sources";
import { HEADLINE_DEFAULT, hedgeHeadline } from "@/app/lib/hedging-headline";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { useStocks } from "@/app/lib/StockContext";
import { Explain } from "@/app/components/Explain";
import { useFacts, useGet } from "@/app/components/redesign/data";
import { Card, Empty, Loading, Page, Tag, fmtAsOf } from "@/app/components/redesign/ui";
import { displayTicker } from "@/app/lib/ticker";

const SENTIMENT_RULE = { fearAtOrBelow: 25, greedAtOrAbove: 75 };
const ET = "America/New_York";

/** "Nov 27, 4:00 pm ET" for a quote time. */
function fmtQuoteTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = new Intl.DateTimeFormat("en-US", { timeZone: ET, month: "short", day: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: ET, hour: "numeric", minute: "2-digit" }).format(d).toLowerCase();
  return `${day}, ${time} ET`;
}
const fmtDay = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
const changeTone = (v: number | null) => (v == null || v === 0 ? "text-ink-2" : v > 0 ? "text-pos" : "text-neg");

// ── 1. Market line ────────────────────────────────────────────────

function MarketLine({ items, asOf, loading }: { items: MarketLineItem[] | null; asOf: string | null; loading: boolean }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-1">
        <span className="text-[12.5px] font-semibold uppercase tracking-[0.14em] text-accent">Markets</span>
        <span className="text-[13px] text-ink-3">{asOf ? `as of ${fmtQuoteTime(asOf)}` : loading ? "loading" : "no quotes"}</span>
      </div>
      {!items ? (
        <Card>{loading ? <Loading what="Loading markets" /> : <Empty>Market quotes are not available right now.</Empty>}</Card>
      ) : (
        // One tile per market: four across, two rows, so no figure is squeezed.
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {items.map((i) => (
            <div key={i.key} className="flex min-w-0 flex-col gap-0.5 rounded-card border border-line bg-surface px-4 py-3" title={i.pending ? `Source pending: ${i.pending}` : i.asOf ? `Quote from ${fmtQuoteTime(i.asOf)}` : "No quote returned"}>
              <div className="truncate text-[12.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">{i.label}</div>
              {i.value == null ? (
                <div className="text-[15px] font-semibold leading-[34px] text-ink-3">{i.pending ? "source pending" : "no quote"}</div>
              ) : (
                <div className="figure text-[26px] leading-[34px] tabular-nums">{fmtLineValue(i)}</div>
              )}
              <div className={`text-[14px] font-semibold tabular-nums ${changeTone(i.change)}`}>{i.value == null ? "" : fmtLineChange(i) || "no change on file"}</div>
              {/* A market that closed on another day says so (Europe, Japan). */}
              {i.asOf && asOf && i.asOf.slice(0, 10) !== asOf.slice(0, 10) ? <div className="text-[11.5px] text-ink-3">{fmtQuoteTime(i.asOf)}</div> : null}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ── 2-3. One line per feeder page ─────────────────────────────────

function Line({ id, label, line, date, href, hrefLabel, children }: { id: string; label: string; line: string; date: string | null; href: string; hrefLabel: string; children?: React.ReactNode }) {
  const [open, toggle] = usePersistedOpen(`marketbrief.${id}`, false);
  return (
    <div className="border-b border-line-soft px-5 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="w-[120px] shrink-0 text-[13px] font-semibold uppercase tracking-wide text-ink-3">{label}</span>
        <span className="min-w-0 flex-1 text-[17px] font-semibold leading-snug text-ink">{line}</span>
        <span className="text-[13px] text-ink-3">{date ? `newest input ${fmtAsOf(date)}` : "no data yet"}</span>
        <button type="button" onClick={toggle} aria-expanded={open} className="h-7 rounded-control border border-line bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 hover:bg-surface-hover">{open ? "Hide detail" : "Detail"}</button>
      </div>
      {open && (
        <div className="mt-2.5 pl-0 text-[14px] text-ink-2 sm:pl-[136px]">
          {children}
          <Link href={href} className="mt-2 inline-block text-[14px] font-semibold !text-accent underline">{hrefLabel}</Link>
        </div>
      )}
    </div>
  );
}

const levelRows = (levels: BriefLevel[]): LevelRow[] => levels.map((l) => ({ instrument: l.label || undefined, kind: l.kind, value: l.value, note: l.note, who: l.who, date: fmtAsOf(l.date) }));

const STANCE_TAG: Record<string, string> = { Positive: "border-pos/30 bg-pos-soft text-pos", Negative: "border-neg/30 bg-neg-soft text-neg", Neutral: "border-line bg-surface-2 text-ink-2" };

/** One source per row: who, where, their stance as a tag, and the date of the report it comes from. */
function SourceRows({ rows }: { rows: { name: string; firm: string; stance: string | null; date: string | null; text: string }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <tbody>
          {rows.map((d) => (
            <tr key={d.name} className="last:[&>td]:border-b-0">
              <td className="w-[210px] whitespace-nowrap border-b border-line-soft py-2 pr-3 text-[14px] font-semibold text-ink">{d.name}</td>
              <td className="border-b border-line-soft px-3 py-2 text-[13.5px] text-ink-3">{d.firm}</td>
              <td className="w-[230px] border-b border-line-soft px-3 py-2 text-[13.5px]">
                {d.stance ? <span className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px] font-semibold ${STANCE_TAG[d.stance] ?? "border-line bg-surface text-ink-3"}`}>{d.stance}</span> : <span className="text-ink-3">{d.text}</span>}
              </td>
              <td className="w-[90px] whitespace-nowrap border-b border-line-soft py-2 pl-3 text-right text-[13px] text-ink-3">{d.date ? fmtAsOf(d.date) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One group of levels: its name as a small heading, then one level per row. */
function LevelGroup({ name, levels }: { name: string; levels: BriefLevel[] }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline gap-2">
        <span className="text-[15px] font-semibold text-ink">{name}</span>
        <span className="text-[13px] text-ink-3">{levels.length ? `${levels.length} ${levels.length === 1 ? "level" : "levels"}` : "no levels on file"}</span>
      </div>
      {levels.length > 0 && <LevelTable rows={levelRows(levels)} />}
    </div>
  );
}

/** The technicians' own levels: broad market in view, every other instrument one click deeper. */
function Levels({ fundstrat, reports }: { fundstrat: ActiveLevel[]; reports: StrategistReport[] }) {
  const [more, toggleMore] = usePersistedOpen("marketbrief.levels.more", false);
  const view = useMemo(() => splitLevels(collectLevels(fundstrat, reports)), [fundstrat, reports]);
  return (
    <div className="border-b border-line-soft px-5 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <span className="w-[120px] shrink-0 pt-0.5 text-[13px] font-semibold uppercase tracking-wide text-ink-3">Key levels</span>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {view.broad.map((g) => <LevelGroup key={g.group} name={g.group} levels={g.levels} />)}
          {view.otherCount > 0 && (
            <div>
              <button type="button" onClick={toggleMore} aria-expanded={more} className="text-[13.5px] font-semibold text-accent underline">
                {more ? "Hide the other levels" : `Levels for ${view.other.length} other ${view.other.length === 1 ? "instrument" : "instruments"} (QQQ, IWM and the rest)`}
              </button>
              {more && <div className="mt-3 flex flex-col gap-4">{view.other.map((o) => <LevelGroup key={o.instrument} name={o.instrument} levels={o.levels} />)}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── 4. Calendar ───────────────────────────────────────────────────

type CalTab = "earnings" | "macro";
const TAG_KIND = { Held: "blue", Watching: "neutral", Market: "neutral" } as const;

function EarningsTab({ rows, bellwethers }: { rows: BriefEarningsRow[]; bellwethers: MarketBriefData["bellwethers"] | null }) {
  const byDate = useMemo(() => {
    const m = new Map<string, BriefEarningsRow[]>();
    for (const r of rows) m.set(r.date, [...(m.get(r.date) ?? []), r]);
    return [...m.entries()];
  }, [rows]);
  if (!rows.length) return <Empty>No earnings dates on file in the next two weeks{bellwethers && bellwethers.lookedUp > 0 && bellwethers.dated === 0 ? " (the market names returned no dates)" : ""}.</Empty>;
  return (
    <div className="flex flex-col gap-2.5">
      {byDate.map(([date, list]) => (
        <div key={date} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-line-soft pb-2.5 last:border-b-0 last:pb-0">
          <span className="w-[120px] shrink-0 text-[14px] font-semibold text-ink">{fmtDay(date)}</span>
          <div className="flex min-w-0 flex-1 flex-wrap gap-x-4 gap-y-1.5 text-[14.5px]">
            {list.map((r) => (
              <span key={`${r.tag}-${r.ticker}`} className="inline-flex items-baseline gap-1.5" title={r.name ?? r.ticker}>
                <span className={r.tag === "Held" ? "font-bold text-ink" : "font-semibold text-ink"}>{displayTicker(r.ticker)}</span>
                {r.name ? <span className="text-ink-3">{r.name}</span> : null}
                {r.tag !== "Market" ? <Tag kind={TAG_KIND[r.tag]}>{r.tag}</Tag> : null}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function fmtEcon(v: number | null, unit: string): string {
  if (v == null) return "n/a";
  if (unit === "k") return `${v > 0 ? "+" : ""}${v}k`;
  if (unit === "%") return `${v.toFixed(1)}%`;
  return `${v > 0 ? "+" : ""}${v.toFixed(unit.includes("saar") ? 1 : 2)}%`;
}

function MacroTab({ cal }: { cal: NonNullable<MarketBriefData["calendar"]> }) {
  const status = cal.econStatus === "live" ? null : cal.econStatus === "not-configured" ? "The release calendar is not set up on this copy of the site." : "The release calendar could not be read just now.";
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <div>
        <div className="mb-1.5 text-[13px] font-semibold uppercase tracking-wide text-ink-3">Coming up</div>
        {status ? <p className="mb-1.5 text-[13.5px] font-semibold text-neg">{status}</p> : null}
        {cal.econ.length === 0 ? (
          <Empty>No tracked releases in the next two weeks.</Empty>
        ) : (
          <ul className="flex flex-col gap-1 text-[14.5px]">
            {cal.econ.map((e, i) => (
              <li key={`${e.title}-${e.date}-${i}`} className="flex items-baseline gap-3">
                <span className="w-[104px] shrink-0 text-ink-3">{fmtDay(e.date)}</span>
                <span className={e.importance === "high" ? "font-semibold text-ink" : "text-ink-2"}>{e.title}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[13px] text-ink-3">Bank of Canada meeting dates: source pending.</p>
      </div>
      <div>
        <div className="mb-1.5 text-[13px] font-semibold uppercase tracking-wide text-ink-3">Latest readings</div>
        {cal.econRecent.length === 0 ? (
          <Empty>No readings available.</Empty>
        ) : (
          <table className="w-full text-[14.5px]">
            <thead>
              <tr className="text-left text-[12.5px] text-ink-3">
                <th className="pb-1 font-medium">Release</th>
                <th className="pb-1 text-right font-medium">Latest</th>
                <th className="pb-1 text-right font-medium">Before</th>
              </tr>
            </thead>
            <tbody>
              {cal.econRecent.map((r) => (
                <tr key={r.series} className="border-t border-line-soft">
                  <td className="py-1 text-ink">{r.title} <span className="text-[12.5px] text-ink-3">{r.asOf.slice(0, 7)}</span></td>
                  <td className="py-1 text-right font-semibold tabular-nums text-ink">{fmtEcon(r.actual, r.unit)}</td>
                  <td className="py-1 text-right tabular-nums text-ink-3">{fmtEcon(r.prior, r.unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-[13px] text-ink-3">Expected (consensus) figures: source pending.</p>
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────

type FundstratPayload = { view: FundstratView | null; levels: ActiveLevel[] };

export default function MarketBriefRollup() {
  const { uiPrefs, setUiPref } = useStocks();
  const brief = useGet<MarketBriefData>("/api/market-brief", (raw) => (Array.isArray((raw as MarketBriefData)?.line) ? (raw as MarketBriefData) : null));
  const reports = useGet<StrategistReport[]>("/api/strategist-reports", (raw) => (raw as { reports?: StrategistReport[] })?.reports ?? null);
  const fs = useGet<FundstratPayload>("/api/fundstrat-view", (raw) => {
    const r = raw as { result?: FundstratView | null; levels?: ActiveLevel[] };
    return { view: r?.result ?? null, levels: Array.isArray(r?.levels) ? r.levels : [] };
  });
  const overrides = useGet<StanceOverrides>("/api/strategist-stance");
  const hedgeHist = useGet<HedgingHistory>("/api/kv/hedging-history");
  const { facts } = useFacts();
  const tab: CalTab = uiPrefs["marketbrief.calendar.tab"] === "macro" ? "macro" : "earnings";

  const allReports = useMemo(() => reports.data ?? [], [reports.data]);
  const fsLevels = useMemo(() => fs.data?.levels ?? [], [fs.data]);

  const strat = useMemo(() => {
    const view = fs.data?.view;
    const reads: FundstratReads = { newton: view?.newton ? { stance: view.newton.stance, date: view.newton.date } : null, lee: view?.lee ? { stance: view.lee.stance, date: view.lee.date } : null };
    const ov = overrides.data ?? {};
    const rollup = strategistRollup(STRATEGIST_SOURCES, allReports, ov, reads);
    const detail = (group: "strategists" | "technicals") =>
      STRATEGIST_SOURCES.filter((s) => s.group === group).map((s) => {
        const read = latestRead(s, allReports, reads, STRATEGIST_SOURCES);
        const stance = read ? resolveStance(read.stanceText, read.key, ov).stance : null;
        return { name: s.name, firm: s.firm, stance: read ? (stance ?? "Not stated") : null, date: read?.date ?? null, text: read ? "" : s.pending ? `source pending: ${s.pending}` : "no report yet" };
      });
    return { s: rollup.find((r) => r.group === "strategists"), t: rollup.find((r) => r.group === "technicals"), detail };
  }, [allReports, fs.data, overrides.data]);

  const sentiment = useMemo(() => {
    const fg = facts.find((f) => f.id === "fearGreed");
    const v = fg && !fg.missing ? parseFloat(fg.value) : NaN;
    const line = !Number.isFinite(v) ? "no data yet" : v <= SENTIMENT_RULE.fearAtOrBelow ? `Contrarian positive (Fear & Greed ${v.toFixed(0)}: extreme fear)` : v >= SENTIMENT_RULE.greedAtOrAbove ? `Contrarian negative (Fear & Greed ${v.toFixed(0)}: extreme greed)` : `Neutral (Fear & Greed ${v.toFixed(0)})`;
    const rows = ["fearGreed", "aaii", "putCall", "oscillator", "vix"].map((id) => facts.find((f) => f.id === id)).filter((f): f is NonNullable<typeof f> => Boolean(f));
    return { line, date: Number.isFinite(v) ? (fg?.asOf ?? null) : null, rows };
  }, [facts]);

  const hedge = useMemo(() => {
    const snaps = [...(hedgeHist.data?.snapshots ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    const now = snaps[snaps.length - 1];
    if (!now) return { line: "no data yet", date: null as string | null, h: null };
    const h = hedgeHeadline(now, snaps.slice(0, -1));
    const pctText = h.pct == null ? "" : `${h.pct.toFixed(2)}% of exposure`;
    const line = h.pct == null ? "no price on file for the 3-month put" : h.vsAvg === "near" ? `Hedge cost near its 3-month average (${pctText})` : h.vsAvg ? `Hedge cost ${h.vsAvg} vs. its 3-month average (${pctText})` : `Hedge cost ${pctText} (too little history for an average)`;
    return { line, date: now.date, h };
  }, [hedgeHist.data]);

  const cal = brief.data?.calendar ?? null;
  const tabBtn = (id: CalTab, label: string) => (
    <button key={id} type="button" onClick={() => setUiPref("marketbrief.calendar.tab", id)} aria-pressed={tab === id} className={`h-8 rounded-control border px-3 text-[13.5px] font-semibold ${tab === id ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-2 hover:bg-surface-hover"}`}>{label}</button>
  );

  return (
    <Page title="Market Brief" lede="The one-minute read. Open a line for the detail.">
      <MarketLine items={brief.data?.line ?? null} asOf={brief.data?.lineAsOf ?? null} loading={brief.loading} />

      {/* The weekday Morning note (facts with sources; written by the 11:15 UTC job). Moved here from the old Brief page, Dec 2026. */}
      <MorningNotePanel />

      <Card pad={false}>
        <Line id="strategists" label="Strategists" line={strat.s?.line ?? "no data yet"} date={strat.s?.newest ?? null} href="/strategists" hrefLabel="Open Strategists">
          <SourceRows rows={strat.detail("strategists")} />
        </Line>
        <Line id="technicals" label="Technicals" line={strat.t?.line ?? "no data yet"} date={strat.t?.newest ?? null} href="/strategists" hrefLabel="Open Strategists">
          <SourceRows rows={strat.detail("technicals")} />
        </Line>
        <Levels fundstrat={fsLevels} reports={allReports} />
        <Line id="sentiment" label="Sentiment" line={sentiment.line} date={sentiment.date} href="/sentiment" hrefLabel="Open Sentiment">
          <ul className="list-disc pl-5">{sentiment.rows.map((f) => <li key={f.id}><span className="font-semibold text-ink">{f.label}</span>: {f.value}{f.asOf ? ` · ${fmtAsOf(f.asOf)}` : " · no data yet"}</li>)}</ul>
        </Line>
        <Line id="hedging" label="Hedging" line={hedge.line} date={hedge.date} href="/hedging" hrefLabel="Open Hedging">
          {hedge.h ? (
            <ul className="list-disc pl-5">
              <li>{HEADLINE_DEFAULT.months}-month SPY put, 5% out of the money{hedge.h.expiry ? ` (expiry ${hedge.h.expiry})` : ""}: {hedge.h.pct == null ? "no price" : `${hedge.h.pct.toFixed(2)}% of exposure`}</li>
              <li>A week earlier: {hedge.h.weekAgo ? `${hedge.h.weekAgo.pct.toFixed(2)}% (${hedge.h.weekAgo.date})` : "no saved day"}</li>
              <li>A month earlier: {hedge.h.monthAgo ? `${hedge.h.monthAgo.pct.toFixed(2)}% (${hedge.h.monthAgo.date})` : "no saved day"}</li>
              <li>3-month average: {hedge.h.avg3m ? `${hedge.h.avg3m.pct.toFixed(2)}% over ${hedge.h.avg3m.days} saved days` : "fewer than 5 saved days"}</li>
            </ul>
          ) : (
            <p>No saved option prices yet.</p>
          )}
        </Line>
      </Card>

      <Card
        title="Calendar"
        sub={cal ? `next ${cal.windowDays} days · as of ${fmtAsOf(cal.today)}` : brief.loading ? "loading" : "not available"}
        right={<div className="flex gap-2">{tabBtn("earnings", "Earnings")}{tabBtn("macro", "Macro")}</div>}
      >
        {brief.loading ? (
          <Loading what="Loading the calendar" />
        ) : tab === "earnings" ? (
          <EarningsTab rows={brief.data?.earnings ?? []} bellwethers={brief.data?.bellwethers ?? null} />
        ) : cal ? (
          <MacroTab cal={cal} />
        ) : (
          <Empty>The calendar could not be built just now.</Empty>
        )}
        <Explain prefKey="explain.marketbrief.calendar" label="Where the calendar comes from" className="mt-3">
          <p>The same sources as the calendar on the earlier Brief page, read fresh each time this page opens; it does not wait for the written brief.</p>
          <p className="mt-1">Earnings: our holdings (tagged Held), the watchlist and suggested names (tagged Watching), plus a short list of large companies whose results move the market. That list is a starting list for the team to edit. Dates come from the price feed and can move.</p>
          <p className="mt-1">Macro: the U.S. release calendar and latest readings from FRED (the St. Louis Fed), and the Federal Reserve decision days on file, which run to the end of 2026. Bank of Canada dates and the expected (consensus) figures have no source wired yet.</p>
        </Explain>
      </Card>

      <Explain prefKey="explain.marketbrief.rules" label="How each line is written">
        <p>Markets: the latest level and the move since the prior close for each market. The time shown is the newest quote; a market that last traded on another day shows its own time under its figure. The Canada 10-year yield has no daily source on our price feed yet.</p>
        <p className="mt-1">Strategists and Technicals: each source&apos;s latest stance, read from its own wording (or set by hand on the Strategists page). Four or more are counted; three or fewer are named.</p>
        <p className="mt-1">Key levels: support, resistance and targets exactly as the technicians and strategists stated them, each with whose level it is and the date of the note or report. Only the three broad indexes are shown up front; the funds that track them (SPY, QQQ, IWM) and every other instrument are one click deeper. Where a technician gave no level for an index but did for its fund, that fund level is shown up front, marked with the fund (for example IWM for small caps). Fundstrat levels drop off after 28 days.</p>
        <p className="mt-1">Sentiment: a fixed rule on CNN Fear &amp; Greed. At or below {SENTIMENT_RULE.fearAtOrBelow} reads &ldquo;contrarian positive&rdquo;, at or above {SENTIMENT_RULE.greedAtOrAbove} &ldquo;contrarian negative&rdquo;, otherwise neutral. It is a rule, not a view; the team can change it.</p>
        <p className="mt-1">Hedging: the 3-month, 5% out-of-the-money SPY put as % of exposure from the newest saved prices, against its average over the last three months of saved days (&ldquo;low&rdquo; or &ldquo;high&rdquo; = more than 10% away).</p>
        <p className="mt-1">The AI-written brief was retired in December 2026. The daily inputs are on <Link href="/sentiment" className="font-semibold !text-accent underline">Sentiment</Link>; the hedge log and the cash log are on <Link href="/hedging" className="font-semibold !text-accent underline">Hedging</Link>.</p>
      </Explain>
    </Page>
  );
}
