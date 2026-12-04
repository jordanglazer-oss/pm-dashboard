import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/app/lib/redis";
import { createLogger } from "@/app/lib/logger";

/**
 * GET /api/admin/blob-shape?key=pm:research
 *
 * READ-ONLY. Says what makes ONE stored item large: its total size and, for
 * each top-level field, the size, the number of entries and what inside it
 * takes the room (for a list of records: the bytes each field adds up to
 * across the list; for an object: its largest children). Long text shows only
 * its first 40 characters, enough to tell a picture or a pasted document from
 * ordinary text. Writes nothing.
 *
 * With no key it reports the two items the Dec 2026 speed review flagged:
 * pm:research and pm:pim-performance.
 */

export const dynamic = "force-dynamic";
const log = createLogger("Blob-shape");

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v) ?? "", "utf8");
const kb = (n: number) => +(n / 1024).toFixed(1);
const kind = (v: unknown) => (Array.isArray(v) ? "list" : v === null ? "null" : typeof v);

/** The biggest contributors inside a value, one level down. */
function inside(v: unknown, top = 8): Record<string, unknown>[] {
  if (Array.isArray(v)) {
    const perField = new Map<string, number>();
    let longest = { kb: 0, sample: "" };
    for (const item of v) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        for (const [k, val] of Object.entries(item as Record<string, unknown>)) {
          const b = bytes(val);
          perField.set(k, (perField.get(k) ?? 0) + b);
          if (typeof val === "string" && b > longest.kb * 1024) longest = { kb: kb(b), sample: `${k}: ${val.slice(0, 40)}` };
        }
      }
    }
    const rows: Record<string, unknown>[] = [...perField.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([field, b]) => ({ field, kb: kb(b) }));
    // When the largest field is itself a list of records (a model's daily history), say what is inside it too.
    const biggest = rows[0]?.field as string | undefined;
    if (biggest) {
      const nested = v.flatMap((item) => ((item as Record<string, unknown> | null)?.[biggest] as unknown[] | undefined) ?? []).filter((x) => x && typeof x === "object" && !Array.isArray(x)) as Record<string, unknown>[];
      if (nested.length) {
        const per = new Map<string, number>();
        for (const n of nested) for (const [k, val] of Object.entries(n)) per.set(k, (per.get(k) ?? 0) + bytes(val));
        rows[0] = { ...rows[0], entriesInAll: nested.length, entriesPerRecord: Math.round(nested.length / v.length), fieldsInside: [...per.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([field, b]) => ({ field, kb: kb(b) })) };
      }
    }
    return longest.kb > 5 ? [...rows, { longestText: longest.sample, kb: longest.kb }] : rows;
  }
  if (v && typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .map(([k, val]) => ({ field: k, kind: kind(val), kb: kb(bytes(val)), ...(Array.isArray(val) ? { entries: val.length } : {}), ...(typeof val === "string" && val.length > 200 ? { startsWith: val.slice(0, 40) } : {}) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, top);
  }
  return [];
}

async function shapeOf(key: string) {
  const raw = await (await getRedis()).get(key);
  if (!raw) return { key, found: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { key, found: true, totalKb: kb(Buffer.byteLength(raw)), note: "not JSON" };
  }
  const fields =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.entries(parsed as Record<string, unknown>)
          .map(([k, v]) => ({ field: k, kind: kind(v), kb: kb(bytes(v)), ...(Array.isArray(v) ? { entries: v.length } : v && typeof v === "object" ? { keys: Object.keys(v as object).length } : {}), ...(typeof v === "string" && v.length > 200 ? { startsWith: v.slice(0, 40) } : {}), inside: inside(v) }))
          .sort((a, b) => b.kb - a.kb)
          .slice(0, 25)
      : [{ field: "(whole value)", kind: kind(parsed), kb: kb(bytes(parsed)), ...(Array.isArray(parsed) ? { entries: parsed.length } : {}), inside: inside(parsed) }];
  return { key, found: true, totalKb: kb(Buffer.byteLength(raw)), fields };
}

export async function GET(req: NextRequest) {
  const asked = req.nextUrl.searchParams.get("key");
  const keys = asked ? [asked] : ["pm:research", "pm:pim-performance"];
  if (keys.some((k) => !/^pm:[A-Za-z0-9:._-]{1,120}$/.test(k))) return NextResponse.json({ error: "key must be a pm: key" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, readOnly: true, items: await Promise.all(keys.map(shapeOf)) });
  } catch (e) {
    log.error("failed:", e);
    return NextResponse.json({ error: "Could not read the item." }, { status: 500 });
  }
}
