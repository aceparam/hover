// End-to-end test: launches the real app and drives it through Playwright with
// a scripted stand-in for the model, so the window, IPC, agent loop, approvals,
// real screen capture and real mouse/keyboard control are all exercised.
//
//   Linux:  NODE_PATH=$(npm root -g) xvfb-run -a -s "-screen 0 1280x800x24" npm run e2e
//
// The input-control part needs xdotool and xterm and runs on Linux only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const electronPath = require('electron');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aloft-e2e-'));
const shots = process.env.ALOFT_E2E_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });

const app = await electron.launch({
  executablePath: electronPath,
  args: ['.', '--no-sandbox'],
  env: { ...process.env, ALOFT_E2E: '1', ALOFT_E2E_FAKE: '1', ALOFT_USER_DATA: path.join(tmp, 'data') },
});
let failed = false;
try {
  const page = await app.firstWindow();
  page.on('pageerror', (e) => {
    failed = true;
    console.error('renderer error:', e);
  });
  const shot = async (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
  const step = (name) => console.log(`ok - ${name}`);
  const send = async (text) => {
    await page.fill('#input', text);
    await page.press('#input', 'Enter');
  };
  const lastAssistant = () => page.locator('.msg.assistant').last();

  await page.waitForSelector('.empty');
  assert.equal(await page.locator('#model-btn').innerText(), 'Choose a model');
  await shot('1-empty');
  step('window opens with empty state');

  await page.click('#model-btn');
  await page.click('[data-model="fake-1"]');
  assert.equal(await page.locator('#model-btn').innerText(), 'Fake model');
  step('model can be chosen');

  await send('hello');
  await lastAssistant().filter({ hasText: 'Tools: none' }).waitFor();
  assert.match(await lastAssistant().innerText(), /Screenshot attached: no/);
  assert.equal(await lastAssistant().locator('strong').innerText(), 'hello');
  step('chat streams a markdown reply; no screenshot or tools by default');

  await page.click('#toggle-screen');
  await send('look');
  await lastAssistant().filter({ hasText: 'Tools: take_screenshot' }).waitFor();
  assert.match(await lastAssistant().innerText(), /Screenshot attached: yes/);
  await page.locator('.msg.user .seen').waitFor();
  step('with Screen on, a real screenshot is captured and attached');

  if (process.platform === 'linux') {
    const out = path.join(tmp, 'typed.txt');
    const term = spawn('xterm', ['-geometry', '80x20+40+60', '-e', 'sh', '-c', `cat > ${out}`], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1500));
    try {
      await page.click('#toggle-act');

      // Declining an action must not run it.
      await send('type nope at 200,150');
      await page.locator('.tool.pending').waitFor();
      await shot('2-approval');
      await page.click('.approve .btn:has-text("Decline")');
      await lastAssistant().filter({ hasText: 'Not done' }).waitFor();
      assert.match(await lastAssistant().innerText(), /declined/);
      step('declined action is reported to the model and not performed');

      await send('type hello-aloft at 200,150');
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow all in this chat")');
      await lastAssistant().filter({ hasText: 'Typed it' }).waitFor({ timeout: 20_000 });
      assert.match(await lastAssistant().innerText(), /Saw result screenshot: yes/);
      await shot('3-acted');
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(fs.readFileSync(out, 'utf8'), 'hello-aloft\n');
      step('approved actions really click, type and press keys in another app');
    } finally {
      term.kill();
    }
  }

  await page.click('#settings-btn');
  await page.locator('[data-provider="anthropic"]').waitFor();
  assert.match(await page.locator('[data-provider="anthropic"]').innerText(), /API key/);
  await page.locator('.card:has-text("Controlling apps"), .card:has-text("Accessibility")').first().waitFor();
  await shot('4-settings');
  step('settings show providers and permissions');

  await page.keyboard.press('Escape');
  await page.click('[aria-label="New chat"]');
  await page.waitForSelector('.empty');
  step('new chat clears the conversation');
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await app.close().catch(() => undefined);
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
