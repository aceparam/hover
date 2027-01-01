import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MarkOverlay } from './marks';
import { CompatibleProvider, cleanServerUrl } from './providers/compatible';
import { downloadFile, installerFor, ollamaApp, runInstaller, signedBy, SIGNER } from './ollamaInstall';
import { spawn } from 'node:child_process';
import { cleanModelName, LOCAL_SUGGESTIONS, localStatus, modelAbilities, OLLAMA_DOWNLOAD, OLLAMA_URL, pullModel, suggestFor } from './localModels';
import { DoublePress } from './escStop';
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, powerMonitor, safeStorage, screen, shell, systemPreferences, Tray } from 'electron';
import { PROVIDERS, type ApprovalDecision, type AppState, type ChatEvent, type PermissionStatus, type ProviderId, type Settings } from '../shared/types';
import { inputControlStatus, listElements, onFocusResult, perform, releaseKeyboard, shutDown, warmUp, type InputAction } from './actions/drivers';
import { Agent, type ScreenTarget } from './agent';
import { OAuthError, OpenAIOAuth, signedOut } from './auth/openai-oauth';
import { barBounds, BAR_MIN_HEIGHT } from './bar';
import { captureLiveFrame, captureScreen, captureSpeeds, compareCaptures, glanceScreen, seedCaptureSpeeds } from './capture';
import { DEMO_REQUEST, errorKind, formatReport, prepareFolder, SelfTestRecorder, testModeDue, type TestModeState, windowsJobs } from './selftest';
import { LiveSession } from './live';
import { FakeProvider } from './providers/fake';
import { ProviderRegistry } from './providers';
import { UserFacingError } from './providers/types';
import { Diagnostics } from './diagnostics';
import { Store } from './store';
import { checkForUpdate, RELEASES_PAGE, type UpdateInfo } from './update';

const E2E = !app.isPackaged && process.env.HOVER_E2E === '1';
if (E2E && process.env.HOVER_USER_DATA) app.setPath('userData', process.env.HOVER_USER_DATA);

const WIDTH = 400;
const HEIGHT = 640;
const MARGIN = 24;
const asset = (name: string) => path.join(__dirname, '..', '..', 'assets', name);
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: Store;
let registry: ProviderRegistry;
let oauth: OpenAIOAuth;
let agent: Agent;
let live: LiveSession;
const marks = new MarkOverlay((index) => agent?.removeMark(index));
/** End-to-end tests point live mode at a local stand-in for the service. */
const LIVE_TEST_URL = E2E ? process.env.HOVER_E2E_LIVE_URL : undefined;
const liveKey = (): string | undefined => (LIVE_TEST_URL ? 'test-key' : store.getApiKey('google'));
let hotkeyRegistered = false;
let quitting = false;

function isHttpUrl(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === 'https:' || p === 'http:';
  } catch {
    return false;
  }
}

function defaultPosition(): { x: number; y: number } {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  return { x: area.x + area.width - WIDTH - MARGIN, y: area.y + MARGIN };
}

type Layout = { mode: 'bar' | 'panel'; height: number };
let layout: Layout = { mode: 'panel', height: HEIGHT };

/** Gives the window the shape the page asked for. `place` also moves it to its home position on the display in use. */
function applyLayout(next: Layout, place: boolean): void {
  if (!win || win.isDestroyed()) return;
  const changed = next.mode !== layout.mode;
  layout = next;
  const here = win.getBounds();
  const area = (place ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getDisplayMatching(here)).workArea;
  if (next.mode === 'bar') {
    const home = barBounds(area, next.height, MARGIN);
    // Once the bar is up, only its height follows the content, so a bar the user dragged stays where they put it.
    win.setBounds(changed || place ? home : { x: here.x, y: here.y, width: home.width, height: home.height });
  } else if (changed || place) {
    win.setBounds({ x: area.x + area.width - WIDTH - MARGIN, y: area.y + MARGIN, width: WIDTH, height: Math.min(HEIGHT, area.height - 2 * MARGIN) });
  }
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    minWidth: 320,
    minHeight: BAR_MIN_HEIGHT,
    ...defaultPosition(),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    maximizable: false,
    // A panel floats over full-screen apps on macOS without taking over the space.
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      // Voice mode keeps listening while the window is hidden.
      backgroundThrottling: false,
    },
  });
  w.setAlwaysOnTop(true, 'floating');
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Keep Hover itself out of screenshots and screen shares (macOS and Windows).
  w.setContentProtection(true);

  // The window only ever shows the bundled UI: no navigation, no new windows.
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The only permissions Hover's own page may have: the microphone, for voice mode, and the screen
  // while the user records it from Hover's menu.
  w.webContents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    if (wc !== w.webContents) return callback(false);
    if (permission === 'display-capture') return callback(recording !== null);
    callback(permission === 'media' && types.length > 0 && types.every((t) => t === 'audio'));
  });
  w.webContents.session.setPermissionCheckHandler((wc, permission, _origin, details) => wc === w.webContents && ((permission === 'media' && (details as { mediaType?: string }).mediaType === 'audio') || ((permission as string) === 'display-capture' && recording !== null)));
  // A screen recording, only while the user has started one from Hover's menu: the display Hover is on, no audio.
  w.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    if (!recording || request.frame?.top !== w.webContents.mainFrame) return callback({});
    const display = screen.getDisplayMatching(w.getBounds());
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const source = sources.find((src) => src.display_id === String(display.id)) ?? sources[0];
        callback(source ? { video: source } : {});
      })
      .catch(() => callback({}));
  });

  w.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      w.hide();
    }
  });
  void w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (process.argv.includes('--dev')) w.webContents.openDevTools({ mode: 'detach' });
  return w;
}

function showWindow(): void {
  if (!win) return;
  // Follow the user to whichever display they are working on.
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (screen.getDisplayMatching(win.getBounds()).id !== cursorDisplay.id) applyLayout(layout, true);
  win.show();
  win.focus();
  win.webContents.send('hover:shown');
}

function toggleWindow(): void {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) win.hide();
  else showWindow();
}

