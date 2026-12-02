import type { Metadata, Viewport } from "next";
import { Manrope, Playfair_Display } from "next/font/google";
import "./globals.css";

// Manrope for text AND numbers (numbers use tabular figures, set in
// globals.css) — exposed as --font-body, consumed by the Tailwind @theme
// tokens (--font-sans, --font-mono and --font-display all alias it): one
// clean face site-wide, titles and headline figures included.
const bodySans = Manrope({
  variable: "--font-body",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

// Playfair Display for page titles and headline figures only: the Portfolio
// Snapshot's look, made the site-wide theme (Dec 2026). Exposed as --font-serif.
const titleSerif = Playfair_Display({
  variable: "--font-serif",
  subsets: ["latin"],
  style: ["normal", "italic"],
  weight: ["500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "PM Dashboard",
  description: "Portfolio management dashboard with AI-powered stock scoring and market analysis",
  // Home-screen app (Dec 2026): with app/manifest.ts these let the site be
  // added to an iPhone home screen and open full screen under its own icon.
  applicationName: "DFW Dashboard",
  appleWebApp: { capable: true, title: "DFW Dashboard", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon.png" },
  // Next writes the standard "mobile-web-app-capable" tag; older iOS reads only Apple's own.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = { themeColor: "#fbf7ee" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${bodySans.variable} ${titleSerif.variable}`}>
      <body className="antialiased overflow-x-hidden">
        {children}
      </body>
    </html>
  );
}
