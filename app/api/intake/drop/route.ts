import { NextRequest, NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { deleteBlob, getDataUrl } from "@/app/lib/blob-store";
import { extractPdfText } from "@/app/lib/pdf-text";
import { DESTINATIONS, cleanName, routeForFile, routeFromText, type IntakeRoute } from "@/app/lib/intake-route";
import { INTERNAL_CALL_HEADER, INTERNAL_CALL_TOKEN } from "@/app/lib/internal-call";
import { POST as ingest } from "@/app/api/inbox/ingest/route";
import { isShelfKind, parseReportSubject, setReportTile } from "@/app/lib/strategist-reports";

/** The shelf a route files to (Year-ahead outlooks / Thematic outlooks), where a report sits in a tile; null otherwise. */
const shelfOf = (route: IntakeRoute | null): "outlook" | "thematic" | null => {
  const kind = route ? parseReportSubject(route.subject)?.kind : undefined;
  return isShelfKind(kind) ? kind : null;
};

/**
 * POST /api/intake/drop — the page's drop box. Signed-in users only (the
 * normal cookie check). A dropped file is placed by its NAME and then handed
 * to the SAME handler the emailed path uses, so it is read, filed and logged
 * exactly as if it had been emailed with that subject.
 *
 *   { filename }                                  → where it would go (nothing uploaded, nothing written)
 *   { filename, blobPathname | dataUrl, preview: true } → where it would go, reading a PDF's opening text
 *                                                   when its name says nothing (nothing is filed)
 *   { filename, blobPathname | dataUrl }          → place it by name (a PDF whose name says nothing is
 *                                                   read for its opening text), then file it
 *   { filename, blobPathname | dataUrl, choice, ticker? } → file it where the person chose
 *   { …, tile }                                   → a year-ahead or thematic outlook is put in that tile once filed
 * Every "where it would go" answer carries `shelf` ("outlook" | "thematic" | null) so the page can ask for the tile.
 *
 * A file that cannot be placed is NOT filed: the answer is `needsChoice`.
 * The staged upload is deleted as soon as it is read.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const log = createLogger("Intake-drop");

const MIME: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  csv: "text/csv", tsv: "text/tab-separated-values", txt: "text/plain",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel",
};

/** Give the file the type its extension (or its first bytes) says, whatever the browser called it. */
function withType(dataUrl: string, filename: string): string {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl;
  const head = Buffer.from(dataUrl.slice(comma + 1, comma + 13), "base64").toString("latin1");
  const ext = (/\.([a-z0-9]+)$/i.exec(filename)?.[1] ?? "").toLowerCase();
  const type = head.startsWith("%PDF") ? MIME.pdf : head.startsWith("\x89PNG") ? MIME.png : head.startsWith("\xff\xd8") ? MIME.jpeg : (MIME[ext] ?? "");
  return type ? `data:${type};base64,${dataUrl.slice(comma + 1)}` : dataUrl;
}

export async function POST(req: NextRequest) {
  let staged = "";
  try {
    const body = (await req.json().catch(() => null)) as { filename?: unknown; blobPathname?: unknown; dataUrl?: unknown; choice?: unknown; ticker?: unknown; preview?: unknown; tile?: unknown } | null;
    const filename = typeof body?.filename === "string" ? body.filename.trim().slice(0, 200) : "";
    if (!body || !filename) return NextResponse.json({ ok: false, error: "No file name was sent." }, { status: 400 });

    // The person's own choice, when the name could not place the file.
    let route: IntakeRoute | null = null;
    if (typeof body.choice === "string") {
      const d = DESTINATIONS.find((x) => x.id === body.choice);
      if (!d) return NextResponse.json({ ok: false, error: "Unknown destination." }, { status: 400 });
      const ticker = typeof body.ticker === "string" ? body.ticker.trim().toUpperCase() : "";
      if (d.needs === "ticker" && !/^[A-Z0-9][A-Z0-9.\-]{0,13}$/.test(ticker)) return NextResponse.json({ ok: false, error: "Type the ticker or fund code this report is about." }, { status: 400 });
      route = { subject: d.subject.replace("{T}", ticker), label: d.needs === "ticker" ? `${d.label} (${ticker})` : d.label };
      // A thematic outlook's block is titled by the file's name, so the name goes into the subject.
      if (d.id === "thematic") route.subject = `Thematic Outlook: ${cleanName(filename).replace(/^thematic(?:\s+outlooks?)?\s*[-–—:]\s*/i, "") || "Untitled"}`;
    } else {
      route = routeForFile(filename);
    }

    staged = typeof body.blobPathname === "string" && /^inbox-staging\/web-[A-Za-z0-9-]+$/.test(body.blobPathname) ? body.blobPathname : "";
    const hasFile = Boolean(staged) || typeof body.dataUrl === "string";
    // Name only: say where it would go; nothing is read or written.
    if (!hasFile) return NextResponse.json({ ok: true, placed: Boolean(route), destination: route?.label ?? null, shelf: shelfOf(route) });

    let dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    if (!dataUrl && staged) dataUrl = (await getDataUrl(staged)) ?? "";
    if (staged) await deleteBlob(staged);
    staged = "";
    if (!dataUrl) return NextResponse.json({ ok: false, error: "The file did not arrive. Try again." }, { status: 400 });
    dataUrl = withType(dataUrl, filename);

    // A PDF whose name says nothing (a Fundstrat daily): read the opening of its text.
    if (!route && dataUrl.startsWith("data:application/pdf;base64,")) {
      try {
        const pdf = await extractPdfText(dataUrl, 0);
        route = routeFromText(pdf.text, filename);
      } catch {
        route = null;
      }
    }
    // The page asks first and files only after the person confirms: say where it would go, file nothing.
    if (body.preview === true) return NextResponse.json({ ok: true, placed: Boolean(route), destination: route?.label ?? null, shelf: shelfOf(route) });
    if (!route) return NextResponse.json({ ok: false, needsChoice: true, error: "The file name does not say where this belongs. Choose where it goes." });

    // Hand it to the email intake handler, in this process: same reading, same filing, same line in the inbox log.
    const res = await ingest(
      new NextRequest(new URL("/api/inbox/ingest", req.url), {
        method: "POST",
        headers: { "content-type": "application/json", [INTERNAL_CALL_HEADER]: INTERNAL_CALL_TOKEN },
        body: JSON.stringify({ subject: route.subject, sender: "Dropped on the dashboard", filename, dataUrl }),
      }),
    );
    const out = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string; detail?: { id?: unknown } };
    const ok = res.status >= 200 && res.status < 300 && out.ok !== false;
    // The tile the person chose for an outlook: set on the report just filed (that record only). Never fails the filing.
    let tileNote = "";
    const tile = typeof body.tile === "string" ? body.tile.trim() : "";
    if (ok && tile && shelfOf(route) && typeof out.detail?.id === "string") {
      const set = await setReportTile(out.detail.id, tile).catch(() => null);
      tileNote = set?.ok ? ` · in the tile "${set.report?.tile ?? tile}"` : " · the tile could not be set: use Change tile on the report";
    }
    log.info(`${filename} -> ${route.subject}: ${res.status}`);
    return NextResponse.json({ ok, destination: route.label, subject: route.subject, message: `${out.message ?? out.error ?? (ok ? "Filed." : `Not filed (${res.status}).`)}${tileNote}` });
  } catch (e) {
    if (staged) await deleteBlob(staged);
    const error = e instanceof Error ? e.message : "failed";
    log.error("failed:", error);
    return NextResponse.json({ ok: false, error }, { status: 500 });
  }
}
