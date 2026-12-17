// Starts the packaged app that electron-builder has just produced and checks
// that its window opens and shows the right version. It catches a build that
// passes the tests from source but does not start once packaged (a file left
// out of the package, a path that only exists in the repository).
//
// Usage: node scripts/smoke.mjs            (after `npm run dist`)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = require('../package.json');

/** The unpacked app electron-builder leaves next to the installers. */
function findApp() {
  const release = path.join(root, 'release');
  const dirs = fs.readdirSync(release, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const dir of dirs) {
    const at = path.join(release, dir.name);
    const candidates =
      process.platform === 'darwin' ? [path.join(at, 'Hover.app', 'Contents', 'MacOS', 'Hover')] : process.platform === 'win32' ? [path.join(at, 'Hover.exe')] : [path.join(at, 'hover')];
    const found = candidates.find((file) => fs.existsSync(file));
    if (found) return found;
  }
  throw new Error(`No packaged app found under ${release}. Run "npm run dist" first.`);
}

const executablePath = findApp();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-smoke-'));
console.log(`starting ${path.relative(root, executablePath)}`);

// A throwaway profile, so the check never touches a real user's settings.
const app = await electron.launch({ executablePath, args: [`--user-data-dir=${home}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], timeout: 60_000 });
try {
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true, 'this must be the packaged app');
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), version);
  const page = await app.firstWindow();
  await page.waitForSelector('#model-btn', { timeout: 30_000 });
  await page.waitForSelector('#guide');
  await page.click('#settings-btn');
  await page.locator('[data-provider="anthropic"]').waitFor();
  assert.match(await page.locator('.sheet-foot').innerText(), new RegExp(`Hover ${version.replace(/\./g, '\\.')}`));
  console.log(`ok - packaged Hover ${version} starts and shows its window and settings`);
} finally {
  await app.close().catch(() => undefined);
  fs.rmSync(home, { recursive: true, force: true });
}
