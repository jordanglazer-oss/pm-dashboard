import { NextRequest, NextResponse } from "next/server";
import { moveStrategistReport, removeStrategistReport, renameStrategistReport, setReportTile } from "@/app/lib/strategist-reports";
import { createLogger } from "@/app/lib/logger";

/**
 * POST /api/strategist-reports/manage — a person correcting where ONE filed
 * report sits, from the Strategists page (Dec 2026).
 *
 *   { id, action: "move", to, confirm: "MOVE" }
 *       → the report moves to another area (a card id, "none" = Other reports,
 *         "outlook", "thematic"). Same record, same summary; see
 *         moveStrategistReport for exactly what changes.
 *   { id, action: "move", …, title }  → the same, and the title shown is changed too.
 *   { id, action: "move", …, tile }   → onto a shelf, INTO that tile (none = a tile of its own).
 *   { id, action: "tile", tile, confirm: "TILE" }
 *       → a shelf report joins that tile, or (tile empty) becomes a tile of its own.
 *   { id, action: "rename", title, author?, confirm: "RENAME" }
 *       → only the title (and, when sent, the author) shown changes.
 *   { id, action: "remove", confirm: "REMOVE" }
 *       → the report, its summary and its files are removed. The record is
 *         kept at pm:strategist-report-removed:<id> for 30 days first.
 *
 * Touches only that report's own key and files. Without the confirm word
 * nothing happens. Fundstrat daily notes are refused.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const log = createLogger("Strategist-manage");

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; action?: unknown; to?: unknown; title?: unknown; author?: unknown; tile?: unknown; confirm?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) return NextResponse.json({ error: "A report id is required." }, { status: 400 });
  try {
    if (body?.action === "move") {
      if (body.confirm !== "MOVE") return NextResponse.json({ error: "Not confirmed; nothing was changed." }, { status: 400 });
      const res = await moveStrategistReport(id, typeof body.to === "string" ? body.to : "", body.title, body.tile);
      log.info("move", id, "->", body.to, res.ok ? "ok" : res.error);
      return res.ok ? NextResponse.json(res) : NextResponse.json({ error: res.error }, { status: 409 });
    }
    if (body?.action === "rename") {
      if (body.confirm !== "RENAME") return NextResponse.json({ error: "Not confirmed; nothing was changed." }, { status: 400 });
      const res = await renameStrategistReport(id, body.title, body.author);
      return res.ok ? NextResponse.json(res) : NextResponse.json({ error: res.error }, { status: 409 });
    }
    if (body?.action === "tile") {
      if (body.confirm !== "TILE") return NextResponse.json({ error: "Not confirmed; nothing was changed." }, { status: 400 });
      const res = await setReportTile(id, body.tile);
      return res.ok ? NextResponse.json(res) : NextResponse.json({ error: res.error }, { status: 409 });
    }
    if (body?.action === "remove") {
      if (body.confirm !== "REMOVE") return NextResponse.json({ error: "Not confirmed; nothing was changed." }, { status: 400 });
      const res = await removeStrategistReport(id);
      log.info("remove", id, res.ok ? "ok" : res.error);
      return res.ok ? NextResponse.json(res) : NextResponse.json({ error: res.error }, { status: 409 });
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ error: "It did not go through; nothing may have changed. Reload the page to see where the report sits." }, { status: 500 });
  }
}
