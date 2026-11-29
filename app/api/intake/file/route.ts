import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { deleteBlob, getDataUrl } from "@/app/lib/blob-store";
import { handleStrategyReport } from "@/app/lib/inbox-dispatch";
import { parseReportSubject } from "@/app/lib/strategist-reports";
import { describeFundReport, fileFundReport } from "@/app/lib/fund-report";

/**
 * POST /api/intake/file — file a report uploaded from the page, through the
 * SAME code the emailed path uses. Signed-in users only.
 *
 *   { kind: "strategy", subject: "Strategy: RBC", blobPathname | dataUrl, filename? }
 *        → one summary call, then pm:strategist-report:<id> (written once).
 *   { kind: "fund", code: "FID5982", blobPathname | dataUrl, filename?, confirm? }
 *        → confirm false / absent = PREVIEW: what was read and the checks,
 *          nothing written. confirm true = filed onto that fund's record
 *          (pm:stocks, one record) and pm:fund-reports.
 *
 * The staged upload is deleted as soon as it is read.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300; // a 120-page deck read as pages can take a few minutes
const log = createLogger("Intake-file");

export async function POST(req: NextRequest) {
  let staged = "";
  try {
    const body = (await req.json().catch(() => null)) as { kind?: unknown; subject?: unknown; code?: unknown; blobPathname?: unknown; dataUrl?: unknown; filename?: unknown; confirm?: unknown } | null;
    if (!body) return NextResponse.json({ ok: false, error: "Expected a JSON body." }, { status: 400 });
    staged = typeof body.blobPathname === "string" && /^inbox-staging\/web-[A-Za-z0-9-]+$/.test(body.blobPathname) ? body.blobPathname : "";
    let dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    if (!dataUrl && staged) dataUrl = (await getDataUrl(staged)) ?? "";
    if (staged) await deleteBlob(staged);
    if (!dataUrl) return NextResponse.json({ ok: false, error: "The file did not arrive. Try again." }, { status: 400 });
    // A browser may label a PDF generically; the reader needs the PDF type.
    if (!dataUrl.startsWith("data:application/pdf;base64,")) {
      const comma = dataUrl.indexOf(",");
      const head = Buffer.from(dataUrl.slice(comma + 1, comma + 9), "base64").toString("latin1");
      if (!head.startsWith("%PDF")) return NextResponse.json({ ok: false, error: "That file is not a PDF." }, { status: 400 });
      dataUrl = "data:application/pdf;base64," + dataUrl.slice(comma + 1);
    }
    const filename = typeof body.filename === "string" ? body.filename.slice(0, 160) : undefined;

    if (body.kind === "fund") {
      const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
      if (!code) return NextResponse.json({ ok: false, error: "Which fund is this report for?" }, { status: 400 });
      const res = await fileFundReport({ code, pdfDataUrl: dataUrl, fileName: filename, confirm: body.confirm === true });
      if (!res.ok) return NextResponse.json({ ok: false, error: res.error, report: res.report ?? null, issues: res.issues ?? [] }, { status: 400 });
      return NextResponse.json({ ok: true, mode: res.mode, ticker: res.ticker, message: describeFundReport(res), report: res.report, issues: res.issues, unresolved: res.unresolved });
    }

    if (body.kind === "strategy") {
      const subject = typeof body.subject === "string" ? body.subject.trim() : "";
      if (!parseReportSubject(subject)) return NextResponse.json({ ok: false, error: "Choose the report type and the firm." }, { status: 400 });
      const res = await handleStrategyReport(subject, "", dataUrl);
      return NextResponse.json({ ok: res.ok, message: res.message, detail: res.detail ?? {} }, { status: res.ok ? 200 : (res.status ?? 400) });
    }
    return NextResponse.json({ ok: false, error: "Unknown report kind." }, { status: 400 });
  } catch (e) {
    if (staged) await deleteBlob(staged);
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
