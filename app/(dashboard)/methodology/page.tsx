"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { GrowthBandsTable } from "@/app/components/GrowthBandsTable";
import { PageHeading } from "@/app/components/PageHeading";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { SIGNAL_CONFIG as C } from "@/app/lib/signal-config";

/**
 * /methodology — how each number on the site is worked out and where it comes
 * from, in plain language (rewritten Dec 2 2026 for the team rebuild: facts and
 * signals first, no aggregate score up front). The signal thresholds are READ
 * from signal-config.ts, so this page cannot drift from the grid. The factor
 * screen and the Brief's cash-deployment call were removed from the page (the
 * first no longer exists, the second is no longer generated on a schedule).
 * Scoring still runs in the background and keeps its section, closed by default.
 * Read-only: one live table (the calibrated growth bands).
 */

function Sect({ n, title, children }: { n?: string; title: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <div className="panel-h">
        {n && <span className="font-mono text-[11px] text-ink-3">{n.padStart(2, "0")}</span>}
        <span className="t">{title}</span>
      </div>
      <div className="flex max-w-[86ch] flex-col gap-2 px-3.5 py-3 text-[13px] leading-[1.55] text-ink-2 [&_b]:font-medium [&_b]:text-ink [&_a]:text-accent [&_a:hover]:underline">
        {children}
      </div>
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | React.ReactNode)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-[12px] uppercase tracking-wide text-ink-3">{head.map((h) => <th key={h} className="py-1 pr-4 font-semibold">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line-soft align-top">{r.map((c, j) => <td key={j} className={`py-1 pr-4 ${j === 0 ? "text-ink" : ""}`}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const unit = (u: string) => (u === "%" ? "%" : u === "x" ? "x" : "");
const metricRule = (m: (typeof C.fundamentals.metrics)[number]) =>
  m.band
    ? [`${C.neutralBandPct}% or more below`, `${C.neutralBandPct}% or more above`]
    : m.better === "higher"
      ? [`${m.positive}${unit(m.unit)} or more`, `${m.negative}${unit(m.unit)} or less`]
      : [`${m.positive}${unit(m.unit)} or less`, `${m.negative}${unit(m.unit)} or more`];

export default function MethodologyPage() {
  const [scoringOpen, toggleScoring] = usePersistedOpen("methodology.scoring", false);
  // A link straight to the growth section (from a stock page) opens Scoring.
  const [fromHash, setFromHash] = useState(false);
  useEffect(() => { if (window.location.hash === "#growth-score") void Promise.resolve().then(() => setFromHash(true)); }, []);
  const showScoring = scoringOpen || fromHash;
  const f = C.fundamentals, t = C.technicals;

  return (
    <main className="text-ink">
      <PageHeading lede="How each number on the site is worked out, and where it comes from." />
      <div className="flex flex-col gap-3.5">

        <Sect title="In short">
          <p>
            The site shows <b>facts and signals</b>, not a single score. Each stock gets four separate reads
            (Fundamentals, Analysts, Technicals, Relative strength), each Positive, Neutral, Negative or No data,
            and a count of how many are positive. They are never added into one number. Where a source is not
            available the site says <b>source pending</b>; nothing is filled in.
          </p>
        </Sect>

        <Sect n="1" title="Signals: the four reads on Holdings, Ideas and each stock page">
          <p className="text-warn">The thresholds below are starting values. The team has not confirmed them yet.</p>
          <p>
            Each read is made of several checks. A check is positive, neutral or negative on its own. The read is
            <b> Positive</b> when positives outnumber negatives by {f.netForPositive} or more, <b>Negative</b> when
            negatives lead by {Math.abs(f.netForNegative)} or more, otherwise <b>Neutral</b>. With too few checks
            that have data it reads <b>No data</b> (Fundamentals needs {f.minMetrics}, Analysts {C.analysts.minChecks},
            Technicals {t.minChecks}). Funds and ETFs are not read.
          </p>
          <p><b>Fundamentals</b> (FactSet, pulled once a day). Click the cell to see its two parts, Valuation and Quality &amp; Growth.</p>
          <Table
            head={["Check", "Positive when", "Negative when"]}
            rows={f.metrics.map((m) => [m.label, ...metricRule(m)])}
          />
          <p>
            &ldquo;The market&rdquo; is the median P/E of the TSX 60 for a Canadian listing and of the S&amp;P 500
            otherwise. The sector median pools both indexes. Banks and insurers get no debt-based checks.
          </p>
          <p><b>Analysts</b></p>
          <Table
            head={["Check", "Positive when", "Negative when"]}
            rows={[
              ["Street average target vs price", `${C.upside.positiveAbovePct}% or more above the price`, "below the price"],
              ["Estimate revisions, last 30 days (ups minus downs, as a share of the analysts)", `${C.analyst.positiveAboveShare * 100}% or more net up`, `${Math.abs(C.analyst.negativeBelowShare) * 100}% or more net down`],
              ["RBC rating (report on file)", "Outperform", "Underperform"],
              ["J.P. Morgan rating (report on file)", "Outperform", "Underperform"],
            ]}
          />
          <p>Revisions need at least {C.analyst.minAnalysts} analysts. The average analyst rating is <b>source pending</b>: FactSet does not provide it on our account.</p>
          <p><b>Technicals</b> (Yahoo price history, plus the MarketEdge upload)</p>
          <Table
            head={["Check", "Positive when", "Negative when"]}
            rows={[
              ["Distance below the 52-week high", `within ${t.high52.positiveWithinPct}%`, `more than ${t.high52.negativeBeyondPct}% below`],
              ["Price vs its 50-day average", "at or above it", "below it"],
              ["Price vs its 200-day average", "at or above it", "below it"],
              ["RSI (14-day)", `50 to just under ${t.rsi.overbought}`, `${t.rsi.overbought} or above (overbought), or ${t.rsi.oversold} or below (oversold)`],
              ["MarketEdge opinion", `"${t.marketEdge.positive}"`, `"${t.marketEdge.negative}"`],
              ["Relative strength: SIA SMAX (0 to 10)", `${C.relStrength.positiveAtOrAbove} or above`, `${C.relStrength.negativeAtOrBelow} or below`],
            ]}
          />
          <p>
            <b>Relative strength</b> (SIA upload) is one of the checks above, not a column of its own. A name with an SIA
            reading but too few price checks on file is read on the SIA reading alone, and says so.
          </p>
          <p>
            <b>Freshness.</b> Every check shows its source and date. An input more than {C.staleAfterDays} days old is
            greyed with its date and still counts. The exact figures behind any read are one click away in the cell.
          </p>
        </Sect>

        <Sect n="2" title="Valuation against a stock's own 5-year history">
          <p>
            Three multiples are compared with the <b>median</b> of the stock&rsquo;s own last five years, month by month
            (the average is shown beside it). With fewer than {C.history.minMonths} usable months the comparison is still shown, marked &quot;short history&quot;; under {C.history.shortMinMonths} there is none. Within {C.neutralBandPct}%
            either side of the median reads neutral.
          </p>
          <Table
            head={["Multiple", "How it is worked out"]}
            rows={[
              ["Trailing P/E", "Month-end price ÷ diluted earnings per share over the last four quarters."],
              ["EV/EBITDA", "(Price × diluted shares + debt − cash and short-term investments) ÷ (operating income + depreciation and amortization, last four quarters). Leases are not counted as debt."],
              ["Price to free cash flow", "Price × diluted shares ÷ (operating cash flow − capital spending, last four quarters)."],
              ["Forward P/E", <span key="f" className="text-warn">Source pending. It needs what analysts were estimating in each past month, which FactSet does not allow on our account.</span>],
            ]}
          />
          <p>
            The history is built by the dashboard from <b>SEC filings</b> and month-end prices, because FactSet does
            not allow dated requests on our account. A month uses only figures already filed by that month-end.
            &ldquo;Today&rdquo; for trailing P/E is FactSet&rsquo;s figure, which counts results from the day they are
            announced; the other two wait for the quarterly filing and name the quarter they rest on.
          </p>
          <p>
            <b>Covered:</b> companies that file quarterly in the United States (US companies, and Canadian ones such as
            Shopify, Celestica, CP and Enbridge). <b>Not covered:</b> companies that file once a year in the US or only
            in Canada, including the Canadian banks. Those read source pending.
          </p>
          <p>
            Checked against the FactSet terminal on Dec 2 2026: Apple 39.0 vs 38.99, CP 31.7 vs 31.60.{" "}
            <Link href="/methodology/valuation-history">Open the valuation history check</Link> to see any stock month by
            month, with each figure linked to its filing.
          </p>
        </Sect>

        <Sect n="3" title="Performance figures">
          <Table
            head={["Figure", "What it is", "Exact or estimate"]}
            rows={[
              ["Model and sleeve returns", "Each model's holdings valued every weekday at the close: units × price, in Canadian dollars. Recorded once and not recomputed.", "Recorded"],
              ["Index returns", "Index closes; the C$ versions use that day's USD/CAD.", "Recorded"],
              ["Mutual fund returns", "Use the fund's price history with distributions reinvested. Before Nov 24 2026 distributions were not counted, which understated Balanced by roughly 0.3 to 0.7 points and Growth by 0.2 to 0.3 since April 2026. That history has not been corrected.", "Recorded, with the stated gap"],
              ["Since added / Our return", "From the SIA transaction log: the security's move since our first purchase, and the latest price against our average cost. Stocks and ETFs are price only; mutual funds include distributions.", "Exact where the log has the purchase"],
              ["Contribution by holding", "Each holding's weight × its daily return, linked so the holdings add up to the book.", "Estimate"],
              ["Market / currency / selection split", "Market = the book's sensitivity × a blend of the S&P 500 and TSX. Currency = the unhedged US-dollar share × the USD/CAD move. Selection = what is left.", "Estimate; only the total is exact"],
              ["Realized gains in the trade log", "Sale price against average cost, in model-account dollars. Dividends not counted.", "Exact where the log has the cost"],
            ]}
          />
        </Sect>

        <Sect n="4" title="Notifications: what raises an item, and what sends an email">
          <Table
            head={["What happened", "Shown in Notifications", "Emailed"]}
            rows={[
              ["A holding makes a large move the market and its sector do not explain", "Yes", "Yes"],
              ["A holding's results against what was expected", "Yes", "Yes"],
              ["A watchlist name reaches its target buy price", "Yes", "Yes"],
              ["Analysts cut targets or drop coverage on a holding", "Yes", "No"],
              ["Monthly review of the outside fund managers", "Yes", "No"],
              ["A hedge is close to expiry, or hedging is unusually cheap", "Yes", "No"],
              ["Theme reviews and the Sunday memo", "Yes", "No"],
              ["Weight drift, concentration, market stance", "No", "No"],
            ]}
          />
          <p>
            Also still emailed: intraday price alerts, the backup alarms and the weekly health check. A holding&rsquo;s
            move is first compared with the market and its sector by plain arithmetic; only an unexplained move goes
            further. &ldquo;Hedging is unusually cheap&rdquo; is judged against more than ten years of volatility
            history, never against our own few months of saved option prices.
          </p>
        </Sect>

        <Sect n="5" title="Where AI is used, and where it is not">
          <Table
            head={["Used for", "Limits"]}
            rows={[
              ["Reading strategist, technical, currency and Morningstar fund reports into a summary", "States the author's own view only; \"not stated\" when the report does not give one."],
              ["The Morning note on Market Brief", "Prices and earnings dates come from data, not the model. A news item without a source link is dropped."],
              ["Looking into a holding's unexplained move, and comparing results with expectations", "Each finding is fact-checked against what is on file before it is raised."],
              ["The monthly case against each holding (Review)", "Argued only from what is on file. An opinion to weigh, not a decision."],
              ["Drafting \"why we own it\"", "Only from facts on file; stays a draft until a person approves it."],
              ["The write-up behind a score", "See Scoring below."],
            ]}
          />
          <p>
            <b>Not AI:</b> the signals, the valuation history, every performance figure, the hedge checks and the
            analyst-trend checks are plain arithmetic on data. AI never trades, never changes a weight or a model, and
            never changes a score on its own. Its monthly spend has a hard stop.
          </p>
        </Sect>

        <Sect n="6" title="Data sources and how often each refreshes">
          <Table
            head={["Source", "Used for", "Refreshes"]}
            rows={[
              ["FactSet", "Fundamentals, estimates, street targets, sector, index medians", "Once a day, on the first visit; estimates nightly"],
              ["SEC filings", "The 5-year valuation history; insider buying and selling (US filers)", "Weekly; insider activity daily"],
              ["Yahoo Finance", "Prices, price history, technical readings, earnings dates, index levels", "Live prices each minute in market hours; earnings dates once a day"],
              ["SIA Charts", "Relative strength (SMAX); the transaction log behind since-purchase returns and the trade log", "When the files are emailed or dropped in the Inbox"],
              ["MarketEdge", "The opinion inside Technicals", "When the file is emailed or dropped"],
              ["RBC, J.P. Morgan and Morningstar reports", "Ratings, targets and fund data", "When a report is emailed or dropped"],
              ["Strategist and technical reports, Fundstrat daily notes", "Strategists, key levels, currency outlook", "When emailed or dropped; kept 90 days (daily notes one year)"],
              ["Market Data", "SPY option prices for Hedging", "On refresh; about 15 minutes delayed"],
              ["Fund price feed (The Globe and Mail)", "Mutual fund prices and distributions. An unofficial feed; the dashboard keeps its own daily copy.", "Every weekday"],
              ["Typed in by the team", "Market breadth, the S&P oscillator and put/call (Daily Input on Sentiment); target buy prices; theses; manager screens", "When saved"],
            ]}
          />
        </Sect>

        <Sect title="Check a figure against its source">
          <ul className="ml-4 list-disc">
            <li><Link href="/methodology/valuation-history">Valuation history check</Link>: any stock&rsquo;s 5-year trailing P/E, EV/EBITDA and price to free cash flow, month by month, each reported figure linked to its SEC filing.</li>
            <li><Link href="/methodology/growth-data">Growth score data</Link>: the FactSet inputs and arithmetic behind every growth score.</li>
            <li>On Holdings, Ideas or a stock page, click any signal cell: every check shows its figure, source and date.</li>
          </ul>
        </Sect>

        <Sect title="Data integrity">
          <p>
            Everything the team enters or decides is saved so that one save cannot overwrite another field, and the
            histories (scores, snapshots, breadth, fund prices, trade and decision logs) only ever add entries. The
            whole database is backed up every night to separate storage and kept for <b>30 days</b>; a failed or late
            backup sends an alarm email. Figures that can be rebuilt from their source (the daily FactSet pull, the
            valuation history) are caches: losing one costs a rebuild, never data.
          </p>
        </Sect>

        <section id="growth-score" className="scroll-mt-4">
          <section className="panel">
            <button type="button" onClick={() => { setFromHash(false); toggleScoring(); }} aria-expanded={showScoring} className="panel-h w-full text-left">
              <span className="t">Scoring (still runs in the background)</span>
              <span className="ml-auto text-[12.5px] text-ink-3">{showScoring ? "Hide" : "Show"}</span>
            </button>
            {showScoring && (
              <div className="flex max-w-[86ch] flex-col gap-2 px-3.5 py-3 text-[13px] leading-[1.55] text-ink-2 [&_b]:font-medium [&_b]:text-ink [&_a]:text-accent [&_a:hover]:underline">
                <p>
                  The 33-point conviction score is no longer shown up front, but it is still kept: it sits in the
                  Scoring tile on each stock page and is re-run with the Rescore button. It is built from five groups:
                  long-term franchise, research (analyst consensus and list mentions), fundamentals (forward growth,
                  returns and margins, relative and historical valuation, leverage, cash-flow quality),
                  company-specific factors and management. FactSet is the primary source. Technicals are kept out of
                  that number and form a separate 0 to 10 setup grade from SIA relative strength, MarketEdge and the
                  chart read. Every rescore is added to a score history that is never rewritten.
                </p>
                <p>
                  <b>Thesis and breakers.</b> A holding&rsquo;s thesis is written on its stock page as pillars, each
                  marked intact, watch or broken by the manager. Only two kinds of condition can trip: a reported
                  figure crossing a line the manager set, and a custom breaker. Short-term readings (relative
                  strength, technicals, revisions) are shown as context and never count as a trip.
                </p>
                <p>
                  <b>Decision journal.</b> Logged decisions are measured one and three months later against the
                  stock&rsquo;s sector. Only completed windows count toward a hit rate. It is a section of Performance.
                </p>
                <p><b>How the growth score is calculated</b></p>
          <p>
            Growth is the one fundamental category the app <b>computes</b> rather than asks the AI to judge. Four
            numbers are pulled from FactSet for the company: <b>forward sales growth</b> and <b>forward earnings
            growth</b> (what analysts expect over the next twelve months against the last twelve), the
            analysts&rsquo; <b>three-to-five-year growth estimate</b>, and <b>delivered growth</b> over the last three
            years. Each is ranked against the company&rsquo;s own kind of business &mdash; a bank against banks, a
            semiconductor maker against semiconductor makers &mdash; using the S&amp;P 500 and TSX 60 as the peer pool.
                </p>
                <p>
            The four rankings are blended (30% forward sales, 30% forward earnings, 20% long-term estimate, 20%
            delivered). A blend in the bottom fifth of the group scores 0, below the middle scores 1, and above
            the middle scores 2. The top mark of 3 is deliberately hard to get: the blend must be in the top 15%
            of the group, <b>no single measure may be below the group&rsquo;s middle</b>, and forward growth must be at
            least 5% in absolute terms &mdash; being the fastest grower in a no-growth industry is not an outstanding
            growth story. Shrinking sales score 0 outright.
                </p>
                <p>
            Then one automatic adjustment: if analysts have raised next year&rsquo;s earnings estimate by more than 3%
            in three months the score moves up one; if they have cut it by more than 3% it moves down one. An upward revision can only produce the top mark of 3 when the growth is broad-based (no measure below the group&rsquo;s middle) and clears the 5% floor. Finally
            the AI may move the result by <b>at most one point</b>, and only for a stated reason from a short list:
            growth flattered by a one-off, peak-cycle earnings, growth bought through acquisition, or a disclosed
            event analysts have not yet absorbed. Anything further is rejected by the app.
                </p>
                <p>
            Where a measure does not mean anything for a business it is left out and the others carry more weight
            &mdash; revenue for a bank (book value growth is used for delivered growth instead), accounting earnings
            for a real-estate trust. With fewer than two usable measures no score is given: growth is marked as a
            data gap and left out of the total rather than guessed. One limit to keep in mind: the peer pool is
            large companies, so a smaller holding is being ranked against large-cap peers.
                </p>
                <p className="text-ink-3">
            Where you see it: open the Growth row on any stock page and choose &ldquo;Show the math&rdquo; &mdash; every
            figure, ranking, test and adjustment behind that company&rsquo;s score is listed, enough to redo it by hand.
            Each rescore also saves that working with the score history.
                </p>
                <GrowthBandsTable />
              </div>
            )}
          </section>
        </section>
      </div>
    </main>
  );
}
