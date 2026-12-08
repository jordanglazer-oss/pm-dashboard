import localFont from "next/font/local";

/* The site's two typefaces, loaded from files INSIDE the project.
 *
 * They used to come from next/font/google, which downloads them from Google
 * while the site is being built; that download failed two builds in two days
 * (Dec 7-8 2026). The .woff2 files here are the same variable-weight Latin
 * files Google served (Manrope and Playfair Display, both under the SIL Open
 * Font License), so a build no longer needs Google and the look is unchanged.
 * Latin covers English and French; a rare character outside it (e.g. Ł, ő)
 * falls back to the system font.
 *
 * Do not go back to next/font/google. */

/** Text and numbers everywhere. Exposed as --font-body. */
export const bodySans = localFont({
  src: "./manrope-latin.woff2",
  variable: "--font-body",
  weight: "200 800",
  style: "normal",
  display: "swap",
});

/** Page titles and headline figures only. Exposed as --font-serif. */
export const titleSerif = localFont({
  src: [
    { path: "./playfair-display-latin.woff2", weight: "400 900", style: "normal" },
    { path: "./playfair-display-italic-latin.woff2", weight: "400 900", style: "italic" },
  ],
  variable: "--font-serif",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});
