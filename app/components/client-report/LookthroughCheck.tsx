"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Explain } from "@/app/components/Explain";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { displayTicker } from "@/app/lib/ticker";
import { summarizeChecks, LOOKTHROUGH_RULES, type FundCheckRow, type FundFacts } from "@/app/lib/lookthrough-check";

/**
 * Look-through check for the Client Report comparison (Dec 2026).
 *
 * One row per fund the look-through met: how much of it was broken down to
 * securities, how many holdings, from which source and date, and what it was
 * treated as. Every row that can use one has "Paste a link" and "Retry"
 * (before this, only a fund that returned NO holdings got them).
 *
 * The link / retry handlers are the ones the old "couldn't be auto-resolved"
 * panel used: scrape through POST /api/fund-data, then merge that ONE fund
 * into pm:fund-data-cache (PATCH, per-ticker merge), then recompute.
 */

const MS_ID_RE = /^0p[a-z0-9]{8}$/i;

/** Likely Morningstar pages for a ticker; the PM clicks one to fill the box. */
function morningstarSuggestions(symbol: string, name: string): Array<{ label: string; url: string }> {
  const sym = symbol.toLowerCase();
  const isLikelyMutualFund =
    MS_ID_RE.test(symbol) ||
    /\b(FUND|ALLOCATION|LIFESTYLE|TARGET\s+(DATE|RETIREMENT))\b/i.test(name) ||
    /^[A-Z]{2,4}\d{2,5}$/.test(symbol); // FUNDSERV
  if (isLikelyMutualFund) {
    return [
      { label: "Morningstar US fund", url: `https://www.morningstar.com/funds/xnas/${sym}/portfolio` },
      { label: "Morningstar Canadian fund", url: `https://www.morningstar.ca/ca/funds/snapshot/snapshot.aspx?id=${symbol}` },
    ];
  }
  return [
    { label: "Morningstar (NYSE)", url: `https://www.morningstar.com/etfs/arcx/${sym}/portfolio` },
    { label: "Morningstar (NASDAQ)", url: `https://www.morningstar.com/etfs/xnas/${sym}/portfolio` },
  ];
}

const ORIGIN_LABEL: Record<FundFacts["origin"], string> = {
  book: "Our fund data",
  saved: "Saved holdings",
  live: "Fetched just now",
  none: "",
};

function shortDate(iso?: string): string {
  if (!iso) return "no date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "no date";
  return d.toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

function CoveredCell({ r }: { r: FundCheckRow }) {
  if (r.status === "na") return <span className="text-slate-400">n/a</span>;
  const pct = r.coveredPct ?? 0;
  const tone = r.status === "good" ? "text-emerald-700" : r.status === "partial" ? "text-amber-700" : "text-rose-700";
  const bar = r.status === "good" ? "bg-emerald-500" : r.status === "partial" ? "bg-amber-500" : "bg-rose-500";
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="h-1.5 w-14 overflow-hidden rounded bg-slate-100">
        <div className={`h-full ${bar}`} style={{ width: `${Math.max(pct, r.status === "none" ? 100 : 2)}%` }} />
      </div>
      <span className={`w-10 text-right font-semibold tabular-nums ${tone}`}>{pct.toFixed(0)}%</span>
    </div>
  );
}

