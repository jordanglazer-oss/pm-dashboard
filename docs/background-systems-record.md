# Record: what still runs in the background, and what may need to change

**Started:** Nov 26 2026, during the team-led rebuild. Kept up to date as pages are retired.
**Purpose:** a page leaving the sidebar does not mean its machinery stopped. This lists what is still running or stored, so nothing is forgotten and nothing is switched off by accident.

Rule in force: nothing is deleted and no stored data is changed without a yes from Jordan for that item.

---

## 1. Retired from view, still running

| Item | Where it was | Still running / stored | Who still uses it | To decide later |
|---|---|---|---|---|
| **PIM Scoring** (33-point conviction score, setup grade, rating labels) | Scoring page, stock page, Holdings table | Scores stored on every stock; score history; nightly FactSet inputs; growth bands | Review, Pipeline / Conviction, alert digest, change monitor, devil's advocate (context only), Client Report rating labels, Synthesis | Switch off scoring runs? Remove score columns from kept pages? Stored scores stay as an archive either way |
| **Current Brief** (AI-written morning brief) | "Market Brief" in the sidebar until the roll-up replaces it | Generated on demand; morning note cron (weekdays 6:15 am ET) | Stance watch and hedge window (hedging call), hedging refresh, PM Monthly (outlook inputs), cash deployment log | Keep generating, or move the hedging call to its own job and stop the rest |
| **Thesis desk** (pillars, breakers, AI review) | Thesis tab | All theses, archive, reviews | Portfolio audit, holdings watch, devil's advocate, earnings comparison, themes | Which parts roll into Holdings; whether pillars / breakers stay |
| **Journal** | Journal tab | Appended automatically (review commits, acting on a flag) | PM Monthly | Nothing: it becomes the thesis history on Holdings |
| **Themes** | Themes tab | Themes, bellwether alerts, theme reviews | Theme watcher | Keep or retire the theme watcher |
| **Synthesis** (AI base / bull / bear per name) | Synthesis tab | Stored write-ups | Scoring prompt context | Conflicts with "facts, no opinions": retire the runs? |
| **Pipeline / Conviction / Funnel** | Pipeline tab | Reads scores and lists; stores nothing of its own | Nobody else | Roll list logic into Ideas |
| **Market Research** (ranked lists) | Market Research tab | List history, research sources | Ideas, watchlist alerts | Page retires once the signal grid shows targets, ratings, revisions |
| **Risk** | Risk tab | Cached risk analytics | Nobody else | Roll concentration figures into the Snapshot? |
| **Monitors** | Monitors tab | Nothing of its own | Nobody | Retire once Sentiment and Strategists show the same content |

### Sidebar decisions, Dec 2 2026 (Jordan)

Out of the sidebar and the phone menu, still open by address, nothing deleted:

| Page | Address | Decision | Still to do |
|---|---|---|---|
| Thesis desk | `/thesis` | Removed. The same editor is the "Thesis and breakers" tile on each stock's page | None |
| Watchlist (old) | `/watchlist` | Removed. The written plan (why, drop-if, target, date added) is now on the stock page's "Thesis and breakers" tile for a Watchlist name; target buy is also on Ideas | The favour monitor is only on the old page (dropped from view) |
| Market Research (ranked) | `/research` | Removed | None |
| Research sources editor | `/research/sources` | Linked from Ideas | "Which names are on which list" view on Ideas (release list item 7) |
| Monitors | `/monitors` | Removed | None |
| Pipeline, Conviction | `/funnel`, `/conviction` | Removed | None |
| Synthesis | `/synthesis` | Removed from the sidebar. KEEP the background: the stock page's "AI read" tile reads the stored write-up and its Generate link opens this page | None |
| Holdings table (old) | `/holdings-table` | Removed | None |
| Risk | `/risk` | Removed from the sidebar. NOT to be deleted until its figures are audited | Audit the risk figures, then decide keep (as a Snapshot tile) or drop |

**AI Brief (`/brief`): retired from the sidebar Dec 2 2026.** The Morning note moved to Market Brief. Moved the same day: the Daily Input form is on Sentiment; the hedge log and the cash-deployment log are on Hedging. With nobody pressing Generate, `pm:brief` goes stale; its readers (stance watch, hedge window, hedging refresh, PM Monthly outlook) are to be settled with the Watchers.

Kept in the sidebar under "Other": **Themes** (kept for now; to be made more automatic), **Review** (kept; to be refined to the new look and to what matters at the monthly meeting), Positioning, Inbox, Watchers, PIM Scoring.

### Notifications, Dec 2 2026 (Jordan's decisions, check by check)

