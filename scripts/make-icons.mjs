// Renders the app and tray icons from SVG with the Chromium that Playwright provides.
// Run with: node scripts/make-icons.mjs   (only needed when the artwork changes)
import fs from 'node:fs';
import { createRequire } from 'node:module';

// Playwright is a tool on the machine, not a project dependency: NODE_PATH=$(npm root -g) finds a global install.
const { chromium } = createRequire(import.meta.url)('playwright');

const app = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9db4ff"/><stop offset="0.6" stop-color="#6f8cff"/><stop offset="1" stop-color="#b58cff"/></linearGradient></defs>
  <rect x="64" y="64" width="896" height="896" rx="208" fill="#15161b"/>
  <path d="M512 250 L742 700 Q512 590 282 700 Z" fill="url(#g)"/>
  <rect x="332" y="770" width="360" height="44" rx="22" fill="#ffffff" opacity="0.28"/>
</svg>`;
const glyph = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M16 4 L27 25 Q16 20 5 25 Z" fill="${fill}"/></svg>`;

const browser = await chromium.launch();
async function png(svg, size, file) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
  fs.writeFileSync(file, await page.screenshot({ omitBackground: true }));
  await page.close();
}
fs.mkdirSync('assets', { recursive: true });
await png(app, 1024, 'assets/icon.png');
await png(glyph('#8aa4ff'), 32, 'assets/tray.png');
await png(glyph('#000'), 16, 'assets/trayTemplate.png');
await png(glyph('#000'), 32, 'assets/trayTemplate@2x.png');
await browser.close();