function registerHotkey(accelerator: string): boolean {
  globalShortcut.unregisterAll();
  try {
    hotkeyRegistered = globalShortcut.register(accelerator, toggleWindow);
  } catch {
    hotkeyRegistered = false;
  }
  // unregisterAll also dropped the stop key: put it back if Hover is working.
  watchEscape(escapeWanted);
  return hotkeyRegistered;
}

// While Hover is acting in other apps, pressing Esc twice within a second stops it from anywhere.
// The key is only taken during that time; a single press then does not reach the app in front.
const escapePresses = new DoublePress();
let escapeWanted = false;
function watchEscape(on: boolean): void {
  escapeWanted = on;
  try {
    if (on && !globalShortcut.isRegistered('Escape')) {
      globalShortcut.register('Escape', () => {
        if (!escapePresses.press(Date.now())) return;
        diagnostics?.log('stop', { by: 'escape' });
        live?.stop();
        agent?.stop();
      });
    } else if (!on && globalShortcut.isRegistered('Escape')) {
      globalShortcut.unregister('Escape');
    }
  } catch {
    /* another app owns the key: the Stop button still works */
  }
}

/** Saves settings and tells the window, for changes made outside it (the tray menu). */
let diagnostics: Diagnostics;
let update: UpdateInfo | null = null;
const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;

function setUpdate(found: UpdateInfo | null): void {
  if (found?.version === update?.version) return;
  update = found;
  if (found) diagnostics.log('update-available', { version: found.version });
  if (win && !win.isDestroyed()) win.webContents.send('hover:update', update);
  updateTrayMenu();
}

/** Asks GitHub whether a newer release exists, unless the user has turned that off. */
async function lookForUpdate(): Promise<void> {
  if (!store.getSettings().checkForUpdates) return setUpdate(null);
  // Tests never reach the network: they name the "latest" version themselves, or skip the check.
  if (E2E) {
    const latest = process.env.HOVER_E2E_LATEST;
    if (latest) setUpdate(await checkForUpdate(app.getVersion(), async () => ({ ok: true, json: async () => ({ tag_name: latest }) })));
    return;
  }
  // Electron's own fetch, so the request follows the system's proxy settings like a browser would.
  setUpdate(await checkForUpdate(app.getVersion(), (url, init) => net.fetch(url, init)));
}

