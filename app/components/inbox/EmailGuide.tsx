"use client";

/**
 * Inbox › How to send by email (rewritten Nov 30 2026). Everything reaches the
 * dashboard by email; there is no upload on this page. One line per thing to
 * send, grouped by what it is, with the exact subject line to type.
 *
 * The subject lines here must stay in step with `classifySubject`
 * (app/lib/inbox-dispatch.ts) and `parseReportSubject`
 * (app/lib/strategist-reports.ts). The strategist lines are built from
 * STRATEGIST_SOURCES, so adding a source there adds its line here.
 */

import React from "react";
import { STRATEGIST_SOURCES, GROUP_LABEL, type StrategistSource } from "@/app/lib/strategist-sources";
import { Explain } from "@/app/components/Explain";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { AppIcon } from "@/app/components/AppIcon";

const INBOX_ADDRESS = "dfwreports123@gmail.com";

type Line = { what: string; who?: string; subject: string; attach: string };

const Subject = ({ children }: { children: React.ReactNode }) => <span className="whitespace-nowrap rounded-control border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-ink">{children}</span>;

function strategistLine(s: StrategistSource): Line {
  // The two Fundstrat dailies are forwarded as they arrive; every other source is a report with a typed subject.
  if (s.fundstrat) return { what: s.name, who: s.firm, subject: s.fundstrat === "lee" ? "Lee" : "Newton", attach: "The daily note: the PDF, or its text pasted into the email" };
  return { what: s.name, who: s.firm, subject: s.subject ?? "", attach: s.id === "sia-action" ? "A screenshot of the Asset Class Rank table" : "The report PDF or a screenshot, or its text pasted into the email" };
}

const STOCK_LINES: Line[] = [
  { what: "SIA rankings", subject: "SIA", attach: "The SIA CSV exports (all of them in one email is fine)" },
  { what: "MarketEdge", subject: "MarketEdge", attach: "The ChartScout “Likes” CSV export" },
  { what: "RBC or J.P. Morgan report on a stock", subject: "Analyst Report: AVGO", attach: "PDF named AVGO_RBC.pdf or AVGO_JPM.pdf (several in one email is fine)" },
  { what: "Morningstar report on a fund", subject: "Analyst Report: FID5982", attach: "PDF named FID5982 - Morningstar.pdf" },
  { what: "FactSet alerts", subject: "Leave the subject as it is", attach: "Nothing. Forward the alert email unchanged" },
  { what: "News about a stock", subject: "News: AVGO then the headline", attach: "Nothing. Paste the text into the email; ticker in CAPITALS" },
];

const LIST_LINES: Line[] = [
  { what: "Fundstrat Large-Cap Top Ideas", subject: "Fundstrat Top", attach: "Screenshot or PDF" },
  { what: "Fundstrat Large-Cap Bottom Ideas", subject: "Fundstrat Bottom", attach: "Screenshot or PDF" },
  { what: "Fundstrat SMID Top Ideas", subject: "Fundstrat SMID Top", attach: "Screenshot or PDF" },
  { what: "Fundstrat SMID Bottom Ideas", subject: "Fundstrat SMID Bottom", attach: "Screenshot or PDF" },
  { what: "RBC Canadian Focus List", subject: "RBC Canadian", attach: "Screenshot or PDF" },
  { what: "RBC US Focus List", subject: "RBC US", attach: "Screenshot or PDF" },
  { what: "RBC Canadian Small Cap Conviction List", subject: "RBC Small Cap", attach: "Screenshot or PDF" },
  { what: "RBCCM Canadian FEW Portfolio", subject: "RBCCM FEW", attach: "Screenshot or PDF" },
  { what: "RBC Equate rankings", subject: "Leave the subject as it is", attach: "Forward RBC’s weekly email unchanged, with its spreadsheets" },
  { what: "J.P. Morgan US Analyst Focus List", subject: "JPM Focus", attach: "Screenshot or PDF" },
  { what: "Veritas V-List", subject: "V-List", attach: "Screenshot or PDF" },
  { what: "Seeking Alpha: Alpha Picks", subject: "Alpha Picks", attach: "Screenshot or PDF" },
];

