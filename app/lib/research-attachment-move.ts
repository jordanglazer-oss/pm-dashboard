/**
 * Moving the screenshots saved INSIDE pm:research out to file storage
 * (Dec 2026). On the live site 3.4 of the store's 3.5 MB was 13 old
 * screenshots held inline in `attachments[].dataUrl`; screenshots belong in
 * Blob at `attachments/<id>`, where the Sources page already reads them from
 * when an entry carries no inline picture.
 *
 * Pure apart from the two storage functions handed in, so the whole move is
 * tested without a database or file storage:
 *   1. every inline picture is written to storage and READ BACK;
 *   2. only when every one reads back identical is anything removed
 *      (one mismatch = nothing is changed at all);
 *   3. the new store is the old one with those `dataUrl`s set to "" and
 *      NOTHING else touched: every list, every other field and every
 *      attachment's id / label / section / date are as they were.
 */

export type InlinePicture = { id: string; label?: string; section?: string; bytes: number };
export type MovePlan = { inline: InlinePicture[]; alreadyOut: number; totalAttachments: number; bytesInline: number };
export type MoveResult =
  | { ok: true; nextRaw: string; moved: InlinePicture[]; bytesBefore: number; bytesAfter: number; copied: Map<string, string> }
  | { ok: false; error: string; failed: string[] };

type Attachment = { id?: unknown; label?: unknown; section?: unknown; dataUrl?: unknown };
const isInline = (a: Attachment): a is Attachment & { id: string; dataUrl: string } =>
  typeof a?.id === "string" && a.id.length > 0 && typeof a.dataUrl === "string" && a.dataUrl.startsWith("data:");
const attachmentsOf = (research: unknown): Attachment[] => {
  const list = (research as { attachments?: unknown } | null)?.attachments;
  return Array.isArray(list) ? (list as Attachment[]) : [];
};
const describe = (a: Attachment & { id: string; dataUrl: string }): InlinePicture => ({
  id: a.id,
  ...(typeof a.label === "string" ? { label: a.label } : {}),
  ...(typeof a.section === "string" ? { section: a.section } : {}),
  bytes: a.dataUrl.length,
});

/**
 * Is the copy read back from storage the same picture? Storage keeps the picture's bytes and type and hands back
 * a freshly written data URL, so the text can differ harmlessly (extra parameters in the header, padding); what
 * must match is the type and every byte of the picture.
 */
export function samePicture(original: string, back: string | null): boolean {
  if (!back) return false;
  if (original === back) return true;
  const parts = (d: string) => {
    const comma = d.indexOf(",");
    if (!d.startsWith("data:") || comma < 0) return null;
    return { type: d.slice(5, comma).split(";")[0].toLowerCase(), bytes: Buffer.from(d.slice(comma + 1), "base64") };
  };
  const a = parts(original);
  const b = parts(back);
  return Boolean(a && b && a.type === b.type && a.bytes.length > 0 && a.bytes.equals(b.bytes));
}

/** What a move would do. Reads only. */
export function planMove(raw: string): MovePlan {
  const list = attachmentsOf(JSON.parse(raw));
  const inline = list.filter(isInline).map(describe);
  return { inline, alreadyOut: list.length - inline.length, totalAttachments: list.length, bytesInline: inline.reduce((n, a) => n + a.bytes, 0) };
}

/** The store with the given pictures' inline data removed: only where the inline data still equals what was copied. */
export function stripCopied(raw: string, copied: Map<string, string>): string {
  const research = JSON.parse(raw) as Record<string, unknown>;
  if (!Array.isArray(research.attachments)) return raw;
  research.attachments = (research.attachments as Attachment[]).map((a) => (isInline(a) && copied.get(a.id) === a.dataUrl ? { ...a, dataUrl: "" } : a));
  return JSON.stringify(research);
}

/**
 * Copy every inline picture to storage, read each back, and only then build
 * the store without them. `put` / `get` are the storage functions (Blob's
 * putDataUrl / getDataUrl in the route, a fake in the tests).
 */
export async function moveInlinePictures(raw: string, store: { put: (id: string, dataUrl: string) => Promise<unknown>; get: (id: string) => Promise<string | null> }): Promise<MoveResult> {
  const inline = attachmentsOf(JSON.parse(raw)).filter(isInline);
  const copied = new Map<string, string>();
  const failed: string[] = [];
  for (const a of inline) {
    try {
      await store.put(a.id, a.dataUrl);
      const back = await store.get(a.id);
      if (samePicture(a.dataUrl, back)) copied.set(a.id, a.dataUrl);
      else failed.push(a.id);
    } catch {
      failed.push(a.id);
    }
  }
  if (failed.length) return { ok: false, error: "Some pictures did not read back from file storage exactly as saved. Nothing was removed.", failed };
  const nextRaw = stripCopied(raw, copied);
  return { ok: true, nextRaw, moved: inline.map(describe), bytesBefore: raw.length, bytesAfter: nextRaw.length, copied };
}
