import { createLogger } from "@/app/lib/logger";
import { sendPush } from "@/app/lib/push-send";
import { flagPush } from "@/app/lib/push-shared";
import { pushesNow } from "./notify-policy";
import type { AgentFlag } from "./flags";

/**
 * Push one notification item to the phones (Dec 2026): the second channel
 * beside the email in flag-mail.ts, for exactly the kinds notify-policy.ts
 * names. True when at least one phone was sent it. Best-effort: it never
 * throws, so a push problem can never fail the raise.
 */

const log = createLogger("Flag-push");

export async function pushFlagNow(flag: AgentFlag): Promise<boolean> {
  try {
    if (!pushesNow(flag)) return false;
    const r = await sendPush(flagPush(flag), { counted: true });
    return r.sent > 0;
  } catch (e) {
    log.error("could not push a flag:", e);
    return false;
  }
}