function Group({ title, note, lines, first = "Sending" }: { title: string; note?: string; lines: Line[]; first?: string }) {
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
        <span className="text-[13.5px] font-semibold text-ink">{title}</span>
        {note && <span className="text-[12.5px] text-ink-3">{note}</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-[11.5px] uppercase tracking-wide text-ink-3">
              <th className="w-[34%] border-b border-line py-1.5 pr-4 font-semibold">{first}</th>
              <th className="w-[30%] border-b border-line py-1.5 pr-4 font-semibold">Subject line</th>
              <th className="border-b border-line py-1.5 font-semibold">Attach</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={`${l.what}|${l.subject}`} className="align-top">
                <td className="border-b border-line-soft py-1.5 pr-4">
                  <span className="font-medium text-ink">{l.what}</span>
                  {l.who && <div className="text-[12px] text-ink-3">{l.who}</div>}
                </td>
                <td className="border-b border-line-soft py-1.5 pr-4">{/^Leave /.test(l.subject) ? <span className="text-ink-2">{l.subject}</span> : <Subject>{l.subject}</Subject>}</td>
                <td className="border-b border-line-soft py-1.5 text-ink-2">{l.attach}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function EmailGuide() {
  const [open, toggle] = usePersistedOpen("inbox.emailGuide", true);
  const byGroup = (g: StrategistSource["group"]) => STRATEGIST_SOURCES.filter((s) => s.group === g).map(strategistLine);
  const other: Line = { what: "Anyone else", who: "A firm not listed above", subject: "Strategy: Other – Firm name – Title", attach: "The report PDF or a screenshot, or its text pasted into the email" };
  return (
    <section className="panel">
      <div className={`panel-h ${open ? "" : "!border-b-0"}`}>
        <button onClick={toggle} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left" aria-expanded={open}>
          <span className={`shrink-0 text-ink-3 transition-transform ${open ? "" : "-rotate-90"}`}>
            <AppIcon name="chevD" size={14} strokeWidth={2} />
          </span>
          <span className="t">How to send by email</span>
          <span className="m">one line per item</span>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-5 px-3.5 py-3">
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-[13.5px] text-ink">
            <li>Email <span className="font-semibold">{INBOX_ADDRESS}</span> from any account.</li>
            <li>Type the subject line shown for that item below. Forwarding is fine: a leading “FW:” or “RE:” is ignored.</li>
            <li>Attach the file shown. It appears under Recent ingestion events within about 5 minutes.</li>
            <li>At a computer, you can skip the email: drop the file on &ldquo;Add files&rdquo; at the top of this page.</li>
          </ol>

          <Group title={GROUP_LABEL.strategists} note="one subject line each; filed on the Strategists page" lines={[...byGroup("strategists"), other]} first="Strategist" />
          <Group title={GROUP_LABEL.technicals} note="filed on the Strategists page" lines={[...byGroup("technicals"), { ...other, subject: "Technical: Other – Firm name – Title" }]} first="Technician" />
          <Group title="Stocks and funds" lines={STOCK_LINES} />
          <Group title="Research lists" note="each updates that list on Research sources" lines={LIST_LINES} first="List" />

          <Explain prefKey="explain.inbox.email" label="Details and limits">
            <p>Capitals do not matter in a subject line, except the ticker after “News:”. Anything typed after the subject shown (a date, a title) is fine. Each attachment can be up to about 15 MB.</p>
            <p className="mt-1">A report subject has three parts: the type (<span className="font-mono">Strategy:</span>, <span className="font-mono">Technical:</span> or <span className="font-mono">FX:</span>), the firm (<span className="font-mono">RBC</span>, <span className="font-mono">JPM</span> or <span className="font-mono">Other</span>) and a title. The dashboard also reads the first page of the report to find the author, so <span className="font-mono">Strategy: RBC</span> on its own is enough, and one email can carry several reports.</p>
            <p className="mt-1">The two Fundstrat core lists update themselves from Tom Lee’s daily note. To correct one by hand, send a screenshot with the subject <span className="font-mono">Fundstrat Large-Cap Core</span> or <span className="font-mono">Fundstrat SMID Core</span>.</p>
            <p className="mt-1">A stock report can also be sent with the firm in the subject: <span className="font-mono">Analyst Report: AVGO RBC</span>, with any file name. A file sent with the subject <span className="font-mono">Strategist</span> is stored for the AI-written Brief without being read.</p>
            <p className="mt-1">No longer filed: Boosted.ai files (the subscription was cancelled) and the RBC Equate PDF sent as “Equate CAD” or “Equate USD” (the rankings spreadsheets replaced it).</p>
          </Explain>
        </div>
      )}
    </section>
  );
}
