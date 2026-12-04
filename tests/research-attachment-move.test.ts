import { describe, it, expect } from "vitest";
import { moveInlinePictures, planMove, samePicture, stripCopied } from "@/app/lib/research-attachment-move";

const PIC_A = `data:image/jpeg;base64,${"A".repeat(4000)}`;
const PIC_B = `data:image/png;base64,${"B".repeat(2500)}`;
const store = {
  generalNotes: "keep me",
  newtonUpticks: [{ ticker: "NVDA", name: "Nvidia", price: 190.5 }],
  scanDates: { "rbc-us-focus": "2026-12-01" },
  attachments: [
    { id: "a1", label: "Upticks", section: "upticks", addedAt: "2026-06-01", dataUrl: PIC_A },
    { id: "a2", label: "Fundstrat", section: "fundstrat-top", addedAt: "2026-06-02", dataUrl: PIC_B },
    { id: "a3", label: "Already out", section: "rbc-focus", addedAt: "2026-07-01", dataUrl: "" },
  ],
};
const raw = JSON.stringify(store);
const fakeStorage = () => {
  const files = new Map<string, string>();
  return { files, put: async (id: string, d: string) => void files.set(id, d), get: async (id: string) => files.get(id) ?? null };
};

describe("moving the screenshots out of the research store", () => {
  it("the dry run lists only the screenshots saved inside the store", () => {
    const plan = planMove(raw);
    expect(plan.inline.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(plan.alreadyOut).toBe(1);
    expect(plan.bytesInline).toBe(PIC_A.length + PIC_B.length);
  });

  it("copies every picture, reads it back, and changes nothing but the picture data", async () => {
    const s = fakeStorage();
    const res = await moveInlinePictures(raw, s);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Every picture is in storage exactly as it was.
    expect(s.files.get("a1")).toBe(PIC_A);
    expect(s.files.get("a2")).toBe(PIC_B);
    const next = JSON.parse(res.nextRaw);
    // Lists and every other field are untouched.
    expect(next.generalNotes).toBe(store.generalNotes);
    expect(next.newtonUpticks).toEqual(store.newtonUpticks);
    expect(next.scanDates).toEqual(store.scanDates);
    expect(Object.keys(next)).toEqual(Object.keys(store));
    // Every attachment is still listed, with its id, label, section and date; only the picture data is emptied.
    expect(next.attachments).toEqual(store.attachments.map((a) => ({ ...a, dataUrl: "" })));
    expect(res.bytesAfter).toBeLessThan(res.bytesBefore - 6000);
    expect(planMove(res.nextRaw).inline).toEqual([]);
  });

  it("removes nothing when even one picture does not read back identical", async () => {
    const s = fakeStorage();
    const broken = { ...s, get: async (id: string) => (id === "a2" ? "data:image/png;base64,CORRUPT" : s.files.get(id) ?? null) };
    const res = await moveInlinePictures(raw, broken);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.failed).toEqual(["a2"]);
  });

  it("removes nothing when storage refuses a picture", async () => {
    const res = await moveInlinePictures(raw, { put: async () => { throw new Error("storage down"); }, get: async () => null });
    expect(res.ok).toBe(false);
  });

  it("when the store changed meanwhile, keeps the new lists and leaves a changed picture alone", () => {
    const fresh = JSON.stringify({ ...store, rbcUsFocus: [{ ticker: "AVGO" }], attachments: [{ ...store.attachments[0] }, { ...store.attachments[1], dataUrl: `${PIC_B}NEW` }, store.attachments[2]] });
    const next = JSON.parse(stripCopied(fresh, new Map([["a1", PIC_A], ["a2", PIC_B]])));
    expect(next.rbcUsFocus).toEqual([{ ticker: "AVGO" }]);
    expect(next.attachments[0].dataUrl).toBe("");
    expect(next.attachments[1].dataUrl).toBe(`${PIC_B}NEW`);
  });

  it("a copy counts as the same picture by its type and bytes, not by how its text is written", () => {
    const bytes = Buffer.from("not really a jpeg, but bytes are bytes").toString("base64");
    expect(samePicture(`data:image/jpeg;charset=binary;base64,${bytes}`, `data:image/jpeg;base64,${bytes}`)).toBe(true);
    expect(samePicture(`data:image/jpeg;base64,${bytes}`, `data:image/png;base64,${bytes}`)).toBe(false);
    expect(samePicture(`data:image/jpeg;base64,${bytes}`, `data:image/jpeg;base64,${Buffer.from("other").toString("base64")}`)).toBe(false);
    expect(samePicture(`data:image/jpeg;base64,${bytes}`, null)).toBe(false);
  });
});