/** The first sentence of one of Hover's own messages, without anything quoted in it. */
function firstSentence(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const plain = text.replace(/[“"][^”"]*[”"]/g, '"…"').replace(/\s+/g, ' ').trim();
  const end = plain.search(/[.:](\s|$)/);
  return (end > 0 ? plain.slice(0, end + 1) : plain).slice(0, 160);
}

// ---------- demo recording ----------

/** Set while the user records the screen from Hover's menu; nothing else may start a recording. */
let recording: { startedAt: Date } | null = null;
const MAX_RECORDING_BYTES = 1024 * 1024 * 1024;

/**
 * Starts a screen recording. While it runs, Hover's own window is left in the picture (it is
 * normally kept out of captures), so the video shows what Hover did. The renderer records; the
 * main process only allows it and saves the result.
 */
function startRecording(): { ok: boolean; message?: string } {
  if (recording) return { ok: false, message: 'A recording is already running.' };
  recording = { startedAt: new Date() };
  win?.setContentProtection(false);
  // A recording shows what the user sees, marks included.
  marks.setProtected(false);
  diagnostics.log('recording', { state: 'started' });
  return { ok: true };
}

function endRecording(): void {
  recording = null;
  if (win && !win.isDestroyed()) win.setContentProtection(true);
  marks.setProtected(true);
}

/** Saves the finished recording in Downloads. Only a WebM video is accepted. */
function saveRecording(data: unknown): { ok: boolean; message: string; file?: string } {
  const started = recording?.startedAt ?? new Date();
  endRecording();
  const bytes = data instanceof ArrayBuffer ? Buffer.from(data) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null;
  // WebM files start with the EBML magic number.
  if (!bytes || bytes.length < 4 || bytes.length > MAX_RECORDING_BYTES || bytes.readUInt32BE(0) !== 0x1a45dfa3) {
    diagnostics.log('recording', { state: 'failed' });
    return { ok: false, message: 'The recording could not be saved.' };
  }
  const file = path.join(app.getPath('downloads'), `hover-demo-${started.toISOString().replace(/[:.]/g, '-')}.webm`);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  } catch {
    return { ok: false, message: 'The recording could not be saved in Downloads.' };
  }
  diagnostics.log('recording', { state: 'saved', seconds: Math.round((Date.now() - started.getTime()) / 1000), kb: Math.round(bytes.length / 1024) });
  if (!process.env.HOVER_E2E) shell.showItemInFolder(file);
  return { ok: true, file: path.basename(file), message: `The recording is in Downloads as ${path.basename(file)}.` };
}


async function runDemo(): Promise<{ ok: boolean; message?: string }> {
  const s = store.getSettings();
  if (process.platform !== 'win32') return { ok: false, message: 'The demo runs on Windows for now. Record screen works everywhere: start it, then ask Hover anything.' };
  if (agent.busy || selfTest) return { ok: false, message: 'Hover is busy. Try again when it has finished.' };
  if (!s.model) return { ok: false, message: 'Choose a model first.' };
  if (!s.screenAccess || !s.actionsEnabled) return { ok: false, message: 'Turn on Screen and Act first: the demo has Hover type in Notepad.' };
  agent.newChat();
  await agent.send(DEMO_REQUEST);
  return { ok: true };
}

// ---------- self-test ----------

let selfTest: { recorder: SelfTestRecorder; stopped: boolean } | null = null;
const SELF_TEST_JOB_MS = 4 * 60_000;

/**
 * Runs the self-test: each job is asked of Hover in a new chat, as if the user had typed it, so
 * every action still waits for the user's approval (or "Allow all in this chat"). Everything the
 * jobs make is in a folder of Hover's own, which is removed afterwards. The report goes to Downloads.
 */
async function runSelfTest(opts: { unattended?: boolean } = {}): Promise<{ ok: boolean; message: string; file?: string }> {
  const s = store.getSettings();
  if (process.platform !== 'win32') return { ok: false, message: 'The self-test runs on Windows for now.' };
  if (selfTest || agent.busy) return { ok: false, message: 'Hover is busy. Try again when it has finished.' };
  if (!s.model) return { ok: false, message: 'Choose a model first.' };
  if (!s.screenAccess || !s.actionsEnabled) return { ok: false, message: 'Turn on Screen and Act first: the self-test asks Hover to work in a few apps.' };
  const startedAt = new Date();
  const dir = path.join(app.getPath('temp'), `hover-self-test-${startedAt.getTime()}`);
  const code = `HoverTest-${Math.floor(1000 + Math.random() * 9000)}`;
  const jobs = windowsJobs(dir, code);
  const recorder = new SelfTestRecorder();
  selfTest = { recorder, stopped: false };
  diagnostics.log('self-test', { state: 'started', jobs: jobs.length });
  try {
    prepareFolder(dir);
    agent.newChat();
    // Test mode: nobody is there to approve, and the user turned the mode on knowing that.
    if (opts.unattended) agent.allowAllInThisChat();
    for (const [i, job] of jobs.entries()) {
      if (selfTest.stopped) break;
      recorder.begin(job);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        agent.stop();
      }, SELF_TEST_JOB_MS);
      try {
        await agent.send(`Self-test ${i + 1} of ${jobs.length}: ${job.prompt}`);
      } finally {
        clearTimeout(timer);
      }
      const reply = [...agent.getTranscript()].reverse().find((item) => item.kind === 'assistant');
      const verdict = (() => {
        try {
          return job.check(reply?.kind === 'assistant' ? reply.text : '');
        } catch (err) {
          return { result: 'failed' as const, reason: `the check failed: ${err instanceof Error ? err.message : String(err)}` };
        }
      })();
      const done = recorder.end(verdict, { timedOut, stopped: selfTest.stopped });
      if (done) diagnostics.log('self-test', { job: done.id, result: done.result, seconds: done.seconds });
      // The user came back and moved the pointer: they get their PC back, and the run ends here.
      if (done?.errors['user-took-over']) selfTest.stopped = true;
    }
  } catch (err) {
    diagnostics.log('self-test', { state: 'failed', error: firstSentence(err instanceof Error ? err.message : String(err)) });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const stopped = selfTest.stopped;
  selfTest = null;
  const header = {
    version: app.getVersion(),
    os: `${process.platform} ${process.getSystemVersion()} ${process.arch}`,
    electron: process.versions.electron,
    displays: screen.getAllDisplays().map((d) => `${d.size.width}x${d.size.height}@${d.scaleFactor}`).join(' '),
    model: `${s.model.provider}/${s.model.id}`,
    quickModel: s.quickModel ? `${s.quickModel.provider}/${s.quickModel.id}` : '',
    fastReplies: s.fast,
    startedAt: startedAt.toISOString(),
    captureSpeeds: captureSpeeds(),
  };
  const report = formatReport(header, recorder.jobs);
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
  const file = path.join(opts.unattended ? reportFolder() : app.getPath('downloads'), `hover-self-test-${stamp}.txt`);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, report);
  } catch {
    return { ok: false, message: 'The self-test ran, but its report could not be saved in Downloads.' };
  }
  const passed = recorder.jobs.filter((j) => j.result === 'passed').length;
  diagnostics.log('self-test', { state: stopped ? 'stopped' : 'finished', passed, jobs: recorder.jobs.length });
  if (!process.env.HOVER_E2E && !opts.unattended) shell.showItemInFolder(file);
  const where = opts.unattended ? `in ${file}` : `in Downloads as ${path.basename(file)}; you can send it as it is`;
  const message = `${opts.unattended ? 'Test mode: ' : ''}${stopped ? 'self-test stopped' : 'self-test finished'}: ${passed} of ${recorder.jobs.length} jobs passed. The report is ${where}.`;
  agent.add({ kind: 'assistant', id: crypto.randomUUID(), text: message });
  return { ok: true, file: path.basename(file), message: `${stopped ? 'Self-test stopped' : 'Self-test finished'}: ${passed} of ${recorder.jobs.length} jobs passed. The report is in Downloads as ${path.basename(file)}.` };
}

// ---------- test mode ----------

/** Where test mode saves its reports: the folder the user chose, or "Hover test reports" in Documents. */
function reportFolder(): string {
  const chosen = store.getSettings().testReportFolder;
  try {
    if (chosen && path.isAbsolute(chosen) && fs.statSync(chosen).isDirectory()) return chosen;
  } catch {
    /* gone or unreadable: use the default */
  }
  return path.join(app.getPath('documents'), 'Hover test reports');
}

const testMode: TestModeState = { lastRun: 0, runsToday: 0, day: '' };

/** Once a minute: runs the self-test when test mode is on, the PC has been idle long enough, and a run is due. */
function checkTestMode(): void {
  const s = store.getSettings();
  const now = Date.now();
  const ready = process.platform === 'win32' && s.testMode && Boolean(s.model) && s.screenAccess && s.actionsEnabled && !selfTest && !agent.busy;
  // The end-to-end test stands in for a PC left alone, without waiting ten minutes.
  const idle = E2E && process.env.HOVER_E2E_IDLE_S ? Number(process.env.HOVER_E2E_IDLE_S) : powerMonitor.getSystemIdleTime();
  if (!ready || !testModeDue(testMode, now, idle)) return;
  testMode.lastRun = now;
  testMode.runsToday++;
  diagnostics.log('test-mode', { state: 'run', run: testMode.runsToday });
  void runSelfTest({ unattended: true }).then((r) => diagnostics.log('test-mode', { state: r.ok ? 'done' : 'not-run', message: r.ok ? undefined : r.message }));
}

/** What a bug report needs to know about the computer. No names, paths or content. */
function logStart(): void {
  const s = store.getSettings();
  diagnostics.log('start', {
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    os: process.getSystemVersion(),
    electron: process.versions.electron,
    displays: screen.getAllDisplays().map((d) => `${d.size.width}x${d.size.height}@${d.scaleFactor}`).join(' '),
    model: s.model ? `${s.model.provider}/${s.model.id}` : 'none',
    screen: s.screenAccess,
    act: s.actionsEnabled,
    fast: s.fast,
    listening: s.listening,
  });
}

