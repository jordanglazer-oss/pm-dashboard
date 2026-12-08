import { NextRequest, NextResponse } from "next/server";
import { recheckUnexplained } from "@/app/lib/agents/holdings-watch";

/**
 * GET /api/cron/holdings-recheck — weekday mornings (12:30 UTC = 7:30 EST /
 * 8:30 EDT, see vercel.json). A holding's move that the after-close holdings
 * watch searched and could not explain is searched ONCE more, now that the
 * news has had a night to be written up. Does nothing (and spends nothing)
 * when no such move is on file. Same CRON_SECRET bearer as the other crons.
 *
 * Redis: reads pm:stocks / pm:position-theses / pm:street-takeaways
 * READ-ONLY; writes only pm:agent-run:holdings-watch:* (the one event being
 * re-checked) and pm:agent-flag:* — never book data.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "CRON_SECRET env var not configured" }, { status: 500 });
  if (req.headers.get("authorization") !== `Bearer ${cronSecret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const out = await recheckUnexplained();
  console.log(`[cron/holdings-recheck] ${out.stopped ?? `${out.checked} searched, ${out.found} found`}`);
  return NextResponse.json(out);
}
