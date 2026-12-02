/**
 * The workspace rail: every destination, grouped, in one table. Routes are
 * unchanged from the streamline nav — only the presentation moved from four
 * top tabs + per-hub segment rows to one always-visible rail. Ideas'
 * Funnel/Conviction are reached through "Pipeline" (/funnel, which links on
 * to /conviction) and Screener/Radar/Setups/Factor Lab through "Screen"
 * (/screener, with a mode switch rendered by IdeasTabs).
 */

export type NavItem = {
  key: string;
  label: string;
  href: string;
  icon: string;
  /** Route predicates that highlight this item beyond its own href. */
  match?: (path: string) => boolean;
  /** "Removed" pages only: the kept page this content is proposed to move into. */
  mergeInto?: string;
};

export type NavGroup = {
  label: string;
  items: NavItem[];
  /** Hub accent, one hue per group — see the --color-hub-* tokens. Used for
   *  wayfinding only (rail active state, group label mark, the crumb). */
  hue: "today" | "portfolio" | "ideas" | "research";
};

/**
 * The rail the team agreed on (Nov 26 2026; pages taken out Dec 2 2026).
 * "Portfolio & Research" and "Tools" are the kept pages; "Review & Inputs" (called "Other" until Dec 2 2026)
 * holds the monthly review, themes, the inbox, notifications and scoring. Pages that LEFT the sidebar
 * (Market Research, Monitors, Thesis, Pipeline / Conviction, Risk, the old
 * Holdings table, Synthesis, the old Watchlist, the AI Brief) still open by
 * address and highlight the kept page their content moved to. NOTHING was
 * deleted and no stored data changed; what still runs in the background is
 * in docs/background-systems-record.md.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Portfolio & Research",
    hue: "portfolio",
    items: [
      { key: "snapshot", label: "Portfolio Snapshot", href: "/", icon: "pie", match: (p) => p === "/risk" },
      // The AI-written brief (/brief) was retired from the sidebar in Dec 2026; the Morning note now shows here.
      { key: "market-brief", label: "Market Brief", href: "/market-brief", icon: "sun", match: (p) => p === "/brief" },
      { key: "hedging", label: "Hedging", href: "/hedging", icon: "umbrella" },
      { key: "strategists", label: "Strategists", href: "/strategists", icon: "chat" },
      { key: "sentiment", label: "Sentiment", href: "/sentiment", icon: "shield", match: (p) => p === "/monitors" },
      { key: "performance", label: "Performance", href: "/aa-performance", icon: "trend", match: (p) => p === "/attribution" || p === "/journal" },
      { key: "holdings", label: "Holdings", href: "/holdings", icon: "table", match: (p) => p.startsWith("/stock/") || p === "/thesis" || p === "/holdings-table" || p === "/synthesis" },
      // Ideas also holds the target buy prices (the old Watchlist page) and the research sources list.
      { key: "ideas", label: "Ideas", href: "/ideas", icon: "spark", match: (p) => p === "/watchlist" || p === "/research/sources" || p === "/research" || p === "/funnel" || p === "/conviction" },
      { key: "managers", label: "Third-Party Managers", href: "/managers", icon: "star" },
    ],
  },
  {
    label: "Tools",
    hue: "research",
    items: [
      { key: "client-report", label: "Client Report", href: "/client-report", icon: "doc" },
      { key: "pm-monthly", label: "PM Monthly", href: "/pm-monthly", icon: "mail" },
      { key: "funds", label: "Fund One-Pagers", href: "/funds", icon: "doc" },
      { key: "chat", label: "Ask", href: "/chat", icon: "chat" },
      { key: "models", label: "Models", href: "/pim-model", icon: "layers" },
      { key: "positioning", label: "Positioning", href: "/portfolio", icon: "pie", match: (p) => p.startsWith("/portfolio") },
    ],
  },
  {
    // Working pages the team has not placed. Still needed to run the book; unchanged.
    label: "Review & Inputs",
    hue: "ideas",
    items: [
      { key: "review", label: "Review", href: "/review", icon: "calendar" },
      // Kept for now at the PM's request (Dec 2026); to be made more automatic.
      { key: "themes", label: "Themes", href: "/themes", icon: "star" },
      { key: "inbox", label: "Inbox", href: "/inbox", icon: "inbox" },
      // Dec 2 2026: replaces "Watchers". The older page (run logs, spend, switches) is still at /monitor.
      { key: "notifications", label: "Notifications", href: "/notifications", icon: "eye", match: (p) => p === "/monitor" },
      // Kept at the bottom at the PM's request (Dec 2026): scoring is a smaller part of the process, but stays one click away.
      { key: "scoring", label: "PIM Scoring", href: "/scoring", icon: "table" },
    ],
  },
];

/** Rail footer utilities. Empty since the Nov 2026 regroup (Ask and Client
 *  report moved into Tools); kept so the footer code path is unchanged. */
export const NAV_UTILITIES: NavItem[] = [];

/** Under the System popover, with the health rows. */
export const SYSTEM_LINKS: { label: string; href: string }[] = [
  { label: "Health", href: "/admin/health" },
  { label: "Methodology", href: "/methodology" },
  { label: "Appendix", href: "/appendix" },
];

const ALL_ITEMS: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), ...NAV_UTILITIES];

export function activeNavKey(path: string): string | null {
  const base = path.split("?")[0];
  for (const it of ALL_ITEMS) {
    if (it.href === base) return it.key;
  }
  for (const it of ALL_ITEMS) {
    if (it.match && it.match(base)) return it.key;
  }
  return null;
}

/** The hub hue for a route, for the crumb and any page-level accent. */
export function navHue(path: string): NavGroup["hue"] | null {
  const key = activeNavKey(path.split("?")[0]);
  return NAV_GROUPS.find((g) => g.items.some((i) => i.key === key))?.hue ?? null;
}

/** "Portfolio" / "Holdings" for the top bar crumb + title. */
export function navCrumb(path: string): { group: string; title: string } {
  const base = path.split("?")[0];
  const key = activeNavKey(base);
  for (const g of NAV_GROUPS) {
    const it = g.items.find((i) => i.key === key);
    if (it) return { group: g.label, title: it.label };
  }
  const util = NAV_UTILITIES.find((i) => i.key === key);
  if (util) return { group: "Workspace", title: util.label };
  const sys = SYSTEM_LINKS.find((l) => l.href === base);
  if (sys) return { group: "System", title: sys.label };
  return { group: "Workspace", title: base.replace("/", "").replace(/-/g, " ") || "Home" };
}
