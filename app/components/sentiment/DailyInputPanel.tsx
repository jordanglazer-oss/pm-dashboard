"use client";

/**
 * Daily inputs on the Sentiment page (Dec 2026). The AI brief left the
 * sidebar; its Daily Input form (breadth, oscillator, put / call, the
 * screenshots, each with the link to where the figure is found) now opens
 * here. It is the SAME form: `MorningBrief` rendered with `only="input"`, so
 * every control, source link and save path is unchanged. Mounted only when
 * opened, so the page does not load the form's data until it is asked for.
 */

import React from "react";
import { useStocks } from "@/app/lib/StockContext";
import { usePersistedOpen } from "@/app/lib/useCollapsed";
import { MorningBrief } from "@/app/components/MorningBrief";
import { TooltipLayer } from "@/app/components/ui/TooltipLayer";
import { Card } from "@/app/components/redesign/ui";

export default function DailyInputPanel() {
  const { stocks, scoredStocks, marketData, brief, offensiveExposure, setBrief, updateMarketData } = useStocks();
  const [open, toggle] = usePersistedOpen("sentiment.dailyInput", false);
  return (
    <Card
      title="Daily inputs"
      sub="breadth, oscillator, put / call and screenshots, typed in by hand"
      right={<button type="button" onClick={toggle} aria-expanded={open} className="h-9 rounded-control border border-accent bg-accent px-3.5 text-[13.5px] font-semibold text-white hover:opacity-90">{open ? "Close" : "Enter today's figures"}</button>}
      pad={false}
    >
      {open && (
        <div className="px-2.5 py-3 sm:px-4 sm:py-4">
          <TooltipLayer className="flex flex-col gap-3.5">
            <MorningBrief
              only="input"
              marketData={marketData}
              offensiveExposure={offensiveExposure}
              brief={brief}
              stocks={stocks}
              scoredStocks={scoredStocks}
              onBriefGenerated={setBrief}
              onUpdateMarketData={updateMarketData}
              variant="summary"
            />
          </TooltipLayer>
        </div>
      )}
    </Card>
  );
}
