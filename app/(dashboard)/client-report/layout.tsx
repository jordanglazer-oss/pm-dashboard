/**
 * The Client Report's layout IS the printed PDF, so its text sizes are kept
 * exactly as written: `.keep-sizes` exempts it from the site-wide reading-size
 * floor in app/globals.css. `contents` adds no box, so the page lays out as before.
 */
export default function ClientReportLayout({ children }: { children: React.ReactNode }) {
  return <div className="contents keep-sizes">{children}</div>;
}
