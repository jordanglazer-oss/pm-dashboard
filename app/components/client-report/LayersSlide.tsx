import { titleSerif } from "@/app/fonts";
import { managerName, type LayerFund, type LayersFacts } from "@/app/lib/portfolio-layers";

/**
 * "Your Portfolio, Built in Layers": the intro slide shown to prospects
 * (Dec 2026), drawn at 1280×720 like the other Client Report slides.
 *
 *   01 Direct     the mandate, with the one selected for this client lit
 *   02 Build      Core and Explore, at the model's split of the equity portion
 *   03 Diversify  the mandate's asset mix and the outside managers
 *   04 Protect    hedging
 *
 * Every figure is a MODEL target weight (app/lib/portfolio-layers.ts). The
 * artwork is drawn here as vector shapes so it prints sharp.
 */

const NAVY = "#0A2A50";
const NAVY_DEEP = "#051E3C";
const NAVY_SOFT = "#1D4272";
const GOLD = "#B8893F";
const GOLD_BAND = "#DEB165";
const GOLD_PALE = "#F4E7CC";
const CREAM = "#FBF7EE";
const CARD = "#FFFDF8";
const SKY = "#DCE7F2";
const SKY_DEEP = "#C4D6EA";
const SKY_MID = "#7FA3CC";
const INK = "#1C2B44";
const MUTED = "#5F6B7E";
const RULE = "#E6DAC0";

const SERIF = titleSerif.style.fontFamily;
const SANS = "system-ui, -apple-system, 'Segoe UI', sans-serif";

const fmt = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ── Artwork ────────────────────────────────────────────────────────────────

/** The block mosaic: [x, y, w, h, colour] on a 12 × 9 grid. */
const TILES: [number, number, number, number, string][] = [
  [0, 0, 2, 3, GOLD_BAND], [2, 0, 2, 2, NAVY], [4, 0, 1, 3, NAVY], [5, 0, 2, 3, NAVY_DEEP], [7, 0, 2, 2, GOLD_PALE], [9, 0, 3, 2, GOLD_BAND],
  [2, 2, 2, 3, NAVY_SOFT], [7, 2, 2, 2, NAVY], [9, 2, 3, 3, GOLD],
  [0, 3, 2, 2, NAVY], [4, 3, 3, 2, SKY_MID], [7, 4, 2, 2, GOLD_BAND],
  [0, 5, 4, 2, SKY], [4, 5, 3, 4, GOLD], [9, 5, 3, 2, SKY_DEEP], [7, 6, 2, 3, NAVY],
  [0, 7, 2, 2, SKY_DEEP], [2, 7, 2, 2, GOLD_PALE], [9, 7, 3, 2, NAVY_DEEP],
];

function Mosaic({ lens, width = 132 }: { lens?: boolean; width?: number }) {
  const u = 10;
  return (
    <svg viewBox="0 0 124 94" width={width} height={(width * 94) / 124} aria-hidden style={{ display: "block", flexShrink: 0 }}>
      <rect x="0.5" y="0.5" width="123" height="93" fill={CARD} stroke={GOLD_BAND} />
      {TILES.map(([x, y, w, h, c], i) => (
        <rect key={i} x={2 + x * u + 0.7} y={2 + y * u + 0.7} width={w * u - 1.4} height={h * u - 1.4} fill={c} />
      ))}
      {lens && (
        <>
          <line x1="76" y1="62" x2="97" y2="83" stroke={GOLD} strokeWidth="7" strokeLinecap="round" />
          <line x1="76" y1="62" x2="97" y2="83" stroke={GOLD_BAND} strokeWidth="3" strokeLinecap="round" />
          <circle cx="60" cy="46" r="23" fill="#ffffff" fillOpacity="0.42" stroke={GOLD} strokeWidth="5" />
          <circle cx="60" cy="46" r="18.5" fill="none" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="1.5" />
        </>
      )}
    </svg>
  );
}

