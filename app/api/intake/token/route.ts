import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";

/**
 * POST /api/intake/token — a short-lived, single-path upload token so the
 * BROWSER can put a large report PDF straight into Vercel Blob (a request to
 * our own routes is capped at about 4.5 MB; strategy decks run to 7 MB).
 * Signed-in users only (the normal cookie check). The token writes ONE file
 * under inbox-staging/ and expires in 5 minutes; /api/intake/file reads that
 * file and deletes it. Stores nothing itself.
 */

export const dynamic = "force-dynamic";

export async function POST() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return NextResponse.json({ configured: false });
  const pathname = `inbox-staging/web-${Date.now()}-${randomBytes(6).toString("hex")}`;
  try {
    const clientToken = await generateClientTokenFromReadWriteToken({
      token: process.env.BLOB_READ_WRITE_TOKEN,
      pathname,
      addRandomSuffix: false,
      allowOverwrite: true,
      validUntil: Date.now() + 5 * 60 * 1000,
    });
    return NextResponse.json({ configured: true, pathname, clientToken });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not prepare the upload" }, { status: 500 });
  }
}
