// End-to-end test: launches the real app and drives it through Playwright with
// a scripted stand-in for the model, so the window, IPC, agent loop, approvals,
// real screen capture and real mouse/keyboard control are all exercised.
//
//   Linux:  NODE_PATH=$(npm root -g) xvfb-run -a -s "-screen 0 1280x800x24" npm run e2e
//
// The input-control part runs on Linux (needs xdotool and xterm) and on Windows.
// On Windows: npm install --no-save playwright && npm run e2e
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const electronPath = require('electron');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-e2e-'));
const shots = process.env.HOVER_E2E_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });

// A local stand-in for Gemini's Live API, for the live-mode step.
const { WebSocketServer } = require('ws');
const liveSeen = { setup: null, audio: 0, frames: [], toolResponses: [], closed: false };
let liveSocket;
const liveHttp = http.createServer((_req, res) => res.writeHead(404).end());
new WebSocketServer({ server: liveHttp }).on('connection', (ws) => {
  liveSocket = ws;
  ws.on('close', () => (liveSeen.closed = true));
  ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    if (m.setup) {
      liveSeen.setup = m.setup;
      ws.send(JSON.stringify({ setupComplete: {} }));
    }
    if (m.realtimeInput?.audio) liveSeen.audio++;
    if (m.realtimeInput?.video) liveSeen.frames.push(m.realtimeInput.video);
    if (m.toolResponse) liveSeen.toolResponses.push(m.toolResponse);
  });
});
await new Promise((r) => liveHttp.listen(0, '127.0.0.1', r));
// A stand-in for Ollama: it "downloads" a model in a few steps and then serves it.
const ollama = { on: false, pulled: [], asked: [], release: null };
const ollamaHttp = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', async () => {
    ollama.asked.push(req.url);
    if (!ollama.on && !req.url.startsWith('/download/')) return void res.destroy();
    const body = raw ? JSON.parse(raw) : {};
    const json = (value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/api/tags' || req.url === '/v1/models') {
      return json(req.url === '/api/tags' ? { models: ollama.pulled.map((name) => ({ name, size: 1900000000 })) } : { data: ollama.pulled.map((id) => ({ id })) });
    }
    if (req.url === '/api/show') return json({ capabilities: ['completion', 'vision', 'tools'] });
    if (req.url === '/api/pull') {
      if (body.model === 'no-such-model') return void res.writeHead(200).end('{"error":"pull model manifest: file does not exist"}\n');
      res.writeHead(200);
      res.write('{"status":"pulling manifest"}\n{"status":"pulling aaa","digest":"sha256:aaa","total":2000000000,"completed":1000000000}\n');
      // Held half-way until the test has seen the progress.
      await new Promise((r) => (ollama.release = r));
      ollama.pulled.push(body.model);
      return void res.end('{"status":"pulling aaa","digest":"sha256:aaa","total":2000000000,"completed":2000000000}\n{"status":"success"}\n');
    }
    if (req.url === '/download/OllamaSetup.exe') {
      // Served even while "Ollama" is not running: half, then the rest once the test has seen the progress.
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 4000 });
      res.write(Buffer.alloc(2000, 1));
      await new Promise((r) => (ollama.release = r));
      return void res.end(Buffer.alloc(2000, 2));
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return void res.end('data: {"choices":[{"delta":{"content":"Hello from this computer."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }
    res.writeHead(404).end('{}');
  });
});
await new Promise((r) => ollamaHttp.listen(0, '127.0.0.1', r));
const waitFor = async (check, what) => {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};

// Most steps drive the full panel; the compact bar has its own step.
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ compact: false }));

