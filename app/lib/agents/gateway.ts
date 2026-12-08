import Anthropic from "@anthropic-ai/sdk";
import { createLogger } from "@/app/lib/logger";
import { parseModelJson, type ModelJsonResult } from "@/app/lib/json-repair";
import { AGENT_MODEL_IDS, watcherDef, type AgentModelTier } from "./registry";
import { readAgentSettings, modelFor } from "./settings";
import { STOP_USD, costOfUsage, monthSpend, recordSpend, worstCaseCost } from "./spend";

/**
 * The ONLY door to the Anthropic key.
 *
 * Since 2026-12-08 (the PM's call) EVERY Anthropic request runs on
 * ANTHROPIC_AGENTS_API_KEY (its workspace has a $100/month limit):
 *   - the watchers and the report reader through `agentCall()`: refused
 *     BEFORE spending when paused, switched off, or the month's stop line
 *     ($90) would be crossed;
 *   - every other dashboard feature (scoring, the brief, the morning note,
 *     drafts, the RBC / J.P. Morgan report reader, chat, ...) through
 *     `dashboardClient()`: same key, spend recorded on the same monthly
 *     counter under "dashboard", NOT refused at the stop line (only the
 *     workspace's own limit stops them), so the background watchers stop
 *     first and the PM's own clicks keep working for the last $10.
 * The agents key is read nowhere else, and `new Anthropic()` is written
 * nowhere else (two ESLint rules in eslint.config.mjs). ANTHROPIC_API_KEY
 * (the old main key) is used ONLY when the agents key is not set at all
 * (a local run); spend on it is not recorded here. A watcher never falls
 * back to it.
 */

const log = createLogger("Agent-gateway");

export class AgentGatewayError extends Error {
  constructor(
    public code: "no-key" | "same-key" | "paused" | "budget" | "unknown-watcher",
    message: string
  ) {
    super(message);
    this.name = "AgentGatewayError";
  }
}

function agentsKey(): string {
  const key = process.env.ANTHROPIC_AGENTS_API_KEY?.trim();
  if (!key) throw new AgentGatewayError("no-key", "ANTHROPIC_AGENTS_API_KEY is not set — watchers are off");
  if (key === process.env.ANTHROPIC_API_KEY?.trim()) {
    throw new AgentGatewayError("same-key", "The agents key equals the main key — refusing so watcher spend stays separate");
  }
  return key;
}

/** True when the agents key is present and distinct — for status displays.
 *  Never returns or logs the key itself. */
export function agentsKeyState(): "ok" | "missing" | "same-as-main" {
  try {
    agentsKey();
    return "ok";
  } catch (e) {
    return e instanceof AgentGatewayError && e.code === "same-key" ? "same-as-main" : "missing";
  }
}

let cached: { key: string; client: Anthropic } | null = null;
function client(): Anthropic {
  const key = agentsKey();
  if (!cached || cached.key !== key) cached = { key, client: new Anthropic({ apiKey: key, maxRetries: 2 }) };
  return cached.client;
}

export type AgentCallParams = Omit<Anthropic.MessageCreateParamsNonStreaming, "model" | "stream"> & {
  /** Force a tier (e.g. the shadow run); otherwise the watcher's setting. */
  tier?: AgentModelTier;
  /** Short context for the call log ("AAPL recap vs preview"). */
  note?: string;
  /**
   * The prompt's size in tokens when its characters are a poor guide — a PDF
   * sent as a document is billed by PAGE, but arrives as megabytes of base64
   * that the character estimate would price at many dollars and refuse.
   */
  promptTokensEstimate?: number;
};

export type AgentCallResult = {
  message: Anthropic.Message;
  text: string;
  model: string;
  usd: number;
  /** The answer hit max_tokens and is cut off. JSON "repair" would close the
   *  open string and hand back a half-sentence (the "NVDA beat and" flag), so
   *  callers that parse JSON must treat a truncated answer as a failure. */
  truncated: boolean;
};

function promptChars(p: AgentCallParams): number {
  return JSON.stringify(p.system ?? "").length + JSON.stringify(p.messages).length + JSON.stringify(p.tools ?? []).length;
}

function maxSearches(p: AgentCallParams): number {
  for (const t of p.tools ?? []) {
    const tool = t as { type?: string; max_uses?: number };
    if (tool.type?.startsWith("web_search")) return tool.max_uses ?? 5;
  }
  return 0;
}

/** The spend counter's id for dashboard features (not a watcher: no switch,
 *  no model setting). */
export const DASHBOARD_SPEND_ID = "dashboard";