function TargetIcon() {
  return (
    <svg viewBox="0 0 64 64" width={62} height={62} fill="none" stroke={GOLD_BAND} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="28" cy="36" r="22" />
      <circle cx="28" cy="36" r="14" />
      <circle cx="28" cy="36" r="6" />
      <line x1="28" y1="36" x2="50" y2="14" />
      <path d="M44 14l6-8 2 6 6 2-8 6" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg viewBox="0 0 64 64" width={62} height={62} fill="none" stroke={GOLD} strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <circle cx="32" cy="32" r="26" />
      <ellipse cx="32" cy="32" rx="11" ry="26" />
      <line x1="6" y1="32" x2="58" y2="32" />
      <path d="M10 19h44M10 45h44" />
      <line x1="32" y1="6" x2="32" y2="58" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg viewBox="0 0 64 64" width={50} height={50} fill="none" stroke="#ffffff" strokeWidth="2.6" strokeLinejoin="round" aria-hidden>
      <path d="M32 6l22 7v17c0 14-9 23-22 28C19 53 10 44 10 30V13z" />
    </svg>
  );
}

function PeopleIcon() {
  return (
    <svg viewBox="0 0 64 48" width={46} height={34} fill="none" stroke={GOLD} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="32" cy="12" r="7" />
      <path d="M18 44v-6c0-7 6-12 14-12s14 5 14 12v6" />
      <circle cx="12" cy="18" r="5" />
      <path d="M3 40v-4c0-5 4-8 9-8" />
      <circle cx="52" cy="18" r="5" />
      <path d="M61 40v-4c0-5-4-8-9-8" />
    </svg>
  );
}

// ── Building blocks ────────────────────────────────────────────────────────

const DEPTH = 13;

/** One layer of the stack: a front face with a lit top edge and a shaded right edge. */
function Slab({
  inset,
  height,
  front,
  top,
  side,
  border,
  children,
}: {
  inset: number;
  height: number;
  front: string;
  top: string;
  side: string;
  border?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ position: "relative", height: height + DEPTH, marginLeft: inset, marginRight: inset }}>
      <div
        style={{
          position: "absolute", left: 0, right: 0, top: 0, height: DEPTH, background: top,
          clipPath: `polygon(${DEPTH}px 0, 100% 0, calc(100% - ${DEPTH}px) 100%, 0 100%)`,
        }}
      />
      <div
        style={{
          position: "absolute", right: 0, top: 0, width: DEPTH, height: height + DEPTH, background: side,
          clipPath: `polygon(100% 0, 100% calc(100% - ${DEPTH}px), 0 100%, 0 ${DEPTH}px)`,
        }}
      />
      <div
        style={{
          position: "absolute", left: 0, right: DEPTH, top: DEPTH, height, background: front,
          border: border ? `1px solid ${border}` : undefined, boxSizing: "border-box",
          display: "flex", alignItems: "center",
        }}
      >
        {children}
      </div>
    </div>
  );
}

function Step({ n, label, height }: { n: string; label: string; height: number }) {
  return (
    <div style={{ height: height + DEPTH, display: "flex", flexDirection: "column", justifyContent: "center", paddingTop: DEPTH }}>
      <div style={{ fontFamily: SERIF, color: GOLD, fontSize: 30, lineHeight: 1 }}>{n}</div>
      <div className="uppercase" style={{ color: NAVY, fontSize: 11, letterSpacing: "0.22em", fontWeight: 600, marginTop: 6 }}>{label}</div>
      <div style={{ width: 64, height: 1, background: GOLD_BAND, marginTop: 9 }} />
    </div>
  );
}

const Eyebrow = ({ children, color = GOLD }: { children: React.ReactNode; color?: string }) => (
  <div className="uppercase" style={{ color, fontSize: 10.5, letterSpacing: "0.2em", fontWeight: 600 }}>{children}</div>
);

const Divider = ({ color, height = "64%" }: { color: string; height?: string | number }) => (
  <div style={{ width: 1, height, background: color, flexShrink: 0 }} />
);

