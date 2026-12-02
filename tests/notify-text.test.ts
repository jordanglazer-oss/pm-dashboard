import { describe, expect, it } from "vitest";
import { tidyTitle, toBullets } from "@/app/lib/agents/notify-text";

describe("tidyTitle", () => {
  it("drops the repeated ticker and a dangling last word from a cut-off title", () => {
    expect(tidyTitle("NVDA beat and", "NVDA")).toBe("Beat");
    expect(tidyTitle("ANET +7.5%: no clear cause found yet", "ANET")).toBe("+7.5%: no clear cause found yet");
    expect(tidyTitle("CLS beat and raised: data-centre revenue well above the preview", "CLS.TO")).toBe("Beat and raised: data-centre revenue well above the preview");
  });
  it("leaves a title with no ticker alone", () => {
    expect(tidyTitle("Hedging is unusually cheap", null)).toBe("Hedging is unusually cheap");
    expect(tidyTitle("NVDA", "NVDA")).toBe("");
  });
});

describe("toBullets", () => {
  it("splits an earnings comparison into one line per figure", () => {
    const b = toBullets("Thesis: No written thesis exists for NVDA, so there is no pillar to test. The report is recorded for reference only. Revenue: expected $108.96B, reported $115.84B (above) EPS (ex-items): expected $2.48, reported $2.68 (above) Q4 Revenue (guidance): expected $125.20B, reported $130.0B +/- 3% (above) Q4 Non-GAAP Gross Margin (guidance): expected 71.6%, reported 71.0-72.0% (in line)");
    expect(b).toEqual([
      "Thesis: No written thesis exists for NVDA, so there is no pillar to test",
      "The report is recorded for reference only",
      "Revenue: expected $108.96B, reported $115.84B (above)",
      "EPS (ex-items): expected $2.48, reported $2.68 (above)",
      "Q4 Revenue (guidance): expected $125.20B, reported $130.0B +/- 3% (above)",
      "Q4 Non-GAAP Gross Margin (guidance): expected 71.6%, reported 71.0-72.0% (in line)",
    ]);
  });
  it("splits sentences but not decimals or 'vs.'", () => {
    expect(toBullets("Quanta rose 9.42% today. Move: +9.4% vs. S&P 500 (SPY) 0.84%, XLI 1.84%. Provisional — from a web search; FactSet pending.")).toEqual([
      "Quanta rose 9.42% today",
      "Move: +9.4% vs. S&P 500 (SPY) 0.84%, XLI 1.84%",
      "Provisional — from a web search; FactSet pending",
    ]);
    expect(toBullets("")).toEqual([]);
  });
});
