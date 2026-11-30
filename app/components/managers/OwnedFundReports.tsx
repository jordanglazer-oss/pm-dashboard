"use client";

/**
 * Morningstar reports for the mutual funds we OWN (Nov 27 2026 team session,
 * section 6): one row per mutual fund held in a model, with the date of the
 * report on file and the upload for a new one. The upload is the same intake
 * as the fund's own page and the emailed path: it previews what was read and
 * saves nothing until confirmed; a new report replaces the one on file (the
 * earlier ones are kept as history in pm:fund-reports).
 *
 * READ-ONLY apart from that upload. Funds on the manager watch list that we
 * do not hold are not listed here: a report can only be filed onto a fund the
 * dashboard tracks.
 */

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useStocks } from "@/app/lib/StockContext";
import type { FundDataWithReport } from "@/app/lib/fund-report-shared";
import { FundReportUpload } from "@/app/components/intake/ReportUpload";
import { Card, Empty, Tag, fmtAsOf, todayET } from "@/app/components/redesign/ui";

const root = (t: string) => t.toUpperCase().replace(/(\.TO|-T)$/, "");
/** A report filed longer ago than this is marked due (the team updates them monthly or quarterly). */
const DUE_DAYS = 30;
const daysSince = (iso: string, today: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

export function OwnedFundReports() {
  const { scoredStocks, pimModels } = useStocks();
  const [open, setOpen] = useState<string | null>(null);
  const today = todayET();
  const funds = useMemo(() => {
    const held = new Set<string>();
    for (const g of pimModels.groups ?? []) for (const h of g.holdings ?? []) held.add(root(h.symbol));
    return scoredStocks
      .filter((s) => s.instrumentType === "mutual-fund" && held.has(root(s.ticker)))
      .map((s) => {
        const fd = s.fundData as FundDataWithReport | undefined;
        const filedAt = fd?.morningstar?.filedAt ?? null;
        return { ticker: s.ticker, code: fd?.fundservCode || s.ticker, name: s.name, filedAt, holdingsAsOf: fd?.holdingsAsOf ?? null, stars: fd?.starRating ?? null, due: !filedAt || daysSince(filedAt, today) > DUE_DAYS };
      })
      .sort((a, b) => Number(b.due) - Number(a.due) || a.code.localeCompare(b.code));
  }, [scoredStocks, pimModels, today]);

  const due = funds.filter((f) => f.due).length;
  return (
    <Card title="Morningstar reports: funds we own" sub={funds.length ? `${due} of ${funds.length} due` : "no mutual funds in the models"}>
      {!funds.length ? (
        <Empty>No mutual funds are held in a model.</Empty>
      ) : (
        <div>
          {funds.map((f) => (
            <div key={f.ticker} className="border-b border-line-soft py-2.5 last:border-b-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14.5px]">
                <Link href={`/stock/${encodeURIComponent(f.ticker.toLowerCase())}`} className="font-semibold !text-accent underline">{f.code}</Link>
                <span className="min-w-0 flex-1 text-ink-2">{f.name}</span>
                {f.stars != null && <span className="tabular-nums text-ink-2">{f.stars} stars</span>}
                <span className="text-ink-2">{f.filedAt ? `report filed ${fmtAsOf(f.filedAt.slice(0, 10))}${f.holdingsAsOf ? ` · holdings as of ${fmtAsOf(f.holdingsAsOf)}` : ""}` : "no report on file"}</span>
                <Tag kind={f.due ? "yellow" : "green"}>{f.due ? "Due" : "Up to date"}</Tag>
                <button type="button" onClick={() => setOpen(open === f.ticker ? null : f.ticker)} className="text-[13.5px] font-semibold text-accent underline">{open === f.ticker ? "Close" : "Upload a report"}</button>
              </div>
              {open === f.ticker && (
                <div className="mt-2.5">
                  <FundReportUpload code={f.code} onFiled={() => window.location.reload()} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
