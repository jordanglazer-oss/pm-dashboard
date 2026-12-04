import { NextResponse } from "next/server";
import { createLogger } from "@/app/lib/logger";
import { GET as stocks } from "@/app/api/kv/stocks/route";
import { GET as market } from "@/app/api/kv/market/route";
import { GET as brief } from "@/app/api/kv/brief/route";
import { GET as chartAnalysis } from "@/app/api/kv/chart-analysis/route";
import { GET as scanner } from "@/app/api/kv/scanner/route";
import { GET as pimModels } from "@/app/api/kv/pim-models/route";
import { GET as pimPortfolioState } from "@/app/api/kv/pim-portfolio-state/route";
import { GET as uiPrefs } from "@/app/api/kv/ui-prefs/route";
import { GET as analystSnapshots } from "@/app/api/kv/analyst-snapshots/route";
import { GET as analystReports } from "@/app/api/kv/analyst-reports/route";
import { GET as pimModelBaseline } from "@/app/api/kv/pim-model-baseline/route";

/**
 * GET /api/kv/boot — everything the dashboard loads when it opens, in ONE
 * request (Dec 2026, for speed). The page used to make eleven requests, each
 * waking its own function and opening its own database connection; nothing
 * showed until the slowest had answered.
 *
 * READ-ONLY. It calls the SAME eleven GET handlers, in this one process, and
 * returns each one's answer unchanged under `parts`, so the shape and every
 * rule of each route (never seeding, the stocks hash, the models revision)
 * are identical by construction. A part that fails is returned as null and
 * the page fetches that one from its own route, exactly as before. Nothing is
 * cached: every call reads the database fresh. Live prices, performance and
 * every page's own data are separate requests and are not touched by this.
 */

export const dynamic = "force-dynamic";

const log = createLogger("Boot");

const PARTS: Record<string, () => Promise<Response>> = {
  stocks, market, brief, chartAnalysis, scanner, pimModels, pimPortfolioState, uiPrefs, analystSnapshots, analystReports, pimModelBaseline,
};

export async function GET() {
  const started = Date.now();
  const entries = await Promise.all(
    Object.entries(PARTS).map(async ([name, get]) => {
      try {
        const res = await get();
        return [name, res.ok ? await res.json() : null] as const;
      } catch (e) {
        log.warn(`${name} failed; the page will fetch it on its own:`, e);
        return [name, null] as const;
      }
    }),
  );
  return NextResponse.json({ ok: true, ms: Date.now() - started, parts: Object.fromEntries(entries) }, { headers: { "Cache-Control": "no-store" } });
}
