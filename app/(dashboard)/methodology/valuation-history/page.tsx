"use client";

/**
 * /methodology/valuation-history — check one name's 5-year valuation history.
 *
 * The history is computed by the dashboard from SEC filings and month-end
 * prices (FactSet does not allow dated requests on our account). This page
 * shows the whole working for one ticker: each month's price and multiples,
 * and for each quarter used the reported figures with a link to the filing
 * every one came from. READ-ONLY: /api/valuation-history/detail stores nothing.
 */

import React, { useEffect, useState } from "react";
import { Explain } from "@/app/components/Explain";
import { displayTicker } from "@/app/lib/ticker";
import { SIGNAL_CONFIG } from "@/app/lib/signal-config";

type Part = { label: string; tag: string; value: number; start?: string; end: string; form: string; filed: string; url: string | null };
type Ttm = { value: number; availableAt: string; parts: Part[] } | null;
type Quarter = {
  end: string; availableAt: string; eps: Ttm; shares: { value: number; basis: string; part?: Part } | null;
  operatingIncome: Ttm; da: Ttm; ebitda: number | null; ocf: Ttm; capex: Ttm; fcf: number | null; debt: Ttm; cash: Ttm;
};
type Month = { month: string; price: number; quarterEnd: string | null; marketCap: number | null; trailingPe: number | null; evEbitda: number | null; pFcf: number | null };
type Stat = { median: number; average: number; months: number; dropped: number; first: string; last: string; high?: number; short?: true };
type Read = { stat?: Stat; pending?: string; current?: number };
type Resp = {
  ticker: string; covered?: boolean; reason?: string; error?: string; secTicker?: string; company?: string; crossListed?: boolean; currency?: "USD" | "CAD"; financial?: boolean; filingsPage?: string;
  reads?: Record<string, Read>; months?: Month[]; quarters?: Quarter[]; splits?: { date: string; ratio: number }[]; notes?: string[];
};

