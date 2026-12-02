// One-off: draws the home-screen icon (navy square, "DFW" in a serif) and
// writes the PNG sizes the manifest and iOS need. Run: node scripts/make-app-icons.mjs
import sharp from "sharp";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024" fill="#0a2a50"/>
  <rect x="262" y="656" width="500" height="6" fill="#c9b27c"/>
  <text x="512" y="585" text-anchor="middle" font-family="'Playfair Display', Georgia, 'Times New Roman', serif" font-weight="700" font-size="270" letter-spacing="4" fill="#fbf7ee">DFW</text>
</svg>`;
for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
  await sharp(Buffer.from(svg)).resize(size, size).flatten({ background: "#0a2a50" }).png().toFile(path.join(out, name));
  console.log("wrote", name);
}