const toolNames = new Map<string, string>();

/** Records which tools ran and how they ended. Never the request, the reply or what an action contained. */
function logChatEvent(event: ChatEvent): void {
  if (event.type === 'busy') {
    const model = store.getSettings().model;
    diagnostics.log(event.busy ? 'turn-start' : 'turn-end', event.busy ? { model: model ? `${model.provider}/${model.id}` : 'none' } : {});
    if (!event.busy) toolNames.clear();
  } else if (event.type === 'item' && event.item.kind === 'tool') {
    toolNames.set(event.item.id, event.item.name);
    diagnostics.log('tool', { name: event.item.name, status: event.item.status });
    selfTest?.recorder.toolStarted(event.item.id, event.item.name, event.item.status);
  } else if (event.type === 'tool-update') {
    // A failure is logged by its kind and the first sentence of Hover's own message, with anything in
    // quotes (a window title, a control's name, text read from the screen) left out.
    const failed = event.status === 'error';
    diagnostics.log('tool', { name: toolNames.get(event.id), status: event.status, kind: failed ? errorKind(event.detail) : undefined, error: failed ? firstSentence(event.detail) : undefined });
    selfTest?.recorder.toolUpdated(event.id, event.status, event.detail);
  } else if (event.type === 'item' && event.item.kind === 'error') {
    diagnostics.log('error', { message: event.item.text });
  }
}

function applySettings(patch: Partial<Settings>): void {
  const settings = store.updateSettings(patch);
  if (win && !win.isDestroyed()) win.webContents.send('hover:settings', settings);
  updateTrayMenu();
}

function createTray(): void {
  const image = nativeImage.createFromPath(asset(process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'));
  tray = new Tray(image);
  tray.on('click', toggleWindow);
  updateTrayMenu();
}

function updateTrayMenu(): void {
  if (!tray) return;
  const listening = store.getSettings().listening;
  const isLive = live?.current === 'on' || live?.current === 'connecting';
  tray.setToolTip(isLive ? 'Hover (live: sharing microphone and screen with Gemini)' : listening ? 'Hover (listening)' : 'Hover');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Hover', click: showWindow },
      ...(update ? [{ label: `Download Hover ${update.version}`, click: () => void shell.openExternal(RELEASES_PAGE) }] : []),
      ...(agent?.busy ? [{ label: 'Stop Hover', click: () => { live.stop(); agent.stop(); } }] : []),
      ...(isLive ? [{ label: 'Stop live mode', click: () => live.stop() }] : []),
      { label: 'Listening', type: 'checkbox', checked: listening, click: (item) => applySettings({ listening: item.checked }) },
      { label: 'New chat', click: () => (agent.newChat(), showWindow()) },
      { type: 'separator' },
      { label: 'Quit Hover', click: () => app.quit() },
    ]),
  );
}

/** Hands keyboard focus back to the app the user was in, keeping Hover visible but inert. */
async function releaseFocus(): Promise<void> {
  if (!win) return;
  if (process.platform === 'win32') {
    // Hand the keyboard straight back to the app the user was in. This comes first:
    // if Hover simply stopped accepting focus, Windows would pick the next window
    // itself, which is the topmost one rather than the one the user was using.
    // Hover's window is deliberately left able to take focus: switching that off also
    // removes its taskbar button, and Windows answers by moving the foreground around.
    // Every keyboard action hands the keyboard back again just before it types.
    if (await releaseKeyboard()) return;
  }
  if (!win.isFocused()) return;
  if (process.platform === 'darwin') app.hide();
  else win.hide();
  await delay(120);
  win.showInactive();
  await delay(80);
}

/** The controls of the front window with the desktop point at the middle of each (Windows only). */
async function screenTargets(): Promise<ScreenTarget[] | null> {
  const found = await listElements();
  if (!found) return null;
  return found.map((el) => {
    const middle = screen.screenToDipPoint({ x: Math.round(el.x + el.width / 2), y: Math.round(el.y + el.height / 2) });
    const bounds = screen.screenToDipRect(null, { x: el.x, y: el.y, width: el.width, height: el.height });
    return { kind: el.kind, name: el.name, x: Math.round(middle.x), y: Math.round(middle.y), bounds };
  });
}

const captureSpeedsFile = (): string => path.join(app.getPath('userData'), 'capture-speeds.json');
let savedSpeeds = '';

/**
 * Keeps, between runs, how long each way of taking a screenshot takes on this
 * computer (two numbers, nothing else). Without it every start begins with
 * Electron's way, which on some computers takes seconds.
 */
function rememberCaptureSpeeds(speeds: { quick?: number; electron?: number }): void {
  if (speeds.quick === undefined || speeds.electron === undefined) return;
  // Rounded coarsely, so the file is rewritten only when the picture really changes.
  const coarse = (ms: number): number => Number(ms.toPrecision(1));
  const text = JSON.stringify({ quick: coarse(speeds.quick), electron: coarse(speeds.electron) });
  if (text === savedSpeeds) return;
  savedSpeeds = text;
  fs.promises.writeFile(captureSpeedsFile(), text).catch(() => undefined);
}

/** Converts desktop points (DIPs) to what the platform's input API expects. */
function toDevice(action: InputAction): InputAction {
  if (action.type !== 'click' && action.type !== 'scroll' && action.type !== 'drag') return action;
  const point = (p: { x: number; y: number }): { x: number; y: number } => {
    if (process.platform === 'win32') return screen.dipToScreenPoint(p);
    if (process.platform === 'linux') {
      const scale = screen.getDisplayNearestPoint(p).scaleFactor;
      return { x: Math.round(p.x * scale), y: Math.round(p.y * scale) };
    }
    return p;
  };
  if (action.type !== 'drag') return { ...action, ...point(action) };
  const to = point({ x: action.toX, y: action.toY });
  return { ...action, ...point(action), toX: to.x, toY: to.y };
}

/** Whether the user's pointer is put back after each action (Windows, with Hover's own pointer on). */
const parksPointer = (): boolean => process.platform === 'win32' && store.getSettings().ownPointer;

