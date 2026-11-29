import { NextRequest, NextResponse } from "next/server";
import { getStrategistReportPdf } from "@/app/lib/strategist-reports";

/**
 * GET /api/strategist-reports/file?id=<id> — the original PDF of one report,
 * so the page can show a key chart by its page number (…#page=7). READ-ONLY;
 * signed-in users only (the normal cookie check). 404 when no PDF was kept.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const dataUrl = await getStrategistReportPdf(id).catch(() => null);
  if (!dataUrl) return NextResponse.json({ error: "No PDF on file for this report" }, { status: 404 });
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  return new NextResponse(new Uint8Array(bytes), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": "inline", "Cache-Control": "private, max-age=3600" },
  });
}