const app = await electron.launch({
  executablePath: electronPath,
  // A recorded sentence stands in for the microphone.
  // HOVER_E2E_SCALE runs everything as on a high-DPI display (for example 2 for 200%).
  args: ['.', '--no-sandbox', ...(process.env.HOVER_E2E_SCALE ? [`--force-device-scale-factor=${process.env.HOVER_E2E_SCALE}`] : []), '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve('test/fixtures/speech.wav')}%noloop`],
  env: { ...process.env, HOVER_E2E: '1', HOVER_E2E_FAKE: '1', HOVER_USER_DATA: path.join(tmp, 'data'), HOVER_E2E_LIVE_URL: `http://127.0.0.1:${liveHttp.address().port}`, HOVER_E2E_OLLAMA: `http://127.0.0.1:${ollamaHttp.address().port}` },
});
let failed = false;
// How long each part of a step took (model, action, settling after it, screenshot), summed up at the end.
const timings = {};
// How each keyboard hand-back went (Windows): kept, handed-back, refused or no-app.
const focusResults = {};
try {
  const page = await app.firstWindow();
page.on('console', (m) => m.type() === 'error' && console.error('[app]', m.text().slice(0, 300)));
app.process().stderr?.on('data', (d) => String(d).split('\n').filter((l) => l.startsWith('[input]')).forEach((l) => console.error(l.trim())));
// Windows: the quick screenshot compared with Electron's, which leaves Hover's window out.
const shotChecks = [];
app.process().stderr?.on('data', (d) => String(d).split('\n').filter((l) => l.startsWith('[shotcheck]')).forEach((l) => (shotChecks.push(l.trim()), console.log(l.trim()))));
const drafts = [];
app.process().stderr?.on('data', (d) => String(d).split('\n').filter((l) => l.startsWith('[draft]')).forEach((l) => (drafts.push(l.slice(8).trim()), (draftAt = Date.now()))));
let draftAt = 0;
app.process().stderr?.on('data', (d) =>
  String(d)
    .split('\n')
    .map((l) => /^\[timing\] ([\w-]+) (\d+)/.exec(l.trim()))
    .filter(Boolean)
    .forEach(([, what, ms]) => (timings[what] ??= []).push(Number(ms))),
);
app.process().stderr?.on('data', (d) =>
  String(d)
    .split('\n')
    .map((l) => /^\[focus\] ([a-z-]+)/.exec(l.trim()))
    .filter(Boolean)
    .forEach(([, result]) => (focusResults[result] = (focusResults[result] ?? 0) + 1)),
);
page.on('pageerror', (e) => console.error('[app]', e.message));
  page.on('pageerror', (e) => {
    failed = true;
    console.error('renderer error:', e);
  });
  const shot = async (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
  let mark = Date.now();
  const step = (name) => {
    console.log(`ok - ${name} (${((Date.now() - mark) / 1000).toFixed(1)}s)`);
    mark = Date.now();
  };
  const send = async (text) => {
    await page.fill('#input', text);
    await page.press('#input', 'Enter');
  };
  const lastAssistant = () => page.locator('.msg.assistant').last();

  console.log(`displays: ${JSON.stringify(await app.evaluate(({ screen }) => screen.getAllDisplays().map((d) => `${d.size.width}x${d.size.height} at ${d.scaleFactor * 100}%`)))}`);
  await page.waitForSelector('.empty');
  assert.equal(await page.locator('#model-btn').innerText(), 'Choose a model');
  await shot('1-empty');
  step('window opens with empty state');

  await page.click('#model-btn');
  await page.click('[data-model="fake-1"]');
  assert.equal(await page.locator('#model-btn').innerText(), 'Fake model');
  step('model can be chosen');

  // Getting started: each step is a button that does the thing, and an example fills the box without sending.
  assert.equal(await page.locator('#guide-model').getAttribute('aria-pressed'), 'true');
  await page.click('#guide-screen');
  await page.locator('#toggle-screen[aria-pressed="true"]').waitFor();
  assert.match(await page.locator('#examples').innerText(), /What is on my screen\?/);
  await page.click('#guide-screen');
  await page.locator('#toggle-screen[aria-pressed="false"]').waitFor();
  await page.locator('.example').first().click();
  assert.match(await page.inputValue('#input'), /polite email/);
  assert.equal(await page.locator('.msg').count(), 0, 'an example is not sent until the user sends it');
  await page.fill('#input', '');
  await shot('1b-guide');
  step('getting-started steps switch things on, and examples fill the message box');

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

  if (process.platform === 'linux' || process.platform === 'win32') {
    // A plain window from another program, at a known place, that saves what is typed into it on Enter.
    const out = path.join(tmp, 'typed.txt');
    let term;
    if (process.platform === 'linux') {
      term = spawn('xterm', ['-geometry', '80x20+40+60', '-e', 'sh', '-c', `cat > ${out}`], { stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 1500));
    } else {
      const script = path.join(tmp, 'target.ps1');
      fs.writeFileSync(
        script,
        `param($out)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = 'target'; $f.StartPosition = 'Manual'; $f.TopMost = $true
$f.Location = New-Object System.Drawing.Point(40, 60); $f.Size = New-Object System.Drawing.Size(600, 300)
$t = New-Object System.Windows.Forms.TextBox
$t.Multiline = $true; $t.Dock = 'Fill'
$t.Add_KeyDown({ if ($_.KeyCode -eq 'Enter') { [IO.File]::WriteAllText($out, $t.Text); $f.Close() } })
$f.Controls.Add($t)
[IO.File]::WriteAllText("$out.ready", 'ready')
[System.Windows.Forms.Application]::Run($f)
`,
      );
      term = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, out], { stdio: 'ignore' });
      for (let i = 0; i < 100 && !fs.existsSync(`${out}.ready`); i++) await new Promise((r) => setTimeout(r, 200));
      await new Promise((r) => setTimeout(r, 1500));
    }
    try {
      await page.click('#toggle-act');

      // Declining an action must not run it.
      await send('type nope at 200,150');
      await page.locator('.tool.pending').waitFor();
      await shot('2-approval');
      await page.click('.approve .btn:has-text("Decline")');
      // Wait on the end of the streamed reply, not its first words.
      await lastAssistant().filter({ hasText: 'Not done: The user declined this action.' }).waitFor();
      step('declined action is reported to the model and not performed');

      await send('type hello-hover at 200,150');
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow all in this chat")');
      await lastAssistant().filter({ hasText: 'Typed it. Saw result screenshot: yes.' }).waitFor({ timeout: 90_000 });
      await shot('3-acted');
      for (let i = 0; i < 25 && !fs.existsSync(out); i++) await new Promise((r) => setTimeout(r, 200));
      assert.equal(fs.readFileSync(out, 'utf8').trim(), 'hello-hover');
      // On Windows Hover reports which window received the keystrokes.
      if (process.platform === 'win32') await page.locator('.tool .detail', { hasText: 'Sent to: target' }).first().waitFor();
      step('approved actions really click, type and press keys in another app');
      // The line under a finished action says where it went; it is red only when the action failed.
      const colours = await page.evaluate(() => {
        const err = getComputedStyle(document.documentElement).getPropertyValue('--err').trim();
        const probe = document.createElement('span');
        probe.style.color = err;
        document.body.append(probe);
        const red = getComputedStyle(probe).color;
        probe.remove();
        const of = (sel) => [...document.querySelectorAll(sel)].map((el) => getComputedStyle(el).color);
        return { red, done: of('.tool.done .detail'), failed: of('.tool.error .detail, .tool.denied .detail') };
      });
      assert.ok(colours.done.every((c) => c !== colours.red), `a finished action's detail line is red: ${JSON.stringify(colours)}`);
      assert.ok(colours.failed.every((c) => c === colours.red), `a failed action's detail line is not red: ${JSON.stringify(colours)}`);
      step(`details of finished actions are not shown as errors (${colours.done.length} checked, ${colours.failed.length} failed ones red)`);
    } finally {
      term.kill();
    }

    // Pointing accuracy, end to end: the stand-in model is given only the screenshot, finds a small
    // green square in it and clicks where it sees it. The square's own window reports how far off the click was.
    {
      const report = path.join(tmp, 'target-click.txt');
      const targetDir = path.join(tmp, 'target-app');
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'hover-test-target', main: 'main.js' }));
      fs.writeFileSync(
        path.join(targetDir, 'main.js'),
        `const { app, BrowserWindow } = require('electron');
const fs = require('fs');
app.setPath('userData', ${JSON.stringify(path.join(tmp, 'target-data'))});
app.whenReady().then(() => {
  const w = new BrowserWindow({ x: 43, y: 157, width: 150, height: 150, frame: false, alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#000000' });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.webContents.on('page-title-updated', (e, title) => { if (title.startsWith('click ')) fs.writeFileSync(${JSON.stringify(report)}, title); if (title === 'pressed') fs.writeFileSync(${JSON.stringify(report + '.pressed')}, title); if (title.startsWith('drag ')) fs.writeFileSync(${JSON.stringify(report + '.drag')}, title); });
  w.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;background:#000;overflow:hidden"><div id="t" style="position:absolute;left:77px;top:63px;width:28px;height:28px;background:#00ff00"></div><button style="position:absolute;left:8px;top:112px;font:12px sans-serif" onclick="document.title=\\'pressed\\'">Press me</button><script>addEventListener("mousedown",e=>{if(e.target.id==="t"||e.target===document.body)document.title="click "+(e.clientX-91)+" "+(e.clientY-77)+" "+(window.n=(window.n||0)+1);window.d=e.target.id==="t"?[e.clientX,e.clientY,0]:null});addEventListener("mousemove",e=>{if(window.d&&e.buttons===1)window.d[2]++});addEventListener("mouseup",e=>{if(window.d)document.title="drag "+(e.clientX-window.d[0])+" "+(e.clientY-window.d[1])+" "+window.d[2];window.d=null})</script></body>'));
  w.webContents.once('did-finish-load', () => fs.writeFileSync(${JSON.stringify(report + '.ready')}, 'ready'));
});`,
      );
      const target = spawn(require('electron'), [targetDir, '--no-sandbox', ...(process.env.HOVER_E2E_SCALE ? [`--force-device-scale-factor=${process.env.HOVER_E2E_SCALE}`] : [])], { stdio: 'ignore' });
      try {
        await waitFor(() => fs.existsSync(`${report}.ready`), 'the click target to open');
        await new Promise((r) => setTimeout(r, 800));
        // Showing instead of doing: with Screen on and Act off, the stand-in model marks the square on the screen.
        await page.evaluate(() => window.hover.updateSettings({ screenAccess: true, actionsEnabled: false }));
        await send('where is the green square?');
        await lastAssistant().filter({ hasText: /Marked it\.|cannot see|Not done/ }).waitFor({ timeout: 60_000 });
        assert.match(await lastAssistant().innerText(), /Marked it\./);
        const overlay = () =>
          app.evaluate(async ({ BrowserWindow }) => {
            const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('overlay.html'));
            if (!w) return null;
            const drawn = await w.webContents.executeJavaScript(
              `(() => { const c = document.querySelector('circle.mark'); const n = document.querySelector('.note'); return { pointer: document.body.dataset.pointer, pulse: document.body.dataset.pulse, count: document.body.dataset.marks, cx: c && Number(c.getAttribute('cx')), cy: c && Number(c.getAttribute('cy')), r: c && Number(c.getAttribute('r')), note: n && n.textContent }; })()`,
            );
            return { visible: w.isVisible(), focused: w.isFocused(), bounds: w.getBounds(), drawn };
          });
        let shownMark = await overlay();
        for (let i = 0; i < 30 && !(shownMark?.visible && shownMark.drawn.count === '1'); i++) {
          await new Promise((r) => setTimeout(r, 100));
          shownMark = await overlay();
        }
        assert.ok(shownMark?.visible && shownMark.drawn.count === '1', `one mark should be on screen: ${JSON.stringify(shownMark)}`);
        assert.equal(shownMark.drawn.note, 'The green square');
        assert.equal(shownMark.focused, false, 'the marks never take the keyboard');
        // The square's centre is at (134, 234) on the desktop: its window is at (43, 157) and the square at (77, 63), 28 wide.
        const offX = shownMark.bounds.x + shownMark.drawn.cx - 134;
        const offY = shownMark.bounds.y + shownMark.drawn.cy - 234;
        assert.ok(Math.abs(offX) <= 4 && Math.abs(offY) <= 4, `the mark is ${offX},${offY} points from the centre of the square`);
        assert.ok(!fs.existsSync(report), 'marking does not click');
        assert.equal(await page.locator('.approve').count(), 0, 'marking asks for no approval');
        // Closing one mark from the overlay itself removes it (the X asks for exactly this).
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('overlay.html')).webContents.executeJavaScript('window.hoverMarks.remove(0)'));
        for (let i = 0; i < 30 && (await overlay())?.visible; i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal((await overlay())?.visible, false, 'closing the only mark removes it');
        await send('where is the green square?');
        await lastAssistant().filter({ hasText: /Marked it\./ }).waitFor({ timeout: 60_000 });
        for (let i = 0; i < 30 && !(await overlay())?.visible; i++) await new Promise((r) => setTimeout(r, 100));
        await page.click('#clear-marks');
        for (let i = 0; i < 30 && (await overlay())?.visible; i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal((await overlay())?.visible, false, 'Clear marks removes them');
        assert.equal(await page.locator('#clear-marks').count(), 0);
        step(`asked where something is, Hover circles it on the screen ${Math.max(Math.abs(offX), Math.abs(offY))} points from its centre with a note, without clicking or asking, and Clear marks removes it`);
        // On Windows (and macOS) a ring shows for a moment where Hover clicked, when that is switched on.
        const rings = process.platform === 'win32';
        await page.evaluate((showClicks) => window.hover.updateSettings({ screenAccess: true, actionsEnabled: true, showClicks }), rings);
        let ring = '';
        let ownPointer = '';
        // Where the user's pointer is before Hover acts: with a pointer of its own, Hover puts it back there.
        const cursorBefore = await app.evaluate(({ screen }) => screen.getCursorScreenPoint());
        const watchRing = (async () => {
          for (let i = 0; rings && i < 120 && !(ring && ownPointer); i++) {
            const seen = (await overlay())?.drawn;
            ring ||= seen?.pulse || '';
            ownPointer ||= seen?.pointer || '';
            if (!(ring && ownPointer)) await new Promise((r) => setTimeout(r, 40));
          }
        })();
        await send('click the green square');
        // While Hover works with Act on, Esc is its stop key (twice within a second); afterwards the key is given back.
        const escWhileBusy = await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Escape'));
        await lastAssistant().filter({ hasText: /Clicked it\.|cannot see|Not done/ }).waitFor({ timeout: 60_000 });
        await waitFor(async () => !(await page.evaluate(() => window.hover.getState())).busy, 'the turn to end');
        const escAfter = await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Escape'));
        assert.equal(escWhileBusy, true, 'Esc is watched while Hover is acting');
        assert.equal(escAfter, false, 'Esc is given back when Hover has finished');
        await watchRing;
        if (rings) {
          const [rx, ry] = ring.split(',').map(Number);
          assert.ok(ring && Math.abs(rx - 134) <= 4 && Math.abs(ry - 234) <= 4, `a ring should show where Hover clicked, at about 134,234: got "${ring}"`);
          await new Promise((r) => setTimeout(r, 900));
          assert.equal((await overlay())?.visible, false, 'the ring goes away by itself');
          console.log(`ok - a ring showed where Hover clicked (${ring}) and went away`);
          const [px, py] = ownPointer.split(',').map(Number);
          assert.ok(ownPointer && Math.abs(px - 134) <= 4 && Math.abs(py - 234) <= 4, `Hover's own pointer should be shown at the click, about 134,234: got "${ownPointer}"`);
          const cursorAfter = await app.evaluate(({ screen }) => screen.getCursorScreenPoint());
          assert.ok(Math.abs(cursorAfter.x - cursorBefore.x) <= 2 && Math.abs(cursorAfter.y - cursorBefore.y) <= 2, `the user's pointer should be back where it was (${JSON.stringify(cursorBefore)}), it is at ${JSON.stringify(cursorAfter)}`);
          assert.ok(Math.hypot(cursorBefore.x - 134, cursorBefore.y - 234) > 20, `the test needs the pointer to start away from the target: ${JSON.stringify(cursorBefore)}`);
          assert.equal((await overlay())?.drawn.pointer, '', 'the pointer goes away when Hover has finished');
          console.log(`ok - Hover's own pointer showed at the click (${ownPointer}) while the user's pointer stayed at ${cursorBefore.x},${cursorBefore.y}`);
        }
        await page.evaluate(() => window.hover.updateSettings({ showClicks: false }));
        const said = await lastAssistant().innerText();
        assert.match(said, /Clicked it\./, `the stand-in model said: ${said}`);
        const trail = async () => {
          const texts = await page.locator('.msg.assistant, .tool').allInnerTexts();
          const where = await app.evaluate(({ screen }) => ({ displays: screen.getAllDisplays().map((d) => ({ bounds: d.bounds, scale: d.scaleFactor })), cursor: screen.getCursorScreenPoint(), cursorPx: screen.dipToScreenPoint(screen.getCursorScreenPoint()) }));
          return `${JSON.stringify(texts.slice(-4))} ${JSON.stringify(where)}`;
        };
        for (let i = 0; i < 50 && !fs.existsSync(report); i++) await new Promise((r) => setTimeout(r, 100));
        if (!fs.existsSync(report)) throw new Error(`the click never reached the target: ${await trail()}`);
        const [, dx, dy] = fs.readFileSync(report, 'utf8').split(' ').map(Number);
        assert.ok(Math.abs(dx) <= 5 && Math.abs(dy) <= 5, `the click landed ${dx},${dy} px from the centre of the square; ${said}`);
        step(`a target found by looking at the screenshot is clicked within ${Math.max(Math.abs(dx), Math.abs(dy))} px of its centre (${said.replace(/ Clicked it\./, '')})`);
        // The same target again through the enlarged view: the stand-in model asks to look closer and aims on that picture.
        fs.rmSync(report, { force: true });
        await send('zoom in and click the green square');
        await lastAssistant().filter({ hasText: /Clicked it through|cannot see a green square in the enlarged|Not done/ }).waitFor({ timeout: 60_000 });
        const zoomed = await lastAssistant().innerText();
        assert.match(zoomed, /Clicked it through/, `the stand-in model said: ${zoomed}`);
        for (let i = 0; i < 50 && !fs.existsSync(report); i++) await new Promise((r) => setTimeout(r, 100));
        if (!fs.existsSync(report)) throw new Error(`the click through the enlarged view never reached the target: ${await trail()}`);
        const [, zx, zy] = fs.readFileSync(report, 'utf8').split(' ').map(Number);
        assert.ok(Math.abs(zx) <= 3 && Math.abs(zy) <= 3, `through the enlarged view the click landed ${zx},${zy} px from the centre; ${zoomed}`);
        step(`a click aimed on an enlarged view lands within ${Math.max(Math.abs(zx), Math.abs(zy))} px of the target's centre`);
        // Press on the square, move, release: the page counts the moves it saw with the button held.
        fs.rmSync(report + '.drag', { force: true });
        await send('drag the green square up and left');
        await lastAssistant().filter({ hasText: /Dragged it\.|cannot see|Not done/ }).waitFor({ timeout: 60_000 });
        const dragged = await lastAssistant().innerText();
        assert.match(dragged, /Dragged it\./, `the stand-in model said: ${dragged}`);
        for (let i = 0; i < 50 && !fs.existsSync(report + '.drag'); i++) await new Promise((r) => setTimeout(r, 100));
        if (!fs.existsSync(report + '.drag')) throw new Error(`the drag never reached the target: ${await trail()}`);
        const [, mx, my, moves] = fs.readFileSync(report + '.drag', 'utf8').split(' ').map(Number);
        assert.ok(mx <= -5 && my <= -5 && moves >= 2, `the drag ended ${mx},${my} px from where it began, with ${moves} moves while held`);
        step(`a drag presses on the target, moves with the button held (${moves} moves seen) and releases ${mx},${my} px away`);
        fs.rmSync(report, { force: true });
        if (process.platform === 'win32') {
          // No aiming at all: Hover reads the window's controls, the stand-in model picks the button by its name.
          await send('press the Press me button');
          await lastAssistant().filter({ hasText: /Pressed it\.|No button named|Not done/ }).waitFor({ timeout: 90_000 });
          const answer = await lastAssistant().innerText();
          assert.match(answer, /Pressed it\./, `the stand-in model said: ${answer}`);
          for (let i = 0; i < 50 && !fs.existsSync(`${report}.pressed`); i++) await new Promise((r) => setTimeout(r, 100));
          assert.ok(fs.existsSync(`${report}.pressed`), `the button was never pressed: ${await trail()}`);
          await page.locator('.tool', { hasText: 'Click the button “Press me”' }).first().waitFor();
          step('a button chosen by name from the list of the window\'s controls is pressed, with no position from the model');
        }
      } finally {
        target.kill();
      }
    }
  }

  if (process.platform === 'win32') {
    // The situation a user is in: a real app (Notepad) is open, they ask Hover to type,
    // and click Allow in Hover, which leaves the keyboard in Hover's own window.
    const notepad = { kill() {} };
    const ps = (script) =>
      new Promise((resolve) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64')]);
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('close', () => resolve(out.trim()));
      });
    // Reads the text in Notepad's edit box straight from the control.
    const readNotepad = () =>
      ps(`Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class Np {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, StringBuilder l);
  static string Read(IntPtr h) { var s = new StringBuilder(4096); SendMessage(h, 0x000D, (IntPtr)4096, s); return s.ToString(); }
  public static string Text(IntPtr top) {
    foreach (var cls in new[] { "Edit", "RichEditD2DPT", "RichEdit50W" }) {
      IntPtr e = FindWindowEx(top, IntPtr.Zero, cls, null);
      if (e == IntPtr.Zero) { IntPtr mid = FindWindowEx(top, IntPtr.Zero, "NotepadTextBox", null); if (mid != IntPtr.Zero) e = FindWindowEx(mid, IntPtr.Zero, cls, null); }
      if (e != IntPtr.Zero) return Read(e);
    }
    return "<no edit control found>";
  }
}
"@
$p = Get-Process notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Out.Write([Np]::Text($p.MainWindowHandle)) }`);
    // A second, always-on-top window from another program: the keyboard must not end up there.
    const decoyScript = path.join(tmp, 'decoy.ps1');
    fs.writeFileSync(
      decoyScript,
      `Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = 'decoy'; $f.StartPosition = 'Manual'; $f.TopMost = $true
$f.Location = New-Object System.Drawing.Point(700, 60); $f.Size = New-Object System.Drawing.Size(300, 200)
$t = New-Object System.Windows.Forms.TextBox
$t.Multiline = $true; $t.Dock = 'Fill'
$f.Controls.Add($t)
[System.Windows.Forms.Application]::Run($f)
`,
    );
    const decoy = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', decoyScript], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 3000));
    const notepad2 = spawn('notepad.exe', [], { stdio: 'ignore' });
    try {
      await new Promise((r) => setTimeout(r, 4000));
      // Notepad is the app "the user was working in". A program started from a background
      // process is not always brought to the front, so ask for it and record what happened.
      const frontApp = () =>
        ps(`Add-Type -Namespace W -Name F -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);'
$p = 0; [void][W.F]::GetWindowThreadProcessId([W.F]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`);
      for (let i = 0; i < 5 && !/notepad/i.test(await frontApp()); i++) {
        await ps("$w = New-Object -ComObject WScript.Shell; $w.SendKeys('%'); [void]$w.AppActivate((Get-Process notepad | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).Id)");
        await new Promise((r) => setTimeout(r, 700));
      }
      console.log(`front app before Hover takes the keyboard: ${JSON.stringify(await frontApp())}`);
      // Give Hover the keyboard for real, as when the user clicks into it to type a request.
      const focused = await app.evaluate(async ({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html'));
        w.show();
        w.focus();
        await new Promise((r) => setTimeout(r, 500));
        return w.isFocused();
      });
      console.log(`hover holds the keyboard before the request: ${focused}`);
      await page.click('[aria-label="New chat"]');
      const text = 'Hover typed this: caf\u00e9 + (100%) {ok} ^~';
      await send(`just type ${text}`);
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow")');
      await lastAssistant()
        .filter({ hasText: /Keystrokes were sent to the window titled ".*"\.|Failed:/ })
        .waitFor({ timeout: 30_000 })
        .catch(async (err) => {
          await shot('3b-notepad-failed');
          console.error('chat:', await page.locator('.msg, .tool').allInnerTexts());
          console.error('windows:', await ps("Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + ' = ' + $_.MainWindowTitle }"));
          console.error('notepad:', JSON.stringify(await readNotepad()));
          throw err;
        });
      await shot('3b-notepad');
      const reply = await lastAssistant().innerText();
      assert.match(reply, /Keystrokes were sent to the window titled ".*Notepad/, `typing should reach Notepad, got: ${reply}`);
      let content = '';
      for (let i = 0; i < 10 && !content.includes(text); i++) content = await readNotepad();
      assert.ok(content.includes(text), `Notepad should contain the typed text, it contains: ${JSON.stringify(content)}`);
      const after = await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html'));
        return { focusable: w.isFocusable(), focused: w.isFocused() };
      });
      assert.equal(after.focusable, true, 'Hover accepts the keyboard again once the actions are over');
      const front = await frontApp();
      console.log(`after the actions: front app is ${JSON.stringify(front)}, Hover reports focused=${after.focused}`);
      assert.match(String(front), /notepad/i, 'the keyboard stayed in Notepad');
      step(`typing lands in real Notepad, not in Hover or another on-top window (Hover had the keyboard: ${focused})`);

      // Long text is pasted in one go, and what the user had on the clipboard is put back afterwards.
      const pasteText = `${'Pasted text check, '.repeat(40)}end.`;
      await app.evaluate(({ clipboard }) => clipboard.writeText('what the user had copied'));
      await page.click('[aria-label="New chat"]');
      const pasteBegan = Date.now();
      await send(`just type ${pasteText}`);
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow")');
      await lastAssistant().filter({ hasText: /Pasted in one go|Keystrokes were sent|Failed:/ }).waitFor({ timeout: 120_000 });
      const pasteReply = await lastAssistant().innerText();
      const pasteMs = Date.now() - pasteBegan;
      assert.match(pasteReply, /Pasted in one go into the window titled ".*Notepad/, `long text should be pasted into Notepad, got: ${pasteReply}`);
      let pasteContent = '';
      for (let i = 0; i < 10 && !pasteContent.includes(pasteText); i++) pasteContent = await readNotepad();
      assert.ok(pasteContent.includes(pasteText), `Notepad should contain all ${pasteText.length} pasted characters, it has ${pasteContent.length}: ${JSON.stringify(pasteContent.slice(-80))}`);
      const clipAfter = await app.evaluate(({ clipboard }) => clipboard.readText());
      assert.equal(clipAfter, 'what the user had copied', 'the clipboard is put back after the paste');
      step(`long text (${pasteText.length} characters) is pasted into Notepad in ${(pasteMs / 1000).toFixed(1)} s and the clipboard is put back`);

      // The steps below are about typing key by key, so pasting is switched off for them.
      await app.evaluate(() => void (process.env.HOVER_E2E_NO_PASTE = '1'));
      // Long text takes longer to type than the helper's usual answer time (15 s). It must still finish,
      // and the helper must stay in step with Hover afterwards (a late answer once shifted every later one).
      const long = `${'Long text check, '.repeat(75)}done.`;
      const longBegan = Date.now();
      // A new chat, so the reply waited for below is this request's and not the one before.
      await page.click('[aria-label="New chat"]');
      await send(`just type ${long}`);
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow")');
      await lastAssistant()
        .filter({ hasText: /Keystrokes were sent to the window titled ".*"\.|Failed:/ })
        .waitFor({ timeout: 120_000 });
      const longReply = await lastAssistant().innerText();
      assert.match(longReply, /Keystrokes were sent to the window titled ".*Notepad/, `long typing should finish, got: ${longReply}`);
      let longContent = '';
      for (let i = 0; i < 10 && !longContent.includes(long); i++) longContent = await readNotepad();
      assert.ok(longContent.includes(long), `Notepad should contain all ${long.length} typed characters, it has ${longContent.length}: ${JSON.stringify(longContent.slice(-80))}`);
      step(`long typing (${long.length} characters) finishes and lands in Notepad in ${Math.round((Date.now() - longBegan) / 1000)} s`);

      // A job that runs past its time: the helper is started afresh, and the next action works and lands where it should.
      await app.evaluate(() => void (process.env.HOVER_E2E_TYPE_TIMEOUT_MS = '1500'));
      await page.click('[aria-label="New chat"]');
      await send(`just type ${'Cut short, '.repeat(60)}`);
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow")');
      await lastAssistant().filter({ hasText: /Keystrokes were sent to the window titled ".*"\.|Failed:/ }).waitFor({ timeout: 60_000 });
      const cut = await lastAssistant().innerText();
      assert.match(cut, /did not answer/, `typing past its time limit should be reported, got: ${cut}`);
      await app.evaluate(() => void delete process.env.HOVER_E2E_TYPE_TIMEOUT_MS);
      await page.click('[aria-label="New chat"]');
      const afterText = 'Typed after the helper restarted.';
      await send(`just type ${afterText}`);
      await page.locator('.tool.pending').waitFor();
      await page.click('.approve .btn:has-text("Allow")');
      await lastAssistant().filter({ hasText: /Keystrokes were sent to the window titled ".*"\.|Failed:/ }).waitFor({ timeout: 120_000 });
      const again = await lastAssistant().innerText();
      assert.match(again, /Keystrokes were sent to the window titled ".*Notepad/, `typing after the restart should reach Notepad, got: ${again}`);
      let afterContent = '';
      for (let i = 0; i < 10 && !afterContent.includes(afterText); i++) afterContent = await readNotepad();
      assert.ok(afterContent.includes(afterText), 'the text typed after the restart is in Notepad');
      step('after a job runs past its time, the helper starts afresh and the next typing lands in Notepad');
      await app.evaluate(() => void delete process.env.HOVER_E2E_NO_PASTE);

      // The self-test: every job is asked and checked, and one report is saved in Downloads with no message text in it.
      await page.evaluate(() => window.hover.updateSettings({ screenAccess: true, actionsEnabled: true }));
      // The previous request may still be finishing its turn: the self-test only starts once Hover is free.
      let selfTest = { ok: false, message: 'not started' };
      for (let i = 0; i < 20; i++) {
        selfTest = await page.evaluate(() => window.hover.runSelfTest());
        if (selfTest.ok || !/busy/.test(selfTest.message)) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      assert.ok(selfTest.ok, `the self-test should run: ${selfTest.message}`);
      const downloads = await app.evaluate(({ app: electronApp }) => electronApp.getPath('downloads'));
      const reportText = fs.readFileSync(path.join(downloads, selfTest.file), 'utf8');
      fs.rmSync(path.join(downloads, selfTest.file), { force: true });
      assert.match(reportText, /^Hover self-test report\nResult: 1 of 5 jobs passed/, `the report starts with the result: ${reportText.slice(0, 200)}`);
      assert.match(reportText, /PASS {2}Work out a sum in Calculator/);
      assert.doesNotMatch(reportText, /HoverTest-|The result is|Open Calculator/, 'the report holds no requests or replies');
      await lastAssistant().filter({ hasText: 'Self-test finished: 1 of 5 jobs passed' }).waitFor();
      step('the self-test runs its five jobs, checks each, and saves one report in Downloads');

      // Test mode: with the PC idle, the self-test runs by itself and the report goes to the chosen folder.
      const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-test-mode-'));
      await page.evaluate((folder) => window.hover.updateSettings({ testMode: true, testReportFolder: folder }), reportDir);
      await app.evaluate(() => void (process.env.HOVER_E2E_IDLE_S = '900'));
      await waitFor(() => fs.readdirSync(reportDir).some((f) => /^hover-self-test-.*\.txt$/.test(f)), 'test mode to save a report', 90_000);
      await app.evaluate(() => void delete process.env.HOVER_E2E_IDLE_S);
      await page.evaluate(() => window.hover.updateSettings({ testMode: false }));
      const modeReport = fs.readFileSync(path.join(reportDir, fs.readdirSync(reportDir).find((f) => f.endsWith('.txt'))), 'utf8');
      assert.match(modeReport, /^Hover self-test report\nResult: 1 of 5 jobs passed/);
      await lastAssistant().filter({ hasText: 'Test mode: self-test finished: 1 of 5 jobs passed' }).waitFor();
      fs.rmSync(reportDir, { recursive: true, force: true });
      step('test mode runs the self-test by itself when the PC is idle, and saves the report in the chosen folder');
    } finally {
      notepad.kill();
      notepad2.kill();
      decoy.kill();
      await ps('Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force');
    }
  }

  await page.click('#settings-btn');
  await page.locator('[data-provider="anthropic"]').waitFor();
  assert.match(await page.locator('[data-provider="anthropic"]').innerText(), /API key/);
  await page.locator('.card:has-text("Controlling apps"), .card:has-text("Accessibility")').first().waitFor();
  await shot('4-settings');
  step('settings show providers and permissions');

  // Custom instructions are saved as typed and reach the model with the next request.
  await page.fill('#instructions', 'Always answer in one word.');
  await waitFor(async () => (await page.evaluate(() => window.hover.getState())).settings.instructions === 'Always answer in one word.', 'the instructions to be saved');
  assert.equal(await page.inputValue('#instructions'), 'Always answer in one word.', 'typing is not interrupted by saving');
  await page.evaluate(() => window.hover.updateSettings({ instructions: 'x'.repeat(5000) }));
  assert.equal((await page.evaluate(() => window.hover.getState())).settings.instructions.length, 2000, 'instructions are cut at 2000 characters');
  await page.evaluate(() => window.hover.updateSettings({ instructions: '' }));
  await page.selectOption('#action-speed', 'deliberate');
  await waitFor(async () => (await page.evaluate(() => window.hover.getState())).settings.actionSpeed === 'deliberate', 'the action speed to be saved');
  await page.evaluate(() => window.hover.updateSettings({ actionSpeed: 'warp' }));
  assert.equal((await page.evaluate(() => window.hover.getState())).settings.actionSpeed, 'deliberate', 'an unknown speed is not saved');
  await page.evaluate(() => window.hover.updateSettings({ actionSpeed: 'balanced' }));
  step('custom instructions are saved as typed and kept to 2000 characters, and the action speed can be chosen');

  // A newer release is "found" (the test names it; nothing is fetched): the notice shows, and can be switched off.
  assert.equal(await page.locator('#update-link').count(), 0);
  await app.evaluate(() => void (process.env.HOVER_E2E_LATEST = 'v99.0.0'));
  await page.uncheck('#check-updates');
  await page.check('#check-updates');
  assert.match(await page.locator('#update-link').innerText(), /99\.0\.0 is available/);
  await page.uncheck('#check-updates');
  await page.locator('#update-link').waitFor({ state: 'detached' });
  await app.evaluate(() => void delete process.env.HOVER_E2E_LATEST);
  await page.check('#check-updates');
  step('a newer release is announced, and the check can be switched off');

  // The diagnostics log is off until asked for; once on, it records what ran but not what was said or typed.
  const logFile = path.join(tmp, 'data', 'logs', 'hover-diagnostics.log');
  assert.ok(!fs.existsSync(logFile), 'no log is written while the setting is off');
  await page.check('#diagnostics');
  await waitFor(() => fs.existsSync(logFile), 'the diagnostics log to start');
  await page.keyboard.press('Escape');
  await page.fill('#input', 'a private sentence that must not be logged');
  await page.keyboard.press('Enter');
  await page.locator('.msg.assistant').last().waitFor();
  await page.waitForFunction(() => !document.querySelector('#thinking'));
  const logged = fs.readFileSync(logFile, 'utf8');
  assert.match(logged, / start version="/);
  assert.match(logged, / turn-start model="/);
  assert.match(logged, / turn-end/);
  assert.ok(!/private sentence/.test(logged), 'the log must not contain the message');
  await page.click('#settings-btn');
  await page.uncheck('#diagnostics');
  step('the diagnostics log is opt-in and records events, not messages');

  // A quick model takes the request first and passes harder work to the main model.
  await page.selectOption('#quick-model', 'fake-quick');
  await page.keyboard.press('Escape');
  await send('what is this');
  await lastAssistant().filter({ hasText: 'Model: fake-quick.' }).waitFor();
  await send('think hard about this');
  await page.locator('.tool', { hasText: 'Passed to fake-1' }).waitFor();
  await lastAssistant().filter({ hasText: 'Answered by fake-1 after a hand-over.' }).waitFor();
  await page.click('#settings-btn');
  await page.selectOption('#quick-model', '');
  step('a quick model answers a simple request itself and passes a harder one to the main model');

  // A model on the user's own server (Ollama, LM Studio, OpenRouter...): connected by its address, with no key.
  {
    const asked = [];
    const local = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        asked.push({ url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
        if (req.url === '/v1/models') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'tiny-local' }] }));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const piece of ['Hello from ', 'your own server.']) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise((r) => local.listen(0, '127.0.0.1', r));
    try {
      const before = (await page.evaluate(() => window.hover.getState())).settings;
      // One-tap choices fill in the address; OpenRouter is refused without a key before anything is sent.
      await page.click('[data-preset="lmstudio"]');
      assert.equal(await page.inputValue('#custom-url'), 'http://localhost:1234/v1');
      await page.click('[data-preset="openrouter"]');
      assert.equal(await page.inputValue('#custom-url'), 'https://openrouter.ai/api/v1');
      await page.locator('#custom-about', { hasText: 'OpenRouter' }).waitFor();
      await page.locator('#custom-key-link').waitFor();
      await page.click('#custom-save');
      await page.locator('[data-provider="custom"] .msg-line.err', { hasText: 'OpenRouter needs a key' }).waitFor();
      assert.equal((await page.evaluate(() => window.hover.getState())).settings.customUrl, '', 'nothing is saved when the key is missing');
      step('OpenRouter and LM Studio can be picked with one tap, and OpenRouter asks for a key');
      await page.fill('#custom-url', 'ftp://nowhere');
      await page.click('#custom-save');
      await page.locator('[data-provider="custom"] .msg-line.err', { hasText: 'starting with http' }).waitFor();
      await page.fill('#custom-url', `http://127.0.0.1:${local.address().port}/v1/`);
      await page.click('#custom-save');
      await page.locator('[data-provider="custom"] .badge', { hasText: 'Connected' }).waitFor();
      await page.evaluate(() => window.hover.updateSettings({ model: { provider: 'custom', id: 'tiny-local' }, quickModel: null, screenAccess: false, actionsEnabled: false }));
      await page.keyboard.press('Escape');
      await page.click('[aria-label="New chat"]');
      await send('hello from the test');
      await lastAssistant().filter({ hasText: 'Hello from your own server.' }).waitFor({ timeout: 30_000 });
      const chat = asked.find((a) => a.url === '/v1/chat/completions');
      assert.ok(chat, `the chat request reached the server: ${JSON.stringify(asked.map((a) => a.url))}`);
      assert.equal(chat.auth, undefined, 'no key is sent when none was given');
      assert.equal(chat.body.model, 'tiny-local');
      assert.equal(chat.body.messages.at(-1).content, 'hello from the test');
      await page.evaluate((s) => window.hover.updateSettings({ model: s.model, screenAccess: s.screenAccess, actionsEnabled: s.actionsEnabled }), before);
      await page.click('#settings-btn');
      await page.click('[data-provider="custom"] .btn.danger');
      await page.locator('[data-provider="custom"] .badge.off').waitFor();
      assert.equal((await page.evaluate(() => window.hover.getState())).settings.customUrl, '');
      step('a model on your own server is connected by its address without a key, answers a message, and can be disconnected');
    } finally {
      local.close();
    }
  }

  // A model for this computer: Hover has Ollama download it, shows progress, connects to it and selects it.
  {
    const before = (await page.evaluate(() => window.hover.getState())).settings;
    await page.locator('#local-get').waitFor();
    assert.equal(await page.locator('#local-go').count(), 0, 'without Ollama running there is nothing to download with');
    // Hover fetches Ollama's installer itself, with progress. (Here it comes from a stand-in and is never run.)
    await page.click('#local-install');
    await page.locator('#local-status', { hasText: 'Downloading Ollama' }).filter({ hasText: '(50%)' }).waitFor();
    ollama.release();
    await page.locator('#local-note.ok', { hasText: 'Downloaded.' }).waitFor();
    const fetched = path.join(os.tmpdir(), 'hover-ollama', 'OllamaSetup.exe');
    assert.equal(fs.statSync(fetched).size, 4000, 'the whole installer was saved');
    assert.ok(!fs.existsSync(`${fetched}.part`));
    fs.rmSync(fetched);
    step('Ollama’s installer is downloaded with progress when the user asks for it');
    ollama.on = true;
    await page.click('#local-recheck');
    await page.locator('#local-go').waitFor();
    const info = await page.evaluate(() => window.hover.localModels());
    assert.equal(await page.inputValue('#local-choice'), info.suggested, 'the model that suits this computer is preselected');
    // A name Ollama does not know: its own explanation is shown and nothing changes.
    await page.selectOption('#local-choice', '');
    await page.fill('#local-name', 'no-such-model');
    await page.click('#local-go');
    await page.locator('#local-note.err', { hasText: 'does not exist' }).waitFor();
    assert.equal((await page.evaluate(() => window.hover.getState())).settings.customUrl, '');
    await page.selectOption('#local-choice', 'qwen3-vl:2b');
    await page.click('#local-go');
    await page.locator('#local-status', { hasText: '1.0 GB of 2.0 GB (50%)' }).waitFor();
    assert.equal(await page.locator('#local-progress').evaluate((el) => el.value), 50);
    assert.equal((await page.evaluate(() => window.hover.getState())).settings.customUrl, '', 'nothing is connected until the download is complete');
    ollama.release();
    await page.locator('#local-note.ok', { hasText: 'qwen3-vl:2b is ready and selected.' }).waitFor();
    const after = (await page.evaluate(() => window.hover.getState())).settings;
    assert.deepEqual(after.model, { provider: 'custom', id: 'qwen3-vl:2b' });
    assert.match(after.customUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    await page.locator('[data-provider="custom"] .badge:not(.off)').waitFor();
    await page.keyboard.press('Escape');
    await page.click('[aria-label="New chat"]');
    await send('hello local model');
    await lastAssistant().filter({ hasText: 'Hello from this computer.' }).waitFor({ timeout: 30_000 });
    await page.evaluate((s) => window.hover.updateSettings({ model: s.model }), before);
    await page.click('#settings-btn');
    await page.click('[data-provider="custom"] .btn.danger');
    await page.locator('[data-provider="custom"] .badge.off').waitFor();
    ollama.on = false;
    step('a local model is downloaded with progress, connected and selected in one step, and then answers');
  }

  // Dry run: the step is listed, nothing is asked and nothing is done.
  await page.keyboard.press('Escape');
  await page.click('[aria-label="New chat"]');
  await page.evaluate(() => window.hover.updateSettings({ actionsEnabled: true }));
  await page.click('#settings-btn');
  await page.check('#dry-run');
  await page.keyboard.press('Escape');
  await page.locator('#dry-run-note').waitFor();
  await send('just type this must not be typed');
  await lastAssistant().filter({ hasText: /NOT performed|Keystrokes were sent|Failed:/ }).waitFor({ timeout: 30_000 });
  assert.match(await lastAssistant().innerText(), /NOT performed/, 'a dry run tells the model nothing was done');
  assert.equal(await page.locator('.approve').count(), 0, 'a dry run asks for no approval');
  assert.match(await page.locator('.tool').last().innerText(), /Dry run: not done/);
  await page.click('#settings-btn');
  await page.uncheck('#dry-run');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#dry-run-note').count(), 0);
  step('a dry run lists the step, asks for nothing and does nothing');

  // Heard through the microphone but not meant for Hover: the stand-in model lets it pass, and nothing is left of it.
  await page.click('[aria-label="New chat"]');
  await page.evaluate(() => window.hover.send('did you see the game last night', true));
  await waitFor(async () => !(await page.evaluate(() => window.hover.getState())).busy, 'the heard words to be judged');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await page.locator('.msg.user').count(), 0, 'words not meant for Hover leave nothing in the chat');
  assert.deepEqual((await page.evaluate(() => window.hover.getState())).transcript, []);
  // The same words typed are a message like any other.
  await send('did you see the game last night');
  await page.locator('.msg.user', { hasText: 'did you see the game last night' }).waitFor();
  await waitFor(async () => !(await page.evaluate(() => window.hover.getState())).busy, 'the typed message to be answered');
  step('words heard that are not meant for Hover leave no trace, while the same words typed are a message');

  // A saved request goes into the message box, and runs only when the user sends it.
  await page.click('#settings-btn');
  await page.fill('#saved-name', 'Morning report');
  await page.fill('#saved-text', 'open my report and summarise it');
  await page.click('#saved-add');
  await page.locator('.saved-row', { hasText: 'Morning report' }).waitFor();
  await page.click('[data-use="0"]');
  assert.equal(await page.inputValue('#input'), 'open my report and summarise it');
  await page.fill('#input', '');
  await page.click('#settings-btn');
  await page.click('[data-forget="0"]');
  await waitFor(async () => (await page.evaluate(() => window.hover.getState())).settings.saved.length === 0, 'the saved request to be deleted');
  step('a request can be saved, put back in the message box, and deleted');

  await page.keyboard.press('Escape');
  await page.click('[aria-label="New chat"]');
  await page.waitForSelector('.empty');
  step('new chat clears the conversation');

  // The compact bar: a small strip centred at the top of the screen that grows only to show a reply.
  const geometry = () =>
    app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html'));
      return { win: w.getBounds(), area: screen.getDisplayMatching(w.getBounds()).workArea };
    });
  const panel = await geometry();
  assert.equal(await page.locator('#guide').count(), 0, 'the getting-started steps end with the first message');
  await page.click('#compact-btn');
  await page.waitForSelector('#app.bar');
  await waitFor(async () => (await geometry()).win.height < 80, 'the window to shrink to the bar');
  const bar = await geometry();
  assert.ok(bar.win.y - bar.area.y <= 10, `the bar sits at the top of the screen, got y=${bar.win.y}`);
  assert.ok(Math.abs(bar.win.x + bar.win.width / 2 - (bar.area.x + bar.area.width / 2)) <= 2, 'the bar is centred');
  assert.equal(await page.locator('.card-wrap').count(), 0, 'nothing is shown under the bar until there is a reply');
  // A few pixels over at fractional display scaling, where Windows rounds window sizes.
  assert.ok(bar.win.width <= 366, `the bar is narrow, got ${bar.win.width}`);
  await shot('7-bar');
  // Live, New chat, Settings and the full window are one click away, under More.
  await page.click('#more-btn');
  await page.waitForSelector('#bar-more');
  await waitFor(async () => (await geometry()).win.height > bar.win.height + 20, 'the window to grow for the More menu');
  assert.deepEqual(await page.locator('#bar-more button').allInnerTexts(), ['Go Live', 'New chat', 'Settings', 'Full window', 'Record screen', ...(process.platform === 'win32' ? ['Run demo', 'Self-test'] : [])]);
  await page.click('#more-btn');
  await waitFor(async () => Math.abs((await geometry()).win.height - bar.win.height) <= 2, 'the window to shrink after the More menu closes');

  // Recording the screen for a demo: a WebM video of the display, saved in Downloads.
  await page.click('#more-btn');
  await page.click('#bar-record');
  await page.locator('#recording-note').waitFor();
  await page.waitForTimeout(2000);
  await page.click('#more-btn');
  await page.click('#bar-record');
  await page.locator('#self-test-note', { hasText: /The recording is in Downloads as hover-demo-.*\.webm/ }).waitFor({ timeout: 30_000 });
  const videoName = /hover-demo-[^ ]*\.webm/.exec(await page.locator('#self-test-note').innerText())[0];
  const videoPath = path.join(await app.evaluate(({ app: electronApp }) => electronApp.getPath('downloads')), videoName);
  const video = fs.readFileSync(videoPath);
  fs.rmSync(videoPath, { force: true });
  assert.equal(video.readUInt32BE(0), 0x1a45dfa3, 'the recording is a WebM file');
  assert.ok(video.length > 2000, `the recording holds video, got ${video.length} bytes`);
  step(`a screen recording is saved in Downloads as a WebM video (${Math.round(video.length / 1024)} KB for 2 s)`);
  if (process.platform === 'win32') {
    // The built-in demo: recorded from start to finish, and the recording stops by itself when Hover has finished.
    await page.evaluate(() => window.hover.updateSettings({ screenAccess: true, actionsEnabled: true }));
    await page.click('#more-btn');
    await page.click('#bar-demo');
    await page.locator('#recording-note').waitFor();
    // Each action still asks first: allow the rest of this chat, as a user recording a demo would.
    await page.locator('.tool.pending').waitFor({ timeout: 30_000 });
    await page.click('.approve .btn:has-text("Allow all in this chat")');
    await page.waitForFunction((before) => {
      const note = document.querySelector('#self-test-note')?.textContent ?? '';
      return /The recording is in Downloads as hover-demo-.*\.webm/.test(note) && !note.includes(before);
    }, videoName, { timeout: 60_000 });
    const demoName = /hover-demo-[^ ]*\.webm/.exec(await page.locator('#self-test-note').innerText())[0];
    const demoPath = path.join(await app.evaluate(({ app: electronApp }) => electronApp.getPath('downloads')), demoName);
    const demoVideo = fs.readFileSync(demoPath);
    fs.rmSync(demoPath, { force: true });
    assert.equal(demoVideo.readUInt32BE(0), 0x1a45dfa3, 'the demo recording is a WebM file');
    assert.ok(await page.locator('.msg.user', { hasText: 'Pasta night' }).count() > 0, 'the demo request was sent');
    // The demo opens Notepad, starts a new note and types the list there, in one go.
    const demoTools = await page.locator('.tool').allInnerTexts();
    assert.ok(demoTools.some((t) => /Open app/i.test(t) && /Done/.test(t)), `Notepad was opened: ${JSON.stringify(demoTools)}`);
    assert.ok(demoTools.some((t) => /^Type/m.test(t) && /Notepad/.test(t)), `the list was typed into Notepad: ${JSON.stringify(demoTools)}`);
    spawn('powershell', ['-NoProfile', '-Command', 'Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force'], { stdio: 'ignore' });
    step(`the demo opens Notepad and types the list there while it is recorded, and the recording is saved by itself (${Math.round(demoVideo.length / 1024)} KB)`);
    await page.fill('#input', '');
    // Back to an empty chat for the checks below, through the More menu.
    await page.click('#more-btn');
    await page.click('#bar-new');
    await page.waitForFunction(() => document.querySelectorAll('.msg').length === 0);
  }
  await send('hello bar');
  await lastAssistant().filter({ hasText: 'hello bar' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('#thinking'));
  await waitFor(async () => (await geometry()).win.height > bar.win.height + 30, 'the window to grow for the reply');
  const withReply = await geometry();
  assert.ok(withReply.win.height < 300, `a short reply needs a small window, got ${withReply.win.height}`);
  assert.ok(Math.abs(withReply.win.y - bar.win.y) <= 1, 'the bar stays where it is while it grows');
  await shot('8-bar-reply');
  await page.click('#card-close');
  await waitFor(async () => Math.abs((await geometry()).win.height - bar.win.height) <= 2, 'the window to shrink again');
  await page.click('#expand-btn');
  await page.waitForSelector('#app:not(.bar)');
  // Within a few pixels: at fractional display scaling Windows rounds window sizes (444 and 441 have both been seen for 440).
  await waitFor(async () => Math.abs((await geometry()).win.width - panel.win.width) <= 6, 'the full panel to come back').catch(async (err) => {
    throw new Error(`${err.message}: panel was ${JSON.stringify(panel.win)}, bar ${JSON.stringify(bar.win)}, now ${JSON.stringify((await geometry()).win)}, work area ${JSON.stringify(panel.area)}`);
  });
  assert.equal(await page.locator('.msg.user').count(), 1, 'the conversation is still there in the full window');
  await page.click('[aria-label="New chat"]');
  await page.waitForSelector('.empty');
  step(`the compact bar sits at the top centre (${bar.win.width}x${bar.win.height}), grows to ${withReply.win.height}px for a reply and opens the full window`);

  // Voice: the recording is heard, turned into text on-device and sent as a message.
  // Words should appear where the user would type while the recording is still playing.
  await page.evaluate(() => {
    window.__heard = [];
    setInterval(() => {
      const text = document.getElementById('input')?.placeholder ?? '';
      if (/^“/.test(text) && window.__heard.at(-1) !== text) window.__heard.push(text);
    }, 30);
  });
  await page.click('#toggle-listen');
  await page
    .locator('.msg.user', { hasText: /fellow America/i })
    .waitFor({ timeout: 90_000 })
    .catch(async (err) => {
      console.error('voice state:', await page.getAttribute('#toggle-listen', 'data-voice'), '| note:', await page.textContent('#voice-note'), '| messages:', await page.locator('.msg').allTextContents());
      throw err;
    });
  const sentAt = Date.now();
  await page.locator('.msg.assistant').first().waitFor();
  await shot('5-voice');
  await page.click('#toggle-listen');
  await page.waitForSelector('#toggle-listen[aria-pressed="false"]');
  const heard = await page.evaluate(() => window.__heard);
  assert.ok(heard.length >= 1, `words should show while speaking, saw: ${JSON.stringify(heard)}`);
  assert.ok(drafts.some((d) => /fellow America/i.test(d)), `the model should get a head start at the pause, drafts: ${JSON.stringify(drafts)}`);
  step(`listening shows words as they are spoken (${heard.length} updates, first ${heard[0]}), plans at the pause (${sentAt - draftAt} ms before the message is sent) and sends the message`);

  // Live mode: microphone and real screen frames stream out; text and tool calls come back.
  await page.click('#toggle-live');
  await waitFor(() => liveSeen.setup && liveSeen.audio >= 3 && liveSeen.frames.length >= 1, 'live audio and a screen frame');
  assert.equal(liveSeen.frames[0].mimeType, 'image/jpeg');
  const jpeg = Buffer.from(liveSeen.frames[0].data, 'base64');
  assert.ok(jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg.length > 2000, 'the frame is a real JPEG of the screen');
  assert.ok(liveSeen.setup.tools[0].functionDeclarations.some((f) => f.name === 'wait'));
  await page.waitForSelector('#toggle-live[aria-pressed="true"]');
  liveSocket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'can you hear me' } } }));
  liveSocket.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(4800).toString('base64') } }] } } }));
  liveSocket.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'Loud and clear.' } } }));
  liveSocket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
  await page.locator('.msg.user', { hasText: 'can you hear me' }).waitFor();
  await page.locator('.msg.assistant', { hasText: 'Loud and clear.' }).waitFor();
  liveSocket.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'fc1', name: 'wait', args: { seconds: 0.2 } }] } }));
  await waitFor(() => liveSeen.toolResponses.length === 1, 'tool response');
  assert.equal(liveSeen.toolResponses[0].functionResponses[0].response.output, 'Done.');
  await shot('6-live');
  await page.click('#toggle-live');
  await page.waitForSelector('#toggle-live[aria-pressed="false"]');
  await waitFor(() => liveSeen.closed, 'live connection to close');
  const audioAfterStop = liveSeen.audio;
  await page.waitForTimeout(500);
  assert.equal(liveSeen.audio, audioAfterStop, 'nothing is streamed after live is turned off');
  step('live mode streams microphone and screen, shows the reply, runs a tool and stops cleanly');

  if (process.platform === 'win32' && !process.env.HOVER_E2E_ELECTRON_CAPTURE) {
    await waitFor(() => shotChecks.length > 0, 'the screenshot comparison');
    const m = /quick=(\d+) electron=(\d+) diff=([\d.]+)/.exec(shotChecks[0]);
    assert.ok(m, `the screenshot comparison ran: ${shotChecks[0]}`);
    // Mean difference in grey levels (0-255) over the area of Hover's window: near zero when it is left out.
    assert.ok(Number(m[3]) < 12, `the quick screenshot must leave Hover's window out like Electron's does (${shotChecks[0]})`);
    step(`quick screenshots leave Hover's window out and take ${m[1]} ms (Electron: ${m[2]} ms)`);
    if (Number(process.env.HOVER_E2E_SLOW_ELECTRON_MS) > 0) {
      const looks = [...(timings.look ?? []), ...(timings.glance ?? [])];
      const quickOnes = looks.filter((ms) => ms < Number(process.env.HOVER_E2E_SLOW_ELECTRON_MS));
      // After the first slow one, Hover should have switched to the quick way for nearly every screenshot.
      assert.ok(looks.length > 0 && quickOnes.length >= looks.length - 2, `with slow Electron screenshots Hover switches to the quick way (${looks.join(', ')})`);
      step(`with slow Electron screenshots Hover switched to the quick way: ${quickOnes.length} of ${looks.length} were quick`);
    }
  }
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
  if (Object.keys(focusResults).length) console.log(`keyboard hand-backs: ${JSON.stringify(focusResults)}`);
  for (const [what, list] of Object.entries(timings)) {
    console.log(`timing ${what}: ${list.length} times, median ${median(list)} ms, total ${list.reduce((a, b) => a + b, 0)} ms (${list.join(', ')})`);
  }
  await app.close().catch(() => undefined);
  liveHttp.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