async function performAction(action: InputAction): Promise<string | void> {
  if (process.platform === 'darwin' && action.type !== 'openApp' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    throw new Error('Hover is not allowed to control this Mac yet. The user needs to enable it in System Settings → Privacy & Security → Accessibility.');
  }
  // Let clicks pass through Hover's own window if it happens to cover the target.
  const passthrough = (action.type === 'click' || action.type === 'scroll' || action.type === 'drag') && win !== null && !win.isDestroyed();
  if (passthrough) win!.setIgnoreMouseEvents(true);
  const ownEscape = action.type === 'keys' && action.combo.key === 'escape' && globalShortcut.isRegistered('Escape');
  try {
    // An app Hover opens appears on the display Hover is on, where the user is looking (Windows).
    if (action.type === 'openApp' && process.platform === 'win32' && win && !win.isDestroyed()) {
      return await perform({ ...action, near: screen.dipToScreenRect(win, win.getBounds()) });
    }
    // Hover's own Esc must reach the app, not Hover's stop key.
    if (ownEscape) globalShortcut.unregister('Escape');
    const pointing = action.type === 'click' || action.type === 'scroll' || action.type === 'drag';
    const own = pointing && store.getSettings().ownPointer;
    // Hover's own pointer goes to where it is about to act; on Windows the user's pointer is put back afterwards.
    if (own) marks.pointer({ x: action.x, y: action.y });
    const done = await perform(toDevice(own && parksPointer() ? { ...action, park: true } : action));
    if (own && action.type === 'drag') marks.pointer({ x: action.toX, y: action.toY });
    if (action.type === 'click' && store.getSettings().showClicks) marks.flash({ x: action.x, y: action.y });
    return done;
  } finally {
    if (ownEscape) watchEscape(escapeWanted);
    if (passthrough && !win!.isDestroyed()) win!.setIgnoreMouseEvents(false);
  }
}

/** What Hover reads from the clipboard and writes back after a paste. */
const RESTORABLE = /^(text\/plain|text\/html|text\/rtf|image\/png)$/;
/** Time given to the app to take the paste before the clipboard is put back. */
const PASTE_MS = 400;

/**
 * Pastes text into the focused field and puts the clipboard back as it was.
 * Only done when the clipboard holds text, which Hover can put back: with
 * anything else there (copied files, or nothing Hover can see) the text is
 * typed instead, so nothing of the user's is lost. Not done on Linux, where
 * terminals paste with other keys.
 */
async function pasteText(text: string): Promise<{ target: string } | null> {
  if ((process.platform !== 'win32' && process.platform !== 'darwin') || process.env.HOVER_E2E_NO_PASTE) return null;
  const keep: Record<string, Blob> = {};
  try {
    const [item] = await clipboard.read();
    if (!item || !item.types.includes('text/plain')) return null;
    for (const type of item.types) {
      if (!RESTORABLE.test(type)) continue;
      const data = await item.getType(type).catch(() => null);
      if (data instanceof Blob) keep[type] = data;
    }
    if (!keep['text/plain']) return null;
    await clipboard.writeText(text);
  } catch {
    return null;
  }
  try {
    const target = await performAction({ type: 'keys', combo: { modifiers: [process.platform === 'darwin' ? 'cmd' : 'ctrl'], key: 'v' } });
    await new Promise((r) => setTimeout(r, PASTE_MS));
    return { target: typeof target === 'string' ? target : '' };
  } finally {
    // Put back what was there, unless the user has copied something else in the meantime.
    try {
      if ((await clipboard.readText()) === text) await clipboard.write([new ClipboardItem(keep)]);
    } catch {
      /* the clipboard could not be put back; the pasted text stays on it */
    }
  }
}

async function permissions(): Promise<PermissionStatus> {
  const control = await inputControlStatus();
  return {
    platform: process.platform,
    screen: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
    accessibility: process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : true,
    inputControl: control.ok,
    inputControlNote: control.note,
  };
}

function state(): AppState {
  return {
    settings: store.getSettings(),
    connections: registry.status(),
    transcript: agent.getTranscript(),
    busy: agent.busy,
    marks: marks.count,
    live: live.current,
    version: app.getVersion(),
    hotkeyRegistered,
    credentialsPersistent: store.persistent,
    platform: process.platform,
    update,
  };
}

const isProvider = (v: unknown): v is ProviderId => typeof v === 'string' && v in PROVIDERS;

