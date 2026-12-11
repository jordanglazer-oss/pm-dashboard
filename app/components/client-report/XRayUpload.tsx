"use client";

import { useRef, useState } from "react";
import { Explain } from "@/app/components/Explain";
import { checkXRay, portfolioFeePct, type XRayProblem, type XRayReport } from "@/app/lib/xray-report";

/**
 * Morningstar Portfolio X-Ray upload for the Client Report comparison
 * (Dec 2026). The client's side of the comparison comes from the X-Ray the
 * PM printed in Morningstar: this box takes the PDF, has the server read its
 * figures (POST /api/client-report/xray, which stores nothing) and hands the
 * result to the page. With a report loaded it shows what was read, so the PM
 * can check it against the PDF before generating the report.
 */

const fmtMoney = (v: number | null) => (v == null ? "not read" : `$${Math.round(v).toLocaleString("en-CA")}`);
const fmtPct = (v: number | null, dp = 2) => (v == null ? "not read" : `${v.toFixed(dp)}%`);

function niceDate(iso: string | null): string {
  if (!iso) return "date not read";
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error("Could not read the file"));
    fr.readAsDataURL(file);
  });
}

export function XRayUpload({
  report,
  onLoaded,
  onRemove,
}: {
  report: XRayReport | null;
  onLoaded: (report: XRayReport) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<XRayProblem[]>([]);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [over, setOver] = useState(false);

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    setRefused([]);
    try {
      if (file.type && file.type !== "application/pdf") {
        setError("Choose the X-Ray as a PDF.");
        return;
      }
      const dataUrl = (await readAsDataUrl(file)).replace(/^data:[^;]*;base64,/, "data:application/pdf;base64,");
      const res = await fetch("/api/client-report/xray", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataUrl }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.report) {
        setError(data?.error || "The report could not be read.");
        return;
      }
      if (!data.ok) {
        // Not used: say exactly why, and keep whatever was loaded before.
        setRefused((data.problems as XRayProblem[]).filter((p) => p.severity === "refuse"));
        return;
      }
      onLoaded(data.report as XRayReport);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  // The whole box takes a dropped PDF, the same as choosing one.
  const drop = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setOver(false);
      if (busy) return;
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 1) {
        setError("Drop one X-Ray at a time.");
        return;
      }
      if (files[0]) void upload(files[0]);
    },
  };
  const ring = over ? " ring-2 ring-[#0a2a50] ring-offset-1" : "";

  const picker = (
    <>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={busy}
        className={
          report
            ? "rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            : "rounded-lg bg-[#0a2a50] px-4 py-1.5 text-xs font-semibold !text-white disabled:opacity-50"
        }
      >
        {busy ? "Reading…" : report ? "Replace with a newer X-Ray" : "Upload Morningstar X-Ray (PDF)"}
      </button>
    </>
  );

  const messages = (
    <>
      {error && <div className="mt-2 text-xs font-medium text-rose-700">{error}</div>}
      {refused.length > 0 && (
        <div className="mt-2 text-xs font-medium text-rose-700">
          Not used{report ? "; the report already loaded is unchanged" : ""}:
          <ul className="ml-4 list-disc font-normal">
            {refused.map((p) => <li key={p.what}>{p.what}</li>)}
          </ul>
        </div>
      )}
    </>
  );

  if (!report) {
    return (
      <div {...drop} className={`mb-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-3 py-2.5${ring}`}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-800">Client portfolio from Morningstar</div>
            <div className="text-xs text-slate-500">{over ? "Drop the X-Ray to read it." : "Print the Portfolio X-Ray to PDF in Morningstar, then drag it here or choose the file."}</div>
          </div>
          {picker}
        </div>
        {messages}
        <Explain prefKey="explain.clientreport.xray" label="What is read from the X-Ray" className="mt-2">
          <p>
            Asset allocation, the top ten net underlying holdings, every holding with its weight and value, the portfolio value and the fund fees fill the
            client side of the comparison. Sectors, regions, returns and risk figures are read and kept too. The model side still comes from the dashboard.
          </p>
          <p className="mt-1">The PDF itself is not stored. Print the X-Ray with its Portfolio Holdings page, or it is refused.</p>
        </Explain>
      </div>
    );
  }

  const notes = checkXRay(report).filter((p) => p.severity === "check");
  const fee = portfolioFeePct(report);
  const funds = report.holdings.filter((h) => h.type === "MF" || h.type === "ETF");
  const oldestFund = funds.map((h) => h.fundDate).filter((d): d is string => !!d).sort()[0] ?? null;

  const Fact = ({ label, value }: { label: string; value: string }) => (
    <div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="text-sm font-semibold tabular-nums text-slate-800">{value}</div>
    </div>
  );

  return (
    <div {...drop} className={`mb-3 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2.5${ring}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-slate-800">Client side: Morningstar X-Ray</div>
          <div className="truncate text-xs text-slate-600">
            {over ? "Drop a newer X-Ray to replace this one." : `${report.title ? `${report.title} · ` : ""}Data as of ${niceDate(report.asOf)}`}
          </div>
        </div>
        {picker}
        {confirmRemove ? (
          <>
            <button
              type="button"
              onClick={() => { setConfirmRemove(false); onRemove(); }}
              className="rounded bg-rose-600 px-3 py-1.5 text-xs font-semibold !text-white hover:bg-rose-700"
            >
              Yes, remove
            </button>
            <button type="button" onClick={() => setConfirmRemove(false)} className="rounded bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-200">
              Keep
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmRemove(true)} className="rounded bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-200">
            Remove
          </button>
        )}
      </div>
      {messages}

      <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
        <Fact label="Portfolio value" value={fmtMoney(report.portfolioValue)} />
        <Fact label="Holdings" value={`${report.holdings.length} (${funds.length} funds)`} />
        <Fact label="Fund fees, whole portfolio" value={fmtPct(fee.pct)} />
        <Fact label="Est. annual fund expense" value={fmtMoney(report.estAnnualFundExpense)} />
      </div>

      <div className="mt-2.5 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <table className="w-full text-xs" data-nosort>
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 font-medium">Asset allocation</th>
              <th className="py-1 text-right font-medium">Portfolio</th>
            </tr>
          </thead>
          <tbody>
            {report.assetAllocation.map((a) => (
              <tr key={a.label} className="border-b border-slate-100">
                <td className="py-0.5 text-slate-700">{a.label}</td>
                <td className="py-0.5 text-right tabular-nums text-slate-800">{fmtPct(a.portfolio)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="w-full text-xs" data-nosort>
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 font-medium">Top underlying holdings</th>
              <th className="py-1 text-right font-medium">Weight</th>
            </tr>
          </thead>
          <tbody>
            {report.topUnderlying.slice(0, 6).map((u) => (
              <tr key={u.name} className="border-b border-slate-100">
                <td className="truncate py-0.5 text-slate-700">{u.name}</td>
                <td className="py-0.5 text-right tabular-nums text-slate-800">{fmtPct(u.pct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {notes.length > 0 && (
        <div className="mt-2 text-xs font-medium text-amber-800">
          Check: {notes.map((n) => n.what).join(" ")}
        </div>
      )}

      <Explain prefKey="explain.clientreport.xray" label="About these figures" className="mt-2">
        <p>
          Every figure is as printed in the X-Ray; nothing is recalculated by the dashboard except the fee. Morningstar&apos;s average fund MER (
          {fmtPct(report.avgFundMer)}) is an average over the funds alone. The report sets fees beside the model as a share of the whole portfolio:{" "}
          {fee.basis === "expense"
            ? "estimated annual fund expense ÷ portfolio value"
            : "average fund MER × the weight held in funds"}
          {" "}({fmtPct(fee.fundWeight, 1)} of the portfolio is in funds).
        </p>
        <p className="mt-1">
          {oldestFund ? `The oldest fund portfolio inside it is dated ${niceDate(oldestFund)}. ` : ""}
          The benchmark column in the X-Ray ({report.benchmark || "none"}) is not used: the model side comes from the dashboard. Also read and kept:{" "}
          {report.sectors.length} sector lines, {report.regions.length} region lines, {report.trailingReturns.length} return periods and{" "}
          {report.risk.length} risk statistics.
        </p>
      </Explain>
    </div>
  );
}