/** An asset class with its share of the portfolio and the managers behind it. */
function MixColumn({ label, pct, funds, note, grow = 1.3 }: { label: string; pct: number; funds?: LayerFund[]; note?: string; grow?: number }) {
  const shown = (funds ?? []).slice(0, 3);
  const more = (funds ?? []).length - shown.length;
  return (
    <div style={{ flex: grow, minWidth: 0, background: "rgba(255,255,255,0.62)", border: `1px solid ${SKY_DEEP}`, padding: "8px 12px", alignSelf: "stretch" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span className="uppercase" style={{ color: NAVY, fontSize: 10.5, letterSpacing: "0.16em", fontWeight: 600 }}>{label}</span>
        <span style={{ fontFamily: SERIF, color: NAVY, fontSize: 22, lineHeight: 1 }}>{fmt(pct)}</span>
      </div>
      <div style={{ marginTop: 6, fontSize: 11, color: INK, lineHeight: 1.4 }}>
        {note && <div style={{ color: MUTED }}>{note}</div>}
        {shown.map((f) => (
          <div key={f.symbol} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{managerName(f.name)}</span>
            <span style={{ color: MUTED, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{fmt(f.pct)}</span>
          </div>
        ))}
        {more > 0 && <div style={{ color: MUTED }}>+ {more} more</div>}
      </div>
    </div>
  );
}

// ── The slide ──────────────────────────────────────────────────────────────

const H = { mandate: 124, build: 146, mix: 120, protect: 64 };
const GAP = 4;

export function LayersSlide({ facts }: { facts: LayersFacts }) {
  const { equity, counts, mix } = facts;
  const stackH = H.mandate + H.build + H.mix + H.protect + DEPTH * 4 + GAP * 3;

  return (
    <div
      style={{
        width: 1280, height: 720, background: CREAM, color: INK, fontFamily: SANS,
        padding: "26px 52px 0", boxSizing: "border-box", display: "flex", flexDirection: "column", overflow: "hidden",
      }}
    >
      {/* Title */}
      <div>
        <div style={{ fontFamily: SERIF, color: NAVY, fontSize: 44, fontWeight: 600, lineHeight: 1.05, whiteSpace: "nowrap" }}>
          Your Portfolio, <span style={{ color: GOLD, fontStyle: "italic", fontWeight: 500 }}>Built in Layers</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 9 }}>
          <span style={{ width: 46, height: 1, background: GOLD }} />
          <span className="uppercase" style={{ color: NAVY, fontSize: 11.5, letterSpacing: "0.26em" }}>A disciplined investment approach, aligned with you</span>
        </div>
      </div>

      {/* Steps | stack | stewardship */}
      <div style={{ display: "flex", gap: 22, marginTop: 14, flex: 1, minHeight: 0 }}>
        <div style={{ width: 104, flexShrink: 0, display: "flex", flexDirection: "column", gap: GAP }}>
          <Step n="01" label="Direct" height={H.mandate} />
          <Step n="02" label="Build" height={H.build} />
          <Step n="03" label="Diversify" height={H.mix} />
          <Step n="04" label="Protect" height={H.protect} />
        </div>

        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: GAP }}>
          {/* 01 Mandate */}
          <Slab inset={36} height={H.mandate} front={`linear-gradient(180deg, ${NAVY} 0%, ${NAVY_DEEP} 100%)`} top={NAVY_SOFT} side="#03142A">
            <div style={{ width: 96, display: "flex", justifyContent: "center", flexShrink: 0 }}><TargetIcon /></div>
            <Divider color="rgba(222,177,101,0.5)" />
            <div style={{ padding: "0 22px", minWidth: 0, flex: 1 }}>
              <Eyebrow color={GOLD_BAND}>Discretionary investment management</Eyebrow>
              <div style={{ fontFamily: SERIF, color: "#fff", fontSize: 26, fontWeight: 600, lineHeight: 1.15, marginTop: 3 }}>Your Investment Mandate</div>
              <div style={{ color: "rgba(255,255,255,0.86)", fontSize: 12, marginTop: 3 }}>Aligned with your objectives, time horizon and risk tolerance.</div>
              <div style={{ display: "flex", gap: 8, marginTop: 9 }}>
                {facts.mandates.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      width: 124, textAlign: "center", padding: "5px 10px", fontSize: 13, boxSizing: "border-box",
                      border: `1px solid ${m.selected ? GOLD_BAND : "rgba(222,177,101,0.45)"}`,
                      background: m.selected ? GOLD_BAND : "rgba(255,255,255,0.04)",
                      color: m.selected ? NAVY_DEEP : "rgba(255,255,255,0.72)",
                      fontWeight: m.selected ? 700 : 400,
                    }}
                  >
                    {m.label}
                  </div>
                ))}
              </div>
            </div>
          </Slab>

          {/* 02 Core & Explore */}
          <Slab inset={24} height={H.build} front={CARD} top={GOLD_PALE} side={GOLD_BAND} border={GOLD_BAND}>
            <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", padding: "10px 18px 9px", boxSizing: "border-box" }}>
              <div style={{ display: "flex", alignItems: "center", flex: 1, minHeight: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 14, flex: 1, minWidth: 0 }}>
                  <Mosaic width={112} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                      <span style={{ fontFamily: SERIF, color: NAVY, fontSize: 28, fontWeight: 600, lineHeight: 1 }}>Core</span>
                      {equity && <span style={{ fontFamily: SERIF, color: NAVY, fontSize: 28, lineHeight: 1 }}>{fmt(equity.core)}</span>}
                    </div>
                    <div style={{ marginTop: 4 }}><Eyebrow>Market exposure (beta)</Eyebrow></div>
                    <div style={{ fontSize: 12, color: INK, marginTop: 5 }}>
                      {counts.core > 0 ? `${plural(counts.core, "index ETF", "index ETFs")}` : "Index ETFs"}
                    </div>
                    <div style={{ fontSize: 11, color: MUTED, marginTop: 2 }}>Index selection · Currency management · Tax optimization</div>
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5, margin: "0 14px", flexShrink: 0 }}>
                  <Divider color={GOLD_BAND} height={26} />
                  <span style={{ color: GOLD, fontSize: 20, lineHeight: 1 }}>+</span>
                  <Divider color={GOLD_BAND} height={26} />
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 14, flex: 1.12, minWidth: 0 }}>
                  <Mosaic lens width={112} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                      <span style={{ fontFamily: SERIF, color: NAVY, fontSize: 28, fontWeight: 600, lineHeight: 1 }}>Explore</span>
                      {equity && <span style={{ fontFamily: SERIF, color: GOLD, fontSize: 28, lineHeight: 1 }}>{fmt(equity.explore)}</span>}
                    </div>
                    <div style={{ marginTop: 4 }}><Eyebrow>Seeking added value (alpha)</Eyebrow></div>
                    {equity && (
                      <div style={{ fontSize: 12, color: INK, marginTop: 5, whiteSpace: "nowrap" }}>
                        {equity.managedAlpha > 0 && (
                          <>
                            Managed Alpha <b>{fmt(equity.managedAlpha)}</b>
                            <span style={{ color: MUTED }}> ({plural(counts.managedAlpha, "manager", "managers")})</span>
                            {equity.stocks > 0 && <span style={{ color: GOLD, margin: "0 7px" }}>•</span>}
                          </>
                        )}
                        {equity.stocks > 0 && (
                          <>
                            Individual stocks <b>{fmt(equity.stocks)}</b>
                            <span style={{ color: MUTED }}> ({counts.stocks})</span>
                          </>
                        )}
                      </div>
                    )}
                    <div style={{ fontSize: 11, color: MUTED, marginTop: 2 }}>DFW Portfolio Scoring System · AI idea &amp; trend identification · Research</div>
                  </div>
                </div>
              </div>

              {/* The split, drawn to scale */}
              {equity && (
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 7 }}>
                  <span className="uppercase" style={{ fontSize: 9.5, letterSpacing: "0.16em", color: MUTED, flexShrink: 0 }}>Share of equities · model weights</span>
                  <div style={{ display: "flex", flex: 1, height: 8, border: `1px solid ${RULE}` }}>
                    <div style={{ width: `${equity.core}%`, background: NAVY }} />
                    <div style={{ width: `${equity.managedAlpha}%`, background: GOLD }} />
                    <div style={{ flex: 1, background: GOLD_BAND }} />
                  </div>
                  <span style={{ fontSize: 10.5, color: MUTED, flexShrink: 0 }}>RBC Dominion Securities · RBC Capital Markets · J.P. Morgan</span>
                </div>
              )}
            </div>
          </Slab>

          {/* 03 Asset allocation */}
          <Slab inset={12} height={H.mix} front={`linear-gradient(180deg, ${SKY} 0%, ${SKY_DEEP} 100%)`} top="#EAF1F8" side="#9DB4CF">
            <div style={{ width: 92, display: "flex", justifyContent: "center", flexShrink: 0 }}><GlobeIcon /></div>
            <Divider color={GOLD_BAND} />
            <div style={{ padding: "0 16px", width: 236, flexShrink: 0, boxSizing: "border-box" }}>
              <div style={{ fontFamily: SERIF, color: NAVY, fontSize: 25, fontWeight: 600, lineHeight: 1.1 }}>Asset Allocation</div>
              <div style={{ marginTop: 5 }}><Eyebrow>Diversified across asset classes &amp; managers</Eyebrow></div>
            </div>
            <div style={{ display: "flex", gap: 8, flex: 1, minWidth: 0, padding: "10px 14px 10px 0", alignSelf: "stretch", boxSizing: "border-box" }}>
              <MixColumn label="Equity" pct={mix.equity} note="Core & Explore" grow={0.6} />
              {mix.fixedIncome > 0 && <MixColumn label="Fixed income" pct={mix.fixedIncome} funds={facts.fixedIncome} />}
              {mix.alternatives > 0 && <MixColumn label="Alternatives" pct={mix.alternatives} funds={facts.alternatives} />}
              {mix.cash > 0 && <MixColumn label="Cash" pct={mix.cash} grow={0.5} />}
            </div>
          </Slab>

          {/* 04 Risk management */}
          <Slab inset={0} height={H.protect} front={`linear-gradient(180deg, ${GOLD_BAND} 0%, #C9A056 100%)`} top="#EBCB8C" side="#9C7430">
            <div style={{ width: 92, display: "flex", justifyContent: "center", flexShrink: 0 }}><ShieldIcon /></div>
            <Divider color="rgba(10,42,80,0.35)" />
            <div style={{ padding: "0 18px", width: 260, flexShrink: 0, boxSizing: "border-box" }}>
              <div style={{ fontFamily: SERIF, color: NAVY, fontSize: 24, fontWeight: 600, lineHeight: 1.1 }}>Risk Management</div>
              <div style={{ marginTop: 3 }}><Eyebrow color={NAVY}>Options strategies</Eyebrow></div>
            </div>
            <Divider color="rgba(10,42,80,0.35)" />
            <div style={{ padding: "0 22px", minWidth: 0 }}>
              <div style={{ color: NAVY, fontSize: 14, fontWeight: 600 }}>Portfolio Hedging</div>
              <div style={{ color: NAVY_DEEP, fontSize: 11.5, marginTop: 1 }}>Seeks to cushion the equity portion in a market decline.</div>
            </div>
          </Slab>
        </div>

        {/* Ongoing stewardship */}
        <div style={{ width: 168, flexShrink: 0, display: "flex", height: stackH }}>
          <div style={{ width: 12, borderTop: `2px solid ${NAVY}`, borderRight: `2px solid ${NAVY}`, borderBottom: `2px solid ${NAVY}`, borderRadius: "0 12px 12px 0", marginTop: DEPTH, flexShrink: 0 }} />
          <div style={{ paddingLeft: 16, display: "flex", flexDirection: "column", justifyContent: "center" }}>
            <PeopleIcon />
            <div style={{ fontFamily: SERIF, color: NAVY, fontSize: 21, fontWeight: 600, lineHeight: 1.12, marginTop: 10 }}>Ongoing<br />Stewardship</div>
            <div style={{ width: 46, height: 1, background: GOLD, margin: "12px 0" }} />
            {["Rebalancing", "Reporting", "Communication"].map((t) => (
              <div key={t} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: NAVY, marginBottom: 9 }}>
                <span style={{ width: 5, height: 5, borderRadius: 5, background: GOLD, flexShrink: 0 }} />
                {t}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div style={{ height: 40, borderTop: `1px solid ${RULE}`, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 20, flexShrink: 0 }}>
        <span className="uppercase" style={{ fontSize: 11, letterSpacing: "0.22em", color: NAVY, whiteSpace: "nowrap" }}>
          <span style={{ fontWeight: 600 }}>Di Iorio Family Wealth</span>
          <span style={{ color: GOLD, margin: "0 10px" }}>|</span>
          RBC Dominion Securities
        </span>
        <span style={{ fontSize: 9.5, color: MUTED, textAlign: "right" }}>
          Conceptual illustration. Layer sizes do not represent portfolio weights. Weights are model targets and can change. Hedging does not eliminate investment risk.
        </span>
      </div>
    </div>
  );
}