function registerIpc(): void {
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(`hover:${channel}`, (event, ...args) => {
      // Only Hover's own window may call into the main process.
      if (!win || event.sender !== win.webContents) throw new Error('forbidden');
      return fn(...args);
    });

  handle('getState', state);

  handle('updateSettings', (patch: Partial<Settings>) => {
    if (typeof patch !== 'object' || patch === null) return store.getSettings();
    const before = store.getSettings();
    if (typeof patch.hotkey === 'string' && patch.hotkey !== before.hotkey) {
      if (!registerHotkey(patch.hotkey)) {
        registerHotkey(before.hotkey);
        delete patch.hotkey;
      }
    }
    if (typeof patch.launchAtLogin === 'boolean' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin });
    const saved = store.updateSettings(patch);
    if (saved.diagnostics && !before.diagnostics) logStart();
    if (saved.checkForUpdates !== before.checkForUpdates) void lookForUpdate();
    if (saved.actionsEnabled) warmUp();
    live.settingsChanged();
    updateTrayMenu();
    return saved;
  });

  handle('listModels', async (provider: unknown) => {
    if (!isProvider(provider)) return { models: [], error: 'Unknown provider.' };
    try {
      return { models: await registry.get(provider).listModels() };
    } catch (err) {
      return { models: [], error: err instanceof UserFacingError ? err.message : 'Could not load the model list.' };
    }
  });

  handle('setApiKey', async (provider: unknown, key: unknown) => {
    if (!isProvider(provider) || typeof key !== 'string' || !key.trim()) return { ok: false, error: 'Enter an API key.', connections: registry.status() };
    const previous = store.getApiKey(provider);
    await store.setApiKey(provider, key.trim());
    registry.invalidate(provider);
    try {
      // Listing models is a free call that proves the key works.
      if (!(provider === 'openai' && registry.status().find((c) => c.provider === 'openai')?.method === 'oauth')) await registry.get(provider).listModels();
      return { ok: true, connections: registry.status() };
    } catch (err) {
      await store.setApiKey(provider, previous);
      registry.invalidate(provider);
      return { ok: false, error: err instanceof UserFacingError ? err.message : 'Could not verify that key.', connections: registry.status() };
    }
  });

  handle('setCustomServer', async (url: unknown, key: unknown) => {
    const address = cleanServerUrl(url);
    if (!address) return { ok: false, error: 'Enter the server’s address, starting with http:// or https://, for example http://localhost:11434/v1.', connections: registry.status() };
    const before = { url: store.getSettings().customUrl, key: store.getApiKey('custom') };
    store.updateSettings({ customUrl: address });
    await store.setApiKey('custom', typeof key === 'string' && key.trim() ? key.trim() : undefined);
    registry.invalidate('custom');
    try {
      // Listing models proves the address works; for OpenRouter the key is checked too.
      const provider = registry.get('custom');
      await (provider instanceof CompatibleProvider ? provider.check() : provider.listModels());
      return { ok: true, connections: registry.status() };
    } catch (err) {
      store.updateSettings({ customUrl: before.url });
      await store.setApiKey('custom', before.key);
      registry.invalidate('custom');
      return { ok: false, error: err instanceof UserFacingError ? err.message : 'Could not reach that server.', connections: registry.status() };
    }
  });

  // A stand-in for Ollama in tests, on this computer only.
  const ollama = E2E && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.HOVER_E2E_OLLAMA ?? '') ? process.env.HOVER_E2E_OLLAMA! : OLLAMA_URL;
  let download: { name: string; abort: AbortController } | null = null;

  handle('localModels', async () => {
    const status = await localStatus(ollama);
    const ramGb = Math.round(os.totalmem() / 2 ** 30);
    const current = store.getSettings().customUrl;
    return {
      ...status,
      suggestions: LOCAL_SUGGESTIONS.map(({ name, gb }) => ({ name, gb })),
      suggested: suggestFor(ramGb),
      ramGb,
      downloading: download?.name ?? null,
      replaces: current && current !== `${ollama}/v1` ? current : null,
      downloadPage: OLLAMA_DOWNLOAD,
      install: installerFor(testInstaller ? 'win32' : process.platform)?.kind ?? null,
    };
  });

  handle('setUpLocalModel', async (value: unknown) => {
    const result = (ok: boolean, error?: string, abilities?: string[]) => ({ ok, error, abilities, settings: store.getSettings(), connections: registry.status() });
    const name = cleanModelName(value);
    if (!name) return result(false, 'That is not a model name. Use one from Ollama’s library, for example qwen3-vl:4b.');
    if (download) return result(false, `${download.name} is still downloading.`);
    const status = await localStatus(ollama);
    if (!status.running) return result(false, 'Ollama is not running on this computer. Install or start it, then try again.');
    const abort = new AbortController();
    download = { name, abort };
    try {
      // Already there (with or without ":latest"): nothing to download.
      if (!status.installed.some((m) => m.name === name || m.name === `${name}:latest`)) {
        let last = '';
        await pullModel(
          name,
          (p) => {
            const percent = p.total ? Math.floor((p.done / p.total) * 100) : null;
            // Ollama reports many times a second: only a change the user can see is passed on.
            if (last === `${p.status} ${percent}`) return;
            last = `${p.status} ${percent}`;
            if (win && !win.isDestroyed()) win.webContents.send('hover:chat', { type: 'download', name, status: p.status, percent, done: p.done, total: p.total } satisfies ChatEvent);
          },
          abort.signal,
          ollama,
        );
      }
      store.updateSettings({ customUrl: `${ollama}/v1`, model: { provider: 'custom', id: name } });
      // Ollama needs no key; one kept for another server is not sent to it.
      await store.setApiKey('custom', undefined);
      registry.invalidate('custom');
      return result(true, undefined, await modelAbilities(name, ollama));
    } catch (err) {
      if (abort.signal.aborted) return result(false);
      return result(false, err instanceof Error ? err.message.slice(0, 300) : 'The download failed.');
    } finally {
      download = null;
    }
  });

  handle('cancelLocalModel', () => download?.abort.abort());

  // In tests the installer comes from a stand-in on this computer and is never run.
  const testInstaller = E2E && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.HOVER_E2E_OLLAMA ?? '') ? process.env.HOVER_E2E_OLLAMA! : null;

  handle('installOllama', async () => {
    const installer = installerFor(testInstaller ? 'win32' : process.platform);
    if (!installer) return { ok: false, error: 'Hover cannot install Ollama on this system. Use the link to install it yourself.' };
    if (download) return { ok: false, error: `${download.name} is still downloading.` };
    if ((await localStatus(ollama)).running) return { ok: true };
    const abort = new AbortController();
    download = { name: 'Ollama', abort };
    const dir = path.join(app.getPath('temp'), 'hover-ollama');
    const file = path.join(dir, installer.file);
    const tell = (status: string, done = 0, total = 0): void => {
      if (win && !win.isDestroyed()) win.webContents.send('hover:chat', { type: 'download', name: 'Ollama', status, percent: total ? Math.floor((done / total) * 100) : null, done, total } satisfies ChatEvent);
    };
    try {
      let last = -1;
      await downloadFile(
        testInstaller ? `${testInstaller}/download/${installer.file}` : installer.url,
        file,
        (p) => {
          const percent = p.total ? Math.floor((p.done / p.total) * 100) : Math.floor(p.done / 2 ** 24);
          if (percent === last) return;
          last = percent;
          tell(p.status, p.done, p.total);
        },
        abort.signal,
        { extraSource: testInstaller ?? undefined },
      );
      if (testInstaller) return { ok: true, note: 'Downloaded.' };
      if (installer.kind === 'open') {
        // macOS checks the app's signature itself when it is first opened.
        const failed = await shell.openPath(file);
        return failed ? { ok: false, error: 'The installer was downloaded but could not be opened.' } : { ok: true, note: 'The installer is open: drag Ollama to Applications, open it once, then press Check again.' };
      }
      tell('Checking the installer');
      const signature = await signedBy(file);
      if (!signature.ok) {
        await fs.promises.rm(file, { force: true });
        return { ok: false, error: `The installer was not run: it should be signed by ${SIGNER}, but it is ${signature.found}.` };
      }
      tell('Installing Ollama');
      await runInstaller(file);
      await fs.promises.rm(file, { force: true });
      tell('Starting Ollama');
      // The installer starts Ollama; if it has not answered after a while, start it here.
      for (let i = 0; i < 60 && !abort.signal.aborted; i++) {
        if ((await localStatus(ollama)).running) return { ok: true, note: 'Ollama is installed and running.' };
        const appFile = ollamaApp();
        if (i === 10 && appFile && fs.existsSync(appFile)) spawn(appFile, [], { detached: true, stdio: 'ignore' }).unref();
        await new Promise((r) => setTimeout(r, 1500));
      }
      return { ok: false, error: 'Ollama was installed but has not started. Open Ollama from the Start menu, then press Check again.' };
    } catch (err) {
      if (abort.signal.aborted) return { ok: false };
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : 'Ollama could not be installed.' };
    } finally {
      download = null;
    }
  });

  handle('signInOpenAI', async () => {
    try {
      const record = await oauth.signIn(store.getOpenAIOAuth());
      await store.setOpenAIOAuth(record);
      registry.invalidate('openai');
      showWindow();
      return { ok: true, connections: registry.status() };
    } catch (err) {
      const cancelled = err instanceof OAuthError && err.code === 'cancelled';
      return { ok: false, error: cancelled ? undefined : err instanceof OAuthError ? err.message : 'Sign-in failed. Check your connection and try again.', connections: registry.status() };
    }
  });

  handle('cancelSignIn', () => oauth.cancel());

  handle('disconnect', async (provider: unknown) => {
    if (!isProvider(provider)) return { connections: registry.status() };
    let note: string | undefined;
    const record = store.getOpenAIOAuth();
    if (provider === 'openai' && record?.refreshToken) {
      if (!(await oauth.revoke(record))) note = 'Signed out here, but OpenAI did not confirm it. You can also disconnect Hover in ChatGPT Settings.';
      await store.setOpenAIOAuth(signedOut(record));
    } else {
      await store.setApiKey(provider, undefined);
      if (provider === 'custom') store.updateSettings({ customUrl: '' });
    }
    registry.invalidate(provider);
    if (provider === 'google') live.stop();
    const settings = store.getSettings();
    if (settings.model?.provider === provider && registry.status().find((c) => c.provider === provider)?.method === null) store.updateSettings({ model: null });
    return { connections: registry.status(), note };
  });

  handle('prepare', (text: unknown) => {
    if (typeof text !== 'string' || text.length > 4000) return;
    if (E2E) console.error(`[draft] ${text}`);
    agent.prepare(text);
  });
  handle('send', (text: unknown, spoken: unknown) => {
    if (typeof text !== 'string') return;
    // A spoken request can arrive while Hover is hidden: show the reply without taking focus.
    if (win && !win.isVisible()) win.showInactive();
    // In live mode a typed message joins the live conversation.
    if (live.current === 'on') live.text(text.trim().slice(0, 8000));
    else void agent.send(text, { spoken: spoken === true });
  });
  handle('stop', () => { live.stop(); agent.stop(); });
  handle('clearMarks', () => agent.clearMarks());
  handle('newChat', () => {
    agent.newChat();
    void live.restart(true);
  });

  handle('setLive', async (on: unknown) => {
    if (on !== true) {
      live.stop();
      return { ok: true };
    }
    if (process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone').catch(() => false))) {
      return { ok: false, error: 'Hover is not allowed to use the microphone. Allow it in System Settings → Privacy & Security → Microphone.' };
    }
    if (!liveKey()) return { ok: false, error: 'Live mode uses Gemini. Add a Gemini API key in Settings first.' };
    // Live means seeing the screen continuously; the Screen switch shows it and can turn that part off.
    if (!store.getSettings().screenAccess) applySettings({ screenAccess: true });
    return live.start();
  });
  ipcMain.on('hover:liveAudio', (event, pcm: unknown) => {
    if (win && event.sender === win.webContents && pcm instanceof ArrayBuffer) live.audio(Buffer.from(pcm));
  });
  handle('resolveApproval', (id: unknown, decision: unknown) => {
    if (typeof id === 'string' && (decision === 'once' || decision === 'chat' || decision === 'deny')) agent.resolveApproval(id, decision as ApprovalDecision);
  });

  handle('getPermissions', permissions);
  handle('requestPermission', async (kind: unknown) => {
    if (process.platform === 'darwin') {
      if (kind === 'accessibility') {
        systemPreferences.isTrustedAccessibilityClient(true);
        void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
      } else if (kind === 'screen') {
        // The first capture attempt makes macOS list Hover under Screen Recording.
        await captureScreen(win).catch(() => undefined);
        void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      }
    }
    return permissions();
  });

  handle('requestMicrophone', async () => {
    if (process.platform !== 'darwin') return true;
    return systemPreferences.askForMediaAccess('microphone').catch(() => false);
  });

  handle('showLog', () => shell.showItemInFolder(diagnostics.touch()));
  // A copy in Downloads, named with the time, ready to attach to a bug report.
  handle('saveLog', () => {
    const saved = diagnostics.saveCopy(app.getPath('downloads'));
    if (saved) shell.showItemInFolder(saved);
    return saved !== null;
  });

  handle('runSelfTest', () => runSelfTest());
  handle('startRecording', () => startRecording());
  handle('saveRecording', (data: unknown) => saveRecording(data));
  handle('cancelRecording', () => endRecording());
  handle('runDemo', () => runDemo());
  handle('chooseReportFolder', async () => {
    const picked = await dialog.showOpenDialog(win!, { title: 'Folder for test mode reports', properties: ['openDirectory', 'createDirectory'] });
    const folder = picked.canceled ? undefined : picked.filePaths[0];
    if (!folder || !path.isAbsolute(folder)) return null;
    store.updateSettings({ testReportFolder: folder });
    return folder;
  });
  handle('stopSelfTest', () => {
    if (!selfTest) return;
    selfTest.stopped = true;
    agent.stop();
  });

  handle('openExternal', (url: unknown) => {
    if (typeof url === 'string' && isHttpUrl(url)) void shell.openExternal(url);
  });
  handle('hide', () => win?.hide());
  handle('layout', (mode: unknown, height: unknown) => {
    if (mode !== 'bar' && mode !== 'panel') return;
    const tall = typeof height === 'number' && Number.isFinite(height) ? height : BAR_MIN_HEIGHT;
    if (mode === layout.mode && Math.abs(tall - layout.height) < 1) return;
    applyLayout({ mode, height: tall }, false);
  });
  handle('quit', () => app.quit());
}

