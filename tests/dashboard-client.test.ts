import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorded: { watcher: string; usd: number; note?: string; model: string }[] = [];
vi.mock("@/app/lib/agents/spend", async (orig) => {
  const real = await orig<typeof import("@/app/lib/agents/spend")>();
  return { ...real, recordSpend: vi.fn(async (e) => void recorded.push(e)), monthSpend: vi.fn(async () => 0) };
});
vi.mock("@/app/lib/agents/settings", () => ({ readAgentSettings: vi.fn(async () => ({ models: {} })), modelFor: () => "sonnet" }));

import { dashboardClient } from "@/app/lib/agents/gateway";

const MESSAGE = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-5",
  content: [{ type: "text", text: "hello" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1_000_000, output_tokens: 100_000 },
};

function sse(events: [string, unknown][]): string {
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

const seenKeys: (string | null)[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  recorded.length = 0;
  seenKeys.length = 0;
  process.env.ANTHROPIC_AGENTS_API_KEY = "agents-key";
  process.env.ANTHROPIC_API_KEY = "main-key";
  globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seenKeys.push(h.get("x-api-key"));
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (body.stream) {
      const text = sse([
        ["message_start", { type: "message_start", message: { ...MESSAGE, content: [], stop_reason: null, usage: { input_tokens: 1_000_000, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 100_000 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
      return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return new Response(JSON.stringify(MESSAGE), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const flush = () => new Promise((r) => setTimeout(r, 20));

describe("dashboardClient", () => {
  it("uses the agents key, returns the answer unchanged and records the spend", async () => {
    const c = dashboardClient("score");
    const msg = await c.messages.create({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] });
    expect(msg.content[0]).toEqual({ type: "text", text: "hello" });
    expect(seenKeys).toEqual(["agents-key"]);
    await flush();
    expect(recorded).toHaveLength(1);
    expect(recorded[0].watcher).toBe("dashboard");
    expect(recorded[0].note).toBe("score");
    expect(recorded[0].usd).toBeCloseTo(3, 5); // 1M in at $2 + 100k out at $10
  });

  it("records a streamed call once, from its final message", async () => {
    const c = dashboardClient("chat");
    const final = await c.messages.stream({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }).finalMessage();
    expect(final.content[0]).toMatchObject({ type: "text", text: "hello" });
    expect(seenKeys).toEqual(["agents-key"]);
    await flush();
    expect(recorded).toHaveLength(1);
    expect(recorded[0].note).toBe("chat");
    expect(recorded[0].usd).toBeCloseTo(3, 5);
  });

  it("falls back to the old key only when the agents key is not set, and records nothing", async () => {
    delete process.env.ANTHROPIC_AGENTS_API_KEY;
    const c = dashboardClient("score");
    await c.messages.create({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] });
    expect(seenKeys).toEqual(["main-key"]);
    await flush();
    expect(recorded).toHaveLength(0);
  });
});