export function LookthroughCheck({
  facts,
  busy: computing,
  onCachedAndRecompute,
}: {
  facts: FundFacts[];
  busy?: boolean;
  onCachedAndRecompute: () => Promise<void> | void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const summary = useMemo(() => summarizeChecks(facts, today), [facts, today]);
  const direct = summary.rows.filter((r) => r.topWeight > 0);
  const nested = summary.rows.filter((r) => r.topWeight <= 0);
  const [showNested, toggleNested] = usePersistedOpen("clientreport.lookthrough.nested", false);
  const shown = showNested ? [...direct, ...nested] : direct;
  // One row open at a time (a transient accordion, so not persisted).
  const [openSym, setOpenSym] = useState<string | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<Record<string, { ok?: string; err?: string }>>({});

  /** Skip the caches and ask the automatic sources again. */
  const retry = async (symbol: string) => {
    setBusy((b) => ({ ...b, [symbol]: true }));
    setStatus((s) => ({ ...s, [symbol]: {} }));
    try {
      const res = await fetch(`/api/fund-data?ticker=${encodeURIComponent(symbol.replace(/-T$/, ".TO"))}&force=1`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data?.fundData?.topHoldings?.length) {
        setStatus((s) => ({ ...s, [symbol]: { err: data?.error || "Still no holdings from the automatic sources. Paste a link instead." } }));
        return;
      }
      const save = await fetch("/api/kv/fund-data-cache", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: {
            [symbol.toUpperCase()]: {
              topHoldings: data.fundData.topHoldings,
              sectorWeightings: data.fundData.sectorWeightings || [],
              holdingsSource: data.fundData.holdingsSource || "Yahoo Finance",
              lastUpdated: new Date().toISOString(),
            },
          },
        }),
      });
      if (!save.ok) {
        setStatus((s) => ({ ...s, [symbol]: { err: "Found holdings but could not save them." } }));
        return;
      }
      setStatus((s) => ({ ...s, [symbol]: { ok: `Found ${data.fundData.topHoldings.length} holdings. Recomputing…` } }));
      await onCachedAndRecompute();
    } catch (e) {
      setStatus((s) => ({ ...s, [symbol]: { err: e instanceof Error ? e.message : "Request failed" } }));
    } finally {
      setBusy((b) => ({ ...b, [symbol]: false }));
    }
  };

  /** Read the holdings from a pasted page and save them for this fund. */
  const saveLink = async (symbol: string, had: number) => {
    const url = (urls[symbol] || "").trim();
    if (!url) return;
    setBusy((b) => ({ ...b, [symbol]: true }));
    setStatus((s) => ({ ...s, [symbol]: {} }));
    try {
      const scrapeRes = await fetch("/api/fund-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, ticker: symbol }),
      });
      const scrape = await scrapeRes.json();
      if (!scrapeRes.ok) {
        setStatus((s) => ({ ...s, [symbol]: { err: scrape?.error || "Could not read this page." } }));
        return;
      }
      const topHoldings = scrape?.topHoldings;
      if (!topHoldings?.length) {
        setStatus((s) => ({ ...s, [symbol]: { err: "The page was read but no holdings table was found." } }));
        return;
      }
      // Never replace a fuller list with a shorter one without saying so.
      if (had > 0 && topHoldings.length < had) {
        setStatus((s) => ({ ...s, [symbol]: { err: `That page lists ${topHoldings.length} holdings; ${had} are already on file. Nothing was changed.` } }));
        return;
      }
      const save = await fetch("/api/kv/fund-data-cache", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: {
            [symbol.toUpperCase()]: {
              topHoldings,
              sectorWeightings: scrape.sectorWeightings || [],
              holdingsSource: (() => {
                try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "Pasted link"; }
              })(),
              lastUpdated: new Date().toISOString(),
            },
          },
        }),
      });
      if (!save.ok) {
        setStatus((s) => ({ ...s, [symbol]: { err: "Read the page but could not save the holdings." } }));
        return;
      }
      setStatus((s) => ({ ...s, [symbol]: { ok: `Saved ${topHoldings.length} holdings. Recomputing…` } }));
      await onCachedAndRecompute();
    } catch (e) {
      setStatus((s) => ({ ...s, [symbol]: { err: e instanceof Error ? e.message : "Request failed" } }));
    } finally {
      setBusy((b) => ({ ...b, [symbol]: false }));
    }
  };

  const attention = summary.needAttention;

  return (
    <div className={`mt-3 rounded-lg border px-3 py-2.5 ${attention ? "border-amber-200 bg-amber-50/60" : "border-slate-200 bg-slate-50/60"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="text-xs font-semibold text-slate-800">Look-through check</div>
        <div className="text-xs text-slate-600">
          {summary.inFunds > 0 ? (
            <>
              <span className="font-semibold tabular-nums text-slate-800">{summary.inFunds.toFixed(1)}%</span> of the portfolio is in funds:{" "}
              <span className="font-semibold tabular-nums text-emerald-700">{summary.lookedThrough.toFixed(1)}%</span> looked through to stocks,{" "}
              <span className={`font-semibold tabular-nums ${summary.leftAtFundLevel >= 1 ? "text-amber-700" : "text-slate-800"}`}>
                {summary.leftAtFundLevel.toFixed(1)}%
              </span>{" "}
              left at fund level
            </>
          ) : (
            "No equity funds to look through"
          )}
        </div>
      </div>
      {attention > 0 && (
        <div className="mt-1 text-xs font-medium text-amber-800">
          {attention} fund{attention === 1 ? "" : "s"} to check
        </div>
      )}

      <table className="mt-2 w-full table-fixed border-collapse text-xs" data-nosort>
        <colgroup>
          <col />
          <col style={{ width: "9%" }} />
          <col style={{ width: "17%" }} />
          <col style={{ width: "9%" }} />
          <col style={{ width: "21%" }} />
          <col style={{ width: "12%" }} />
        </colgroup>
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            <th className="py-1 pr-2 font-medium">Fund</th>
            <th className="py-1 pr-2 text-right font-medium">Weight</th>
            <th className="py-1 pr-2 text-right font-medium">Looked through</th>
            <th className="py-1 pr-2 text-right font-medium">Holdings</th>
            <th className="py-1 pr-2 font-medium">Source and date</th>
            <th className="py-1 font-medium" />
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => {
            const open = openSym === r.symbol;
            const st = status[r.symbol];
            const isBusy = !!busy[r.symbol] || !!computing;
            const fixable = r.kind === "fund";
            return (
              <FragmentRow key={r.symbol}>
                <tr className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2">
                    <div className="truncate text-slate-800">
                      <span className="font-mono font-bold">{displayTicker(r.symbol)}</span>
                      {r.name && r.name !== r.symbol && <span className="text-slate-500"> · {r.name}</span>}
                    </div>
                    <div className="text-slate-500">
                      {r.treatedAs}
                      {r.topWeight <= 0 && " · held inside another fund"}
                    </div>
                    {r.flags.length > 0 && (
                      <div className={r.status === "none" ? "font-medium text-rose-700" : "font-medium text-amber-800"}>{r.flags.join(" · ")}</div>
                    )}
                  </td>
                  <td className="py-1.5 pr-2 text-right tabular-nums text-slate-700">{r.weight.toFixed(2)}%</td>
                  <td className="py-1.5 pr-2 text-right"><CoveredCell r={r} /></td>
                  <td className="py-1.5 pr-2 text-right tabular-nums text-slate-700">{r.kind === "fund" ? r.holdings || "none" : ""}</td>
                  <td className="py-1.5 pr-2 text-slate-600">
                    {r.kind === "fund" && r.holdings > 0 ? (
                      <>
                        <div className="truncate">{r.source || ORIGIN_LABEL[r.origin] || "Source not recorded"}</div>
                        <div className="text-slate-500">
                          {r.origin === "live" ? "fetched just now" : shortDate(r.asOf)}
                          {r.origin === "book" && " · our fund data"}
                        </div>
                      </>
                    ) : null}
                  </td>
                  <td className="py-1.5 text-right">
                    {fixable && (
                      <button
                        type="button"
                        onClick={() => setOpenSym(open ? null : r.symbol)}
                        aria-expanded={open}
                        className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {open ? "Close" : r.status === "good" && !r.flags.length ? "Change" : "Fix"}
                      </button>
                    )}
                  </td>
                </tr>
                {open && fixable && (
                  <tr className="border-b border-slate-100">
                    <td colSpan={6} className="bg-white px-2.5 py-2">
                      {r.canSaveLink ? (
                        <>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="url"
                              value={urls[r.symbol] || ""}
                              onChange={(e) => setUrls((u) => ({ ...u, [r.symbol]: e.target.value }))}
                              placeholder="Link to a page that lists the fund's holdings"
                              className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-blue-400"
                            />
                            <button
                              type="button"
                              onClick={() => { void saveLink(r.symbol, r.holdings); }}
                              disabled={isBusy || !(urls[r.symbol] || "").trim()}
                              className="whitespace-nowrap rounded bg-blue-600 px-3 py-1 text-xs font-semibold !text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              {busy[r.symbol] ? "Reading…" : "Save and recompute"}
                            </button>
                            <button
                              type="button"
                              onClick={() => { void retry(r.symbol); }}
                              disabled={isBusy}
                              className="whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Retry automatic
                            </button>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                            <span>Click to fill:</span>
                            {morningstarSuggestions(r.symbol, r.name).map((s) => (
                              <button
                                key={s.label}
                                type="button"
                                onClick={() => setUrls((u) => ({ ...u, [r.symbol]: s.url }))}
                                className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 hover:bg-slate-200"
                                title={s.url}
                              >
                                {s.label}
                              </button>
                            ))}
                          </div>
                        </>
                      ) : (
                        <div className="text-xs text-slate-600">
                          We track this fund, so the report uses the holdings on its own page.{" "}
                          <Link href={`/stock/${encodeURIComponent(r.symbol)}`} className="font-medium !text-blue-700 underline">
                            Open {displayTicker(r.symbol)} to change its link or upload a Morningstar report
                          </Link>
                          , then press Analyze again.
                        </div>
                      )}
                      {st?.ok && <div className="mt-1 text-xs text-emerald-700">{st.ok}</div>}
                      {st?.err && <div className="mt-1 text-xs text-rose-600">{st.err}</div>}
                    </td>
                  </tr>
                )}
              </FragmentRow>
            );
          })}
        </tbody>
      </table>

      {nested.length > 0 && (
        <button type="button" onClick={toggleNested} aria-expanded={showNested} className="mt-2 text-xs font-medium text-slate-600 underline underline-offset-2 hover:text-slate-800">
          {showNested ? "Hide" : "Show"} {nested.length} fund{nested.length === 1 ? "" : "s"} held inside other funds
        </button>
      )}

      <Explain prefKey="explain.clientreport.lookthrough" label="How to read this" className="mt-2">
        <p>
          &ldquo;Looked through&rdquo; is the share of a fund that ended at named securities. Most automatic sources list only a fund&apos;s ten largest
          holdings, so the rest stays in the report as the fund itself and is counted in the fund&apos;s own country. Green is {LOOKTHROUGH_RULES.goodPct}% or
          more.
        </p>
        <p className="mt-1">
          A pasted link helps only when its page lists more holdings than are on file; a shorter list is refused. Saved holdings are reused the next time
          this fund appears in a comparison. Nothing here changes the model side of the report.
        </p>
        <p className="mt-1">
          A fund is recognised from its code or its name. If a fund is missing from this list, it was read as a single stock. Bond and alternative funds are
          recognised from their name and are not looked through.
        </p>
      </Explain>
    </div>
  );
}

/** Two table rows per fund need a keyed wrapper that renders no element. */
function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