// Lets the speech models use several CPU cores (WebAssembly threads) in Hover's local page.
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  void app.whenReady().then(async () => {
    // Run as a menu-bar accessory: no Dock icon, and the panel can sit over full-screen apps.
    if (process.platform === 'darwin') app.dock?.hide();

    store = await Store.open(app.getPath('userData'), {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptStringAsync(plain),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
    });
    diagnostics = new Diagnostics(path.join(app.getPath('userData'), 'logs'), () => store.getSettings().diagnostics);
    try {
      seedCaptureSpeeds(JSON.parse(fs.readFileSync(captureSpeedsFile(), 'utf8')) as Record<string, unknown>);
    } catch {
      /* first run on this computer, or the file is unreadable: measure afresh */
    }
    // How each keyboard hand-back went on Windows: kept, handed-back, refused or no-app. Never a window title.
    onFocusResult((result) => {
      diagnostics.log('focus', { result });
      if (process.env.HOVER_E2E) console.error(`[focus] ${result}`);
    });
    logStart();
    oauth = new OpenAIOAuth({ openUrl: (url) => shell.openExternal(url) });
    registry = new ProviderRegistry(store, oauth);
    if (E2E && process.env.HOVER_E2E_FAKE === '1') registry.override(new FakeProvider());

    agent = new Agent({
      getSettings: () => store.getSettings(),
      getProvider: (id) => registry.get(id),
      emit: (event) => {
        logChatEvent(event);
        if (event.type === 'busy') {
          if (!event.busy) marks.pointer(null);
          watchEscape(event.busy && store.getSettings().actionsEnabled);
          updateTrayMenu();
        }
        if (win && !win.isDestroyed()) win.webContents.send('hover:chat', event);
        // An approval is waiting on the user: make sure they can see it.
        if (event.type === 'approval-request' && win) {
          if (!win.isVisible()) win.showInactive();
        }
      },
      capture: (display, mark, limit, region) => captureScreen(win, { display, mark, limit, region, look: true }),
      // Quick looks let Hover watch the screen settle after an action instead of sleeping a fixed time.
      // HOVER_E2E_FIXED_WAITS turns them off, to compare with the old fixed waits.
      glance: process.env.HOVER_E2E_FIXED_WAITS ? undefined : (display, limit) => glanceScreen(win, { display, limit }),
      perform: performAction,
      openUrl: (url) => shell.openExternal(url),
      releaseFocus,
      elements: screenTargets,
      cursor: () => screen.getCursorScreenPoint(),
      showMarks: (list) => marks.show(list),
      parksPointer,
      paste: pasteText,
      timing: (what, ms, tool) => {
        diagnostics.log('timing', { what, ms, tool });
        selfTest?.recorder.timing(what, ms);
        if (process.env.HOVER_E2E) console.error(`[timing] ${what} ${ms}`);
        // After each step: how long each way of taking a screenshot has been taking on this computer.
        if (what === 'step') {
          const speeds = captureSpeeds();
          if (speeds.quick !== undefined || speeds.electron !== undefined) diagnostics.log('capture-speeds', { quick: speeds.quick && Math.round(speeds.quick), electron: speeds.electron && Math.round(speeds.electron) });
          rememberCaptureSpeeds(speeds);
        }
      },
      platform: process.platform,
    });

    live = new LiveSession({
      apiKey: liveKey,
      baseUrl: LIVE_TEST_URL,
      getSettings: () => store.getSettings(),
      agent,
      // Smaller and lighter than a one-off screenshot: a frame goes out every second.
      capture: () => captureLiveFrame(win, { maxEdge: 1280, quality: 70 }),
      timing: (what, ms) => diagnostics.log('timing', { what, ms }),
      emit: (event) => {
        if (win && !win.isDestroyed()) win.webContents.send('hover:live', event);
        if (event.type === 'state') updateTrayMenu();
      },
      platform: process.platform,
    });

    registerIpc();
    if (store.getSettings().actionsEnabled) warmUp();
    win = createWindow();
    createTray();
    if (!registerHotkey(store.getSettings().hotkey)) {
      // Another app owns the shortcut (common for Alt+Space on Windows): take the first free alternative.
      const free = ['Control+Shift+Space', 'Alt+Shift+Space', 'Control+Alt+Space'].find(registerHotkey);
      if (free) store.updateSettings({ hotkey: free });
    }
    win.once('ready-to-show', showWindow);
    // End-to-end test on Windows: the quick screenshot must leave Hover's own window out, as Electron's does.
    if (process.env.HOVER_E2E && process.platform === 'win32') {
      win.once('show', () =>
        setTimeout(() => {
          if (!win || win.isDestroyed()) return;
          void compareCaptures(win)
            .then((r) => console.error(r ? `[shotcheck] quick=${r.quickMs} electron=${r.electronMs} diff=${r.diff.toFixed(1)}` : '[shotcheck] none'))
            .catch((err) => console.error(`[shotcheck] failed ${err instanceof Error ? err.message : String(err)}`));
        }, 3000),
      );
    }
    // Shortly after start, then once a day while Hover stays running.
    setTimeout(() => void lookForUpdate(), E2E ? 0 : 8000);
    setInterval(() => void lookForUpdate(), UPDATE_EVERY_MS).unref();
    // Test mode, when the user has turned it on: a look once a minute at whether a run is due.
    setInterval(checkTestMode, E2E ? 1000 : 60_000).unref();
  });

  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    marks.destroy();
    shutDown();
    live?.stop();
  });
  // Hover lives in the tray; closing the window does not quit it.
  app.on('window-all-closed', () => undefined);
}
