// Renders the app and tray icons from SVG with the Chromium that Playwright provides.
// Run with: node scripts/make-icons.mjs   (only needed when the artwork changes)
import fs from 'node:fs';
import { createRequire } from 'node:module';

// Playwright is a tool on the machine, not a project dependency: NODE_PATH=$(npm root -g) finds a global install.
const { chromium } = createRequire(import.meta.url)('playwright');

// The mark: an orb floating above its own shadow, which is what "hover" means.
// The same shapes are drawn in the app itself (the `mark` icon in src/renderer/app.ts).
const app = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7d8dff"/><stop offset="0.55" stop-color="#6a5cf0"/><stop offset="1" stop-color="#a45cf0"/></linearGradient>
    <radialGradient id="orb" cx="0.38" cy="0.32" r="0.85"><stop offset="0" stop-color="#ffffff"/><stop offset="0.7" stop-color="#f1f0ff"/><stop offset="1" stop-color="#d9d4ff"/></radialGradient>
    <radialGradient id="glow" cx="0.5" cy="0.42" r="0.5"><stop offset="0" stop-color="#ffffff" stop-opacity="0.35"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
  </defs>
  <rect x="64" y="64" width="896" height="896" rx="208" fill="url(#bg)"/>
  <circle cx="512" cy="430" r="330" fill="url(#glow)"/>
  <circle cx="512" cy="430" r="188" fill="url(#orb)"/>
  <ellipse cx="512" cy="770" rx="170" ry="34" fill="#1b1247" opacity="0.38"/>
</svg>`;
const glyph = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="12.5" r="8.5" fill="${fill}"/><rect x="8" y="25.5" width="16" height="3.4" rx="1.7" fill="${fill}" opacity="0.6"/></svg>`;

const browser = await chromium.launch();
async function png(svg, size, file) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
  fs.writeFileSync(file, await page.screenshot({ omitBackground: true }));
  await page.close();
}
fs.mkdirSync('assets', { recursive: true });
await png(app, 1024, 'assets/icon.png');
await png(glyph('#7d7bff'), 32, 'assets/tray.png');
await png(glyph('#000'), 16, 'assets/trayTemplate.png');
await png(glyph('#000'), 32, 'assets/trayTemplate@2x.png');
await browser.close();