type UsageMessage = { model: string; usage: Anthropic.Usage };
function hasUsage(m: unknown): m is UsageMessage {
  const o = m as { model?: unknown; usage?: { input_tokens?: unknown } } | null;
  return !!o && typeof o === "object" && typeof o.model === "string" && !!o.usage && typeof o.usage.input_tokens === "number";
}

async function recordDashboard(feature: string, m: unknown): Promise<void> {
  if (!hasUsage(m)) return; // a raw stream: counted when its final message arrives
  await recordSpend({
    at: new Date().toISOString(),
    watcher: DASHBOARD_SPEND_ID,
    model: m.model,
    usd: costOfUsage(m.model, m.usage),
    inputTokens: (m.usage.input_tokens ?? 0) + (m.usage.cache_read_input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0),
    outputTokens: m.usage.output_tokens ?? 0,
    searches: m.usage.server_tool_use?.web_search_requests ?? 0,
    note: feature,
  });
}

/**
 * The Anthropic client for a dashboard feature (anything that is not a
 * watcher). Runs on the agents key; each finished call is added to the
 * month's spend. Recording happens beside the call and can never change,
 * delay or fail its answer. `feature` is the label in the call log.
 */
export function dashboardClient(feature: string): Anthropic {
  const key = process.env.ANTHROPIC_AGENTS_API_KEY?.trim();
  if (!key) {
    log.warn(feature, "agents key not set: using the old main key, spend not recorded");
    return new Anthropic();
  }
  const c = new Anthropic({ apiKey: key });
  const create = c.messages.create.bind(c.messages) as (...a: unknown[]) => PromiseLike<unknown>;
  c.messages.create = ((...a: unknown[]) => {
    const p = create(...a);
    void Promise.resolve(p).then((m) => recordDashboard(feature, m)).catch(() => {});
    return p;
  }) as unknown as typeof c.messages.create;
  const stream = c.messages.stream.bind(c.messages);
  c.messages.stream = ((...a: Parameters<typeof stream>) => {
    const s = stream(...a);
    s.on("finalMessage", (m) => void recordDashboard(feature, m).catch(() => {}));
    return s;
  }) as typeof c.messages.stream;
  return c;
}

/** One Messages call on the agents key, budget-checked and recorded. */
export async function agentCall(watcher: string, params: AgentCallParams): Promise<AgentCallResult> {
  if (!watcherDef(watcher)) throw new AgentGatewayError("unknown-watcher", `Unknown watcher "${watcher}"`);
  const settings = await readAgentSettings();
  if (settings.paused) throw new AgentGatewayError("paused", "Watchers are paused");
  if (settings.off?.[watcher]) throw new AgentGatewayError("paused", `${watcherDef(watcher)?.label ?? watcher} is switched off on Monitor`);

  const tier = params.tier ?? modelFor(watcher, settings);
  const model = AGENT_MODEL_IDS[tier];
  const { tier: _tier, note, promptTokensEstimate, ...body } = params;
  void _tier;

  const spent = await monthSpend();
  const worst = worstCaseCost(model, promptTokensEstimate ? Math.ceil(promptTokensEstimate * 3.5) : promptChars(params), body.max_tokens, maxSearches(params));
  if (spent + worst > STOP_USD) {
    throw new AgentGatewayError(
      "budget",
      `Monthly agents budget reached: $${spent.toFixed(2)} spent, this call could cost up to $${worst.toFixed(2)}, stop line $${STOP_USD}`
    );
  }

  const c = client();
  const message = await c.messages.create({ ...body, model, stream: false });
  const usd = costOfUsage(model, message.usage);
  await recordSpend({
    at: new Date().toISOString(),
    watcher,
    model,
    usd,
    inputTokens: (message.usage.input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
    outputTokens: message.usage.output_tokens ?? 0,
    searches: message.usage.server_tool_use?.web_search_requests ?? 0,
    note,
  });
  if (message.stop_reason === "refusal") log.warn(watcher, "refusal from", model);
  const truncated = message.stop_reason === "max_tokens";
  if (truncated) log.warn(watcher, `answer cut off at max_tokens (${body.max_tokens})${note ? ` — ${note}` : ""}`);
  const text = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return { message, text, model, usd, truncated };
}

/** Parse a watcher's JSON answer, refusing one that was cut off at
 *  max_tokens (repair would turn it into a half-sentence that reads as real). */
export function parseAgentJson<T = unknown>(r: { text: string; truncated?: boolean }): ModelJsonResult<T> {
  if (r.truncated) return { ok: false, error: "answer was cut off (max_tokens) — not used" };
  return parseModelJson<T>(r.text);
}