| Check | Decision |
|---|---|
| Holding moves sharply, not explained by market or sector | Keep. In the app AND emailed |
| Earnings against expectations | Keep. In the app AND emailed |
| Watchlist name at its target buy price | Keep. In the app AND emailed |
| Analyst target cuts | Keep. In the app only |
| Weight drift, concentration | Switched off (no longer raised) |
| Fund manager trailing its category | Keep. In the app only |
| Hedge expiring within 3 weeks; hedging unusually cheap | Keep, rebuilt on the hedge log and saved option prices. In the app only |
| Missing fund report, daily inputs not entered, backup | In the app (live "Housekeeping" rows). A FAILED backup still emails |
| Stance watch (regime label changes) | Switched off |
| Monthly devil's advocate | Keep. Shown on the Review page, not as a notification |
| Theme review, Sunday memo | Keep running quietly, in the app only; judge their value over a month |
| Intraday price alerts, backup alarms | Still emailed, as before |

Still to do: installable phone app with push notifications (after go-live). Thesis housekeeping items (no signed thesis, stale thesis, pillar on watch or broken, breaker tripped): switched OFF Dec 2 2026. "Hedging unusually cheap" is judged against VIX3M's full history (about 16 years), never against our own few months of saved option prices.

## 2. Running with no page of their own

| Item | What it does | Status |
|---|---|---|
| Watchers (holdings watch, stance watch, portfolio audit, manager evaluator, devil's advocate, Sunday memo, watchlist alerts) | Monitor and raise flags | Running. Results on the Watchers page ("Other") |
| **Emails** | Notifications | **Paused since Nov 26**, except intraday price alerts, backup alarms and requests you send by button |
| Nightly backup, daily performance update, fund NAV log, weekly health check | Housekeeping | Running. Health check email is paused; the report is still stored |
| Regime engine | One market regime label | Running. Feeds the stance watch and the chip in the top bar |
| Email intake (reports, SIA files, FactSet alerts, strategist notes) | Files what is forwarded | Running. Address changed to `www.dfwdashboard.app` on Nov 26 |

## 3. Boosted.ai: removed on 2026-11-29 (subscription cancelled)

The dashboard no longer reads, shows, requests or files anything from Boosted.ai.

| Where | What changed |
|---|---|
| **Inbox page** | Rating and consensus columns, the "missing" count, the CSV and screenshot upload boxes and the subject-guide row are gone |
| **Email intake** | A Boosted email is logged as "Boosted.ai is no longer used; this email was not filed". Nothing is read or written |
| **"Request export" and watchlist export** | Removed |
| **Setup grade** (0 to 10) | Now SIA + MarketEdge (out of 4), plus charting once scored (out of 7). Same 0 to 10 scale and grade bands. Grades moved for names that had a Boosted read |
| **Stock page, change monitor, Conviction, Synthesis** | No longer show or read the Boosted rating |
| **Stored on each stock** | `boostedAi`, consensus, last-read dates and the `aiRating` score are KEPT as an archive, unread |
| **Cache** `pm:boosted-ai-scrape-cache` | No longer read or written. Safe to drop |

Still naming Boosted, on purpose: the scoring prompt's list of computed categories (changing it would flag every stored score as scored under an old rubric) and the Synthesis prompt's rule 8. Both are harmless; cleaning them is a separate decision.

A Canadian stock that MarketEdge does not cover now has one feed (SIA), so it shows no setup grade until charting is scored.

## 4. Things that may need to change

| Item | Why | Status |
|---|---|---|
| Recorded performance before Nov 24 2026 | Fund returns ignored distributions (Balanced understated about 0.3 to 0.7 pts since April, Growth 0.2 to 0.3) | Not corrected. Needs sign-off |
| Core series vs SIA log | Core reads about 1 pt below the recorded Core series, Apr 13 to Nov 20 | Open, not investigated |
| SIA cost basis vs SIA's own figure | Alphabet: dashboard +106% (Balanced, average cost C$188.44) vs SIA +114% | Open. Need SIA's own average cost and price for the position |
| Fund holdings as-of date | Only our fetch date is stored, not the fund company's as-of date (June 30) | Source pending |
| Put/call ratio | CBOE file is blocked; typed in by hand | Source pending |
| Option prices | Market Data. 15-minute delay starts when the trial becomes paid | Retest after the trial |
| Links in emails | Still point to the old address (it redirects, so they work) | Low priority |
| Market Data credits | About 30 per Hedging refresh of 10,000 a day; 100 a day on the free plan | Watch if the plan changes |
| Email "report request" for new watchlist names | Not sent while emails are paused, and not sent later for those names | Accepted |
| Strategist stance (Positive / Neutral / Negative) | Read from the report by the summary step, with a manual override | Team to review a few for accuracy |
| Signal grid thresholds and metric lists | Placeholders in one settings file | Team to confirm |
