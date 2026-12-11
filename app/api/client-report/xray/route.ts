import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { extractPdfPageTexts } from "@/app/lib/pdf-text";
import { checkXRay, isXRayText, parseXRayText } from "@/app/lib/xray-report";

/**
 * POST /api/client-report/xray  { dataUrl: "data:application/pdf;base64,…" }
 *
 * Reads a Morningstar Portfolio X-Ray PDF and returns its figures
 * (app/lib/xray-report.ts). READ-ONLY: no Redis, no Blob, no model call, and
 * the PDF is not kept. The page saves the figures it gets back with the rest
 * of the client comparison (pm:client-portfolio), as it does typed holdings.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

const log = createLogger("XRay");
const MAX_CHARS = 5_500_000; // ~4 MB of PDF as base64

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const dataUrl = body?.dataUrl;
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:application/pdf;base64,")) {
      return NextResponse.json({ error: "Send the X-Ray as a PDF." }, { status: 400 });
    }
    if (dataUrl.length > MAX_CHARS) {
      return NextResponse.json({ error: "That PDF is too large (4 MB at most)." }, { status: 413 });
    }
    let pages: string[];
    try {
      pages = await extractPdfPageTexts(dataUrl);
    } catch (e) {
      log.warn("could not read the PDF:", e);
      return NextResponse.json({ error: "That file could not be read as a PDF." }, { status: 422 });
    }
    if (!isXRayText(pages)) {
      return NextResponse.json(
        { error: "This does not look like a Morningstar Portfolio X-Ray. Print the X-Ray itself to PDF (not a scan or a screenshot)." },
        { status: 422 },
      );
    }
    const report = parseXRayText(pages);
    const problems = checkXRay(report);
    log.info("read X-Ray:", report.holdings.length, "holdings,", problems.length, "notes");
    return NextResponse.json({ report, problems, ok: !problems.some((p) => p.severity === "refuse") });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ error: "Could not read the report." }, { status: 500 });
  }
}