const x = (v: number | null | undefined, d = 1) => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(d)}x` : "—");
const money = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${(v / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—");
const METRICS: { key: string; label: string }[] = [{ key: "trailingPe", label: "Trailing P/E" }, { key: "evEbitda", label: "EV/EBITDA" }, { key: "pFcf", label: "Price to free cash flow" }, { key: "forwardPe", label: "Forward P/E" }];

function Parts({ title, t, perShare }: { title: string; t: Ttm; perShare?: boolean }) {
  if (!t) return <li><span className="text-ink">{title}:</span> <span className="text-warn">not in the filings</span></li>;
  const f = (v: number) => (perShare ? v.toFixed(2) : money(v));
  return (
    <li>
      <span className="text-ink">{title}:</span> <b className="font-medium tabular-nums text-ink">{f(t.value)}</b>
      {t.parts.length > 0 && (
        <ul className="ml-4 text-[12px] text-ink-3">
          {t.parts.map((p, i) => (
            <li key={i} className="tabular-nums">
              {p.label}: {f(p.value)} · {p.start ? `${p.start} to ` : ""}{p.end} · {p.url ? <a href={p.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">{p.form} filed {p.filed}</a> : `${p.form} filed ${p.filed}`} · <span className="font-mono text-[11px]">{p.tag}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export default function ValuationHistoryPage() {
  const [input, setInput] = useState("");
  const [ticker, setTicker] = useState("");
  const [data, setData] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string | null>(null); // row selection, deliberately transient

  const [list, setList] = useState<{ ticker: string; name: string | null; months: number }[]>([]);
  useEffect(() => { fetch("/api/valuation-history/list").then((r) => r.json()).then((d) => setList(Array.isArray(d?.stocks) ? d.stocks : [])).catch(() => undefined); }, []);
  const at = list.findIndex((x) => x.ticker.toUpperCase() === ticker.toUpperCase());
  const step = (by: number) => { if (list.length) load(list[(Math.max(at, 0) + by + list.length) % list.length].ticker); };
  const load = (t: string) => {
    if (!t) return;
    setInput(t);
    window.history.replaceState(null, "", `?ticker=${encodeURIComponent(t)}`);
    setTicker(t); setLoading(true); setData(null); setPicked(null);
    fetch(`/api/valuation-history/detail?ticker=${encodeURIComponent(t)}`).then((r) => r.json()).then(setData).catch(() => setData({ ticker: t, error: "could not load" })).finally(() => setLoading(false));
  };
  // A ticker in the address (?ticker=AAPL) is loaded once the page is up.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("ticker")?.toUpperCase();
    if (t) void Promise.resolve().then(() => { setInput(t); load(t); });
  }, []);

  const q = data?.quarters?.find((k) => k.end === picked) ?? null;
  const months = [...(data?.months ?? [])].reverse();

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div>
        <h1 className="text-[20px] font-semibold text-ink">Valuation history check</h1>
        <p className="text-[13px] text-ink-2">Computed from SEC filings and month-end prices. <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] uppercase tracking-wide">estimate</span></p>
      </div>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); load(input.trim().toUpperCase()); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ticker, e.g. AAPL" className="w-48 rounded border border-line bg-surface px-2 py-1.5 text-[14px]" />
        <button type="submit" className="rounded bg-accent px-3 py-1.5 text-[13px] font-medium !text-white">Show working</button>
        {list.length > 0 && (
          <>
            <select value={at >= 0 ? list[at].ticker : ""} onChange={(e) => e.target.value && load(e.target.value)} className="rounded border border-line bg-surface px-2 py-1.5 text-[13px] text-ink" aria-label="Pick a stock">
              <option value="">Pick a stock ({list.length})</option>
              {list.map((x) => <option key={x.ticker} value={x.ticker}>{displayTicker(x.ticker)}{x.name ? ` · ${x.name}` : ""}{x.months ? "" : " · under 24 months"}</option>)}
            </select>
            <button type="button" onClick={() => step(-1)} className="rounded border border-line px-2.5 py-1.5 text-[13px] text-ink" aria-label="Previous stock">Previous</button>
            <button type="button" onClick={() => step(1)} className="rounded border border-line px-2.5 py-1.5 text-[13px] text-ink" aria-label="Next stock">Next</button>
          </>
        )}
        {data?.covered && <a href={`/api/valuation-history/detail?ticker=${encodeURIComponent(ticker)}&format=csv`} className="rounded border border-line px-3 py-1.5 text-[13px] text-ink">Download CSV</a>}
        {data?.filingsPage && <a href={data.filingsPage} target="_blank" rel="noreferrer" className="text-[13px] text-accent hover:underline">All filings on sec.gov</a>}
      </form>

      {loading && <p className="text-[13px] text-ink-3">Reading the filings…</p>}
      {data?.error && <p className="text-[13px] text-warn">Could not load: {data.error}</p>}
      {data && data.covered === false && <p className="text-[13px] text-warn">{displayTicker(data.ticker)}: source pending. {data.reason}.</p>}

      {data?.covered && (
        <>
          <p className="text-[13px] text-ink-2">
            <b className="font-medium text-ink">{data.company}</b> · {data.currency === "CAD" ? `priced on the Toronto listing ${data.secTicker} in Canadian dollars, the currency it reports in` : `priced on the US listing ${data.secTicker} in US dollars`}
            {data.crossListed && data.currency !== "CAD" ? " (the Canadian listing gives the same multiples; price and reported figures are both in US dollars here)" : ""}
            {data.splits?.length ? ` · splits applied: ${data.splits.map((s) => `${s.ratio}-for-1 on ${s.date}`).join(", ")}` : ""}
          </p>
          {(data.notes ?? []).map((n, i) => <p key={i} className="text-[13px] text-warn">{n}</p>)}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {METRICS.map((m) => {
              const r = data.reads?.[m.key];
              // Today's figure as worked out, even when it is outside the range that is counted (a loss, or a multiple above the limit).
              const raw = (data.months?.[data.months.length - 1] as Record<string, unknown> | undefined)?.[m.key];
              const lim = (SIGNAL_CONFIG.history.limits as Record<string, { above: number; below: number }>)[m.key];
              const out = typeof raw === "number" && Number.isFinite(raw) && lim ? (raw <= lim.above ? "a loss or zero: not counted" : null) : null;
              return (
                <div key={m.key} className="rounded border border-line bg-surface p-3">
                  <div className="text-[11px] uppercase tracking-wide text-ink-3">{m.label}</div>
                  {r?.stat ? (
                    <>
                      <div className="text-[18px] font-semibold tabular-nums text-ink">{r.current != null ? x(r.current) : typeof raw === "number" ? x(raw) : "—"} <span className="text-[12px] font-normal text-ink-3">today</span></div>
                      {r.current == null && <div className="text-[12px] text-warn">{out ?? "no figure today: a reported number is missing"}</div>}
                      <div className="text-[12px] tabular-nums text-ink-2">5-year median {x(r.stat.median)} · average {x(r.stat.average)}</div>
                      <div className={`text-[12px] ${r.stat.dropped > r.stat.months / 2 ? "text-warn" : "text-ink-3"}`}>{r.stat.months} months{r.stat.short ? ", short history" : ""}{r.stat.dropped ? `, ${r.stat.dropped} left out` : ""}{r.stat.dropped > r.stat.months / 2 ? ": losses and missing figures are not counted" : ""}</div>
                      {r.stat.high ? <div className="text-[12px] text-ink-3">{r.stat.high} very high months count in the median, not the average</div> : null}
                    </>
                  ) : <div className="text-[12px] text-warn">{r?.pending ?? "source pending"}</div>}
                </div>
              );
            })}
          </div>

          <Explain prefKey="explain.methodology.valuationHistory" label="How each figure is calculated">
            <ul className="ml-4 list-disc text-[13px] text-ink-2">
              <li>Trailing P/E = month-end price ÷ diluted earnings per share over the last four quarters.</li>
              <li>EV/EBITDA = (price × diluted shares + debt − cash and short-term investments) ÷ (operating income + depreciation and amortization, last four quarters). Leases are not counted as debt.</li>
              <li>Price to free cash flow = price × diluted shares ÷ (operating cash flow − capital spending, last four quarters).</li>
              <li>Last four quarters = last full year + this year to date − the same period a year earlier. Each part is a figure printed in a 10-K or 10-Q.</li>
              <li>A month uses only figures already filed by that month-end. Per-share figures are restated for later stock splits.</li>
              <li>A month with a loss, or with a figure missing, is left out. Nothing is filled in.</li>
              <li>The median counts every month with a real multiple, however high. The average leaves out very high months (P/E 150x, EV/EBITDA 100x, price to free cash flow 200x or more), which would distort it.</li>
              <li>Today&apos;s multiple here uses reported (GAAP) figures, so it can differ from FactSet&apos;s figure shown elsewhere on the grid.</li>
              <li>To check: click a quarter, open the linked filing, and compare the numbers. Dollar amounts are in millions, in the currency the company reports in.</li>
            </ul>
          </Explain>

          <div className="overflow-x-auto rounded border border-line">
            <table className="w-full text-[13px] tabular-nums">
              <thead className="bg-surface-2 text-left text-[11px] uppercase tracking-wide text-ink-3">
                <tr><th className="px-2 py-1.5">Month</th><th className="px-2 text-right">Price</th><th className="px-2 text-right">Trailing P/E</th><th className="px-2 text-right">EV/EBITDA</th><th className="px-2 text-right">Price / FCF</th><th className="px-2 text-right">Market value ($m)</th><th className="px-2">Quarter used (click to check)</th></tr>
              </thead>
              <tbody>
                {months.map((m) => (
                  <tr key={m.month} className={`border-t border-line ${picked && m.quarterEnd === picked ? "bg-surface-2" : ""}`}>
                    <td className="px-2 py-1">{m.month}</td>
                    <td className="px-2 text-right">{m.price.toFixed(2)}</td>
                    <td className="px-2 text-right">{x(m.trailingPe)}</td>
                    <td className="px-2 text-right">{x(m.evEbitda)}</td>
                    <td className="px-2 text-right">{x(m.pFcf)}</td>
                    <td className="px-2 text-right">{money(m.marketCap)}</td>
                    <td className="px-2">{m.quarterEnd ? <button type="button" onClick={() => setPicked(m.quarterEnd)} className="text-accent hover:underline">{m.quarterEnd}</button> : <span className="text-warn">none filed</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {q && (
            <div className="rounded border border-line bg-surface p-4 text-[13px] leading-relaxed text-ink-2">
              <div className="mb-1 text-[15px] font-semibold text-ink">Quarter ending {q.end}</div>
              <p className="mb-2 text-ink-3">Used from {q.availableAt}, the day its figures were filed. Amounts in {data?.currency === "CAD" ? "C$" : "US$"} millions; per-share in {data?.currency === "CAD" ? "C$" : "US$"}.</p>
              <ul className="flex flex-col gap-1">
                <Parts title="Diluted EPS, last four quarters" t={q.eps} perShare />
                <li><span className="text-ink">Diluted shares (millions):</span> <b className="font-medium tabular-nums text-ink">{q.shares ? money(q.shares.value) : "—"}</b>{q.shares ? <span className="text-ink-3"> · {q.shares.basis}{q.shares.part?.url ? <> · <a href={q.shares.part.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">{q.shares.part.form} filed {q.shares.part.filed}</a></> : null}</span> : <span className="text-warn"> not in the filings</span>}</li>
                <Parts title="Operating income, last four quarters" t={q.operatingIncome} />
                <Parts title="Depreciation and amortization, last four quarters" t={q.da} />
                <li><span className="text-ink">EBITDA:</span> <b className="font-medium tabular-nums text-ink">{money(q.ebitda)}</b></li>
                <Parts title="Operating cash flow, last four quarters" t={q.ocf} />
                <Parts title="Capital spending, last four quarters" t={q.capex} />
                <li><span className="text-ink">Free cash flow:</span> <b className="font-medium tabular-nums text-ink">{money(q.fcf)}</b></li>
                <Parts title="Debt" t={q.debt} />
                <Parts title="Cash and short-term investments" t={q.cash} />
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
