import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCommand, helperTimeout, inputControlStatus } from '../src/main/actions/drivers';
import { capSize, imageLimitFor, fitSize, chooseDisplay, drawRing, ringRadius, toImagePoint, matchSource, orderDisplays, toDesktopPoint } from '../src/main/actions/geometry';
import { instantCommand } from '../src/main/actions/instant';
import { quickThinking } from '../src/main/providers/google';
import { parseCombo } from '../src/main/actions/keys';
import { availableTools, summarize, TOOLS, validateInput } from '../src/main/actions/tools';
import { barBounds, BAR_MAX_HEIGHT, BAR_MIN_HEIGHT, BAR_WIDTH } from '../src/main/bar';
import { Diagnostics } from '../src/main/diagnostics';
import { Store } from '../src/main/store';
import { checkForUpdate, isNewer, RELEASES_PAGE } from '../src/main/update';

describe('geometry', () => {
  it('leaves images inside the limits alone', () => {
    expect(fitSize(1280, 800)).toEqual({ width: 1280, height: 800 });
  });
  it('matches the reference sizes for oversized images', () => {
    expect(fitSize(1920, 1080)).toEqual({ width: 1456, height: 819 });
    expect(fitSize(1075, 1520)).toEqual({ width: 924, height: 1307 });
  });
  it('maps screenshot pixels to desktop points on the captured display', () => {
    const frame = { image: { width: 1456, height: 819 }, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } };
    expect(toDesktopPoint(frame, 0, 0)).toEqual({ x: 1921, y: 1 });
    expect(toDesktopPoint(frame, 728, 410)).toEqual({ x: 1920 + 1281, y: 722 });
    // Out-of-range coordinates are clamped onto the display rather than landing elsewhere.
    const far = toDesktopPoint(frame, 99999, -5);
    expect(far.x).toBeLessThan(1920 + 2560);
    expect(far.y).toBeGreaterThanOrEqual(0);
  });
  it('clamps rounded screen edges within equal-size, enlarged and Live frames', () => {
    expect(toDesktopPoint({ image: { width: 1280, height: 720 }, bounds: { x: 0, y: 0, width: 1280, height: 720 } }, 1279, 719))
      .toEqual({ x: 1279, y: 719 });
    expect(toDesktopPoint({ image: { width: 600, height: 300 }, bounds: { x: -600, y: 40, width: 400, height: 200 } }, 599, 299))
      .toEqual({ x: -201, y: 239 });
    expect(toDesktopPoint({ image: { width: 1000, height: 1000 }, bounds: { x: -900, y: 80, width: 900, height: 600 } }, 1000, 1000))
      .toEqual({ x: -1, y: 679 });
    expect(toDesktopPoint({ image: { width: 1280, height: 720 }, bounds: { x: -1, y: -1, width: 1, height: 1 } }, 1279, 719))
      .toEqual({ x: -1, y: -1 });
  });
});

describe('key combos', () => {
  it('parses modifiers and aliases', () => {
    expect(parseCombo('Cmd+Shift+T')).toEqual({ modifiers: ['cmd', 'shift'], key: 't' });
    expect(parseCombo('control+return')).toEqual({ modifiers: ['ctrl'], key: 'enter' });
    expect(parseCombo('esc')).toEqual({ modifiers: [], key: 'escape' });
    expect(() => parseCombo('win')).toThrow(/open_app/);
    expect(() => parseCombo('ctrl+shift')).toThrow(/no key to press/);
    expect(parseCombo('ctrl++')).toEqual({ modifiers: ['ctrl'], key: '+' });
  });
  it('rejects nonsense', () => {
    expect(() => parseCombo('')).toThrow();
    expect(() => parseCombo('ctrl+a+b')).toThrow();
    expect(() => parseCombo('ctrl+banana')).toThrow();
    expect(() => parseCombo('shift')).toThrow();
  });
});

describe('tools', () => {
  const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
  it('offers nothing unless the user turned features on', () => {
    expect(availableTools({ screen: false, actions: false })).toEqual([]);
    expect(availableTools({ screen: true, actions: false }).map((t) => t.name)).toEqual(['take_screenshot', 'wait_for_change', 'point_out', 'clear_marks']);
  });
  it('withholds coordinate tools when the model cannot see the screen', () => {
    const names = availableTools({ screen: false, actions: true }).map((t) => t.name);
    expect(names).not.toContain('click');
    expect(names).not.toContain('scroll');
    expect(names).toContain('type_text');
  });
  it('validates model input', () => {
    expect(validateInput(tool('click'), { x: 10, y: 20 })).toBeNull();
    expect(validateInput(tool('click'), { x: 10 })).toMatch(/missing/);
    expect(validateInput(tool('click'), { x: 10.5, y: 2 })).toMatch(/integer/);
    expect(validateInput(tool('click'), { x: 1, y: 2, button: 'middle' })).toMatch(/one of/);
    expect(validateInput(tool('click'), { x: 1, y: 2, extra: true })).toMatch(/unknown/);
    expect(validateInput(tool('type_text'), { text: 5 })).toMatch(/string/);
    expect(validateInput(tool('type_text'), undefined)).toMatch(/object/);
  });
  it('summarizes calls for the approval card', () => {
    expect(summarize('click', { x: 1, y: 2, count: 2 })).toBe('Double-click at (1, 2)');
    expect(summarize('click', { x: 1, y: 2, target: ' Sign in ' })).toBe('Click at (1, 2), aiming for “Sign in”');
    expect(summarize('click', { x: 1, y: 2, target: '' })).toBe('Click at (1, 2)');
    expect(summarize('type_text', { text: 'x'.repeat(200) }).length).toBeLessThan(100);
  });
});

describe('input drivers', () => {
  it('passes text as data, never as script', () => {
    const hostile = '"; do shell script "rm -rf ~" --';
    const mac = buildCommand('darwin', { type: 'type', text: hostile });
    expect(mac.file).toBe('osascript');
    expect(mac.args.at(-1)).toBe(hostile);
    expect(mac.args.slice(0, -1).join(' ')).not.toContain('rm -rf');

    const linux = buildCommand('linux', { type: 'type', text: '--version; reboot' });
    expect(linux.args.slice(-2)).toEqual(['--', '--version; reboot']);
  });
  it('passes typed text to Windows as quoted data, after making sure another app has the keyboard', () => {
    const win = buildCommand('win32', { type: 'type', text: "it's $(calc)" });
    const script = Buffer.from(win.args.at(-1)!, 'base64').toString('utf16le');
    expect(script).toContain("[HoverInput]::TypeText('it''s $(calc)')");
    expect(script.lastIndexOf('[HoverInput]::Target(')).toBeGreaterThan(0);
    expect(script.lastIndexOf('[HoverInput]::Target(')).toBeLessThan(script.lastIndexOf('TypeText('));
  });
  it('builds clicks, scrolls and key presses per platform', () => {
    expect(buildCommand('linux', { type: 'click', x: 5, y: 6, button: 'right', count: 2 }).args).toEqual(['mousemove', '5', '6', 'click', '--repeat', '2', '--delay', '80', '3']);
    expect(buildCommand('linux', { type: 'keys', combo: parseCombo('cmd+shift+pagedown') }).args.at(-1)).toBe('super+shift+Next');
    const mac = buildCommand('darwin', { type: 'keys', combo: parseCombo('cmd+enter') });
    expect(mac.args.join(' ')).toContain('key code 36 using {command down}');
    const macScroll = buildCommand('darwin', { type: 'scroll', x: 1, y: 2, direction: 'down', amount: 3 });
    expect(macScroll.args.slice(-4)).toEqual(['1', '2', '-3', '0']);
    const win = Buffer.from(buildCommand('win32', { type: 'click', x: 7, y: 8, button: 'left', count: 1 }).args.at(-1)!, 'base64').toString('utf16le');
    expect(win).toContain('[HoverInput]::Click(7, 8, $false, 1,');
    const keys = Buffer.from(buildCommand('win32', { type: 'keys', combo: parseCombo('ctrl+shift+s') }).args.at(-1)!, 'base64').toString('utf16le');
    expect(keys).toContain('[HoverInput]::Chord([int[]]@(17,16), [HoverInput]::CharKey([char]115))');
  });
  it('starts Windows apps by name, falling back to the Start menu, with the name passed as data', () => {
    const script = Buffer.from(buildCommand('win32', { type: 'openApp', name: "Bob's App" }).args.at(-1)!, 'base64').toString('utf16le');
    expect(script).toContain("$HoverApp = 'Bob''s App'");
    expect(script).toContain('Get-StartApps');
    expect(script).toContain("Start-Process -FilePath ('shell:AppsFolder\\' + $HoverFound.AppID)");
    expect(script).not.toContain("'Bob's App'");
    expect(script).not.toContain('[HoverInput]::BringNear(');
    // With Hover's window given, the app's window is brought onto that display if it opened on another one.
    const near = Buffer.from(buildCommand('win32', { type: 'openApp', name: 'notepad', near: { x: 2560.4, y: 0, width: 360, height: 60 } }).args.at(-1)!, 'base64').toString('utf16le');
    expect(near).toContain('$HoverBefore = [HoverInput]::Foreground()');
    expect(near).toContain('[void][HoverInput]::BringNear($HoverBefore, 2560, 0, 360, 60, 3000)');
  });
  it('refuses app names that are not plain names on Linux', () => {
    expect(() => buildCommand('linux', { type: 'openApp', name: 'x; rm -rf ~' })).toThrow();
  });
  it('reports Wayland as unsupported', async () => {
    expect((await inputControlStatus('linux', { XDG_SESSION_TYPE: 'wayland' })).ok).toBe(false);
    expect((await inputControlStatus('darwin', {})).ok).toBe(true);
  });
});

describe('store', () => {
  const box = { available: async () => true, encrypt: async (s: string) => Buffer.from(s).reverse(), decrypt: async (b: Buffer) => Buffer.from(b).reverse().toString() };
  it('persists settings and keeps credentials out of plain text', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-store-'));
    const store = await Store.open(dir, box);
    store.updateSettings({ screenAccess: true, bogus: 1 } as never);
    await store.setApiKey('anthropic', 'sk-ant-secret-value');
    await store.setOpenAIOAuth({ clientId: 'oaiapp_1', hostId: 'h', refreshToken: 'rt-secret' });

    for (const file of fs.readdirSync(dir)) {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(raw).not.toContain('sk-ant-secret-value');
      expect(raw).not.toContain('rt-secret');
    }
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'credentials.bin')).mode & 0o777).toBe(0o600);

    const again = await Store.open(dir, box);
    expect(again.getSettings().screenAccess).toBe(true);
    expect(again.getSettings()).not.toHaveProperty('bogus');
    expect(again.getApiKey('anthropic')).toBe('sk-ant-secret-value');
    expect(again.getOpenAIOAuth()?.refreshToken).toBe('rt-secret');
    await again.setApiKey('anthropic', undefined);
    expect((await Store.open(dir, box)).getApiKey('anthropic')).toBeUndefined();
  });
  it('never writes credentials when there is no keychain', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-store-'));
    const store = await Store.open(dir, { ...box, available: async () => false });
    await store.setApiKey('google', 'AIza-secret');
    expect(store.getApiKey('google')).toBe('AIza-secret');
    expect(fs.existsSync(path.join(dir, 'credentials.bin'))).toBe(false);
  });
  it('defaults to seeing and doing nothing', async () => {
    const s = (await Store.open(fs.mkdtempSync(path.join(os.tmpdir(), 'hover-store-')), box)).getSettings();
    expect(s.screenAccess).toBe(false);
    expect(s.actionsEnabled).toBe(false);
  });
});

// ---------- voice ----------
import { cleanTranscript, collapseRepeats, FRAME, sameRequest, SpeechSegmenter, stripWakeWord } from '../src/renderer/speech-segmenter';

describe('speech segmenter', () => {
  const samples = (e: ReturnType<SpeechSegmenter['push']> | undefined) => (e?.type === 'utterance' ? e.audio.length : -1);
  const feed = (seg: SpeechSegmenter, probability: number, frames: number) => {
    const events = [];
    for (let i = 0; i < frames; i++) {
      const e = seg.push(new Float32Array(FRAME).fill(probability), probability);
      if (e) events.push(e);
    }
    return events;
  };

  it('emits one utterance per spoken phrase, with lead-in audio and short pauses kept', () => {
    const seg = new SpeechSegmenter();
    expect(feed(seg, 0.02, 40)).toEqual([]);
    expect(feed(seg, 0.9, 30)).toEqual([{ type: 'start' }]);
    expect(feed(seg, 0.05, 10)).toEqual([]); // a breath, not the end
    expect(feed(seg, 0.8, 30)).toEqual([]);
    const [early, done] = feed(seg, 0.01, 40);
    // Recognition gets a head start part-way through the closing pause.
    expect(early?.type === 'early' && early.speech === (done?.type === 'utterance' && done.speech)).toBe(true);
    // 10 lead-in + 30 + 10 + 30 spoken + 23 frames of closing silence
    expect(samples(done)).toBe(103 * FRAME);
    expect(feed(seg, 0.9, 5)).toEqual([{ type: 'start' }]);
  });

  it('throws away the head start when the speaker carries on', () => {
    const seg = new SpeechSegmenter();
    feed(seg, 0.9, 30);
    const [early] = feed(seg, 0.01, 15);
    feed(seg, 0.9, 20);
    const [, done] = feed(seg, 0.01, 40);
    expect(early?.type === 'early' && done?.type === 'utterance' && done.speech > early.speech).toBe(true);
  });

  it('discards clicks and coughs', () => {
    const seg = new SpeechSegmenter();
    expect(feed(seg, 0.9, 4)).toEqual([{ type: 'start' }]);
    expect(feed(seg, 0.01, 40)).toEqual([{ type: 'discard' }]);
  });

  it('cuts very long speech before the recogniser limit', () => {
    const [start, cut] = feed(new SpeechSegmenter(), 0.9, 900);
    expect(start).toEqual({ type: 'start' });
    expect(samples(cut)).toBeGreaterThan(20 * 16000);
    expect(samples(cut)).toBeLessThanOrEqual(28 * 16000);
  });
});

describe('transcript clean-up', () => {
  it('drops what the recogniser invents from noise', () => {
    expect(cleanTranscript(' [BLANK_AUDIO]', 1)).toBe('');
    expect(cleanTranscript(' (keyboard clicking)', 3)).toBe('');
    expect(cleanTranscript(' Thank you.', 1.2)).toBe('');
    expect(cleanTranscript(' ...', 1)).toBe('');
  });
  it('keeps real speech', () => {
    expect(cleanTranscript(' Open my calendar. [music]', 2.5)).toBe('Open my calendar.');
    expect(cleanTranscript(' Thank you.', 4)).toBe('Thank you.');
    expect(cleanTranscript(' मेरा कैलेंडर खोलो', 2)).toBe('मेरा कैलेंडर खोलो');
  });
});

describe('wake word', () => {
  it('accepts speech addressed to Hover and removes the name', () => {
    expect(stripWakeWord('Hover, what is on my screen?')).toBe('What is on my screen?');
    expect(stripWakeWord('Hey Hoover open Notepad')).toBe('Open Notepad');
    expect(stripWakeWord('hover.')).toBe('');
  });
  it('ignores everything else', () => {
    expect(stripWakeWord('What is on my screen?')).toBeNull();
    expect(stripWakeWord('I was hovering over it')).toBeNull();
  });
});

describe('several displays', () => {
  // A 4K laptop panel at 200% on the left, a 1080p monitor above-right, a portrait one further right.
  const laptop = { id: 11, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } };
  const main = { id: 7, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const tall = { id: 9, bounds: { x: 1920, y: -400, width: 1080, height: 1920 } };
  const ordered = orderDisplays([main, tall, laptop]);

  it('numbers displays from the left', () => {
    expect(ordered.map((d) => d.id)).toEqual([11, 7, 9]);
  });

  it('captures the display that was asked for', () => {
    expect(chooseDisplay(ordered, { requested: 3, activeWindow: laptop.bounds, cursor: { x: 5, y: 5 } })).toBe(2);
  });

  it('otherwise captures the display holding most of the active window, not the one under the pointer', () => {
    // A maximised window spills a few pixels onto the neighbours.
    const maximised = { x: -8, y: -8, width: 1936, height: 1056 };
    expect(chooseDisplay(ordered, { activeWindow: maximised, cursor: { x: -500, y: 300 } })).toBe(1);
    expect(chooseDisplay(ordered, { activeWindow: { x: -1500, y: 100, width: 800, height: 600 }, cursor: { x: 2000, y: 0 } })).toBe(0);
  });

  it('falls back to the pointer, including off-screen positions and bad requests', () => {
    expect(chooseDisplay(ordered, { cursor: { x: 2500, y: 1000 } })).toBe(2);
    expect(chooseDisplay(ordered, { activeWindow: { x: 9000, y: 9000, width: 10, height: 10 }, cursor: { x: -100, y: 50 } })).toBe(0);
    expect(chooseDisplay(ordered, { requested: 4, cursor: { x: 100, y: 2000 } })).toBe(1);
    expect(chooseDisplay(ordered, { requested: 1.5, cursor: { x: 100, y: 100 } })).toBe(1);
  });

  it('maps clicks onto displays left of or above the main one', () => {
    expect(toDesktopPoint({ image: { width: 960, height: 540 }, bounds: laptop.bounds }, 0, 0)).toEqual({ x: -1919, y: 1 });
    expect(toDesktopPoint({ image: { width: 540, height: 960 }, bounds: tall.bounds }, 539, 959)).toEqual({ x: 2999, y: 1519 });
  });

  it('matches a capture source to its display, and refuses to guess', () => {
    expect(matchSource(['7', '9', '11'], [7, 9, 11], 9)).toBe(1);
    expect(matchSource(['', '', ''], [7, 9, 11], 11)).toBe(2);
    expect(matchSource([''], [7], 7)).toBe(0);
    expect(matchSource(['', ''], [7, 9, 11], 9)).toBe(-1);
  });
});

describe('click marker', () => {
  it('rings the clicked point and leaves the middle untouched', () => {
    const width = 200;
    const height = 100;
    const pixels = new Uint8Array(width * height * 4);
    drawRing(pixels, width, height, 100, 50);
    const at = (x: number, y: number) => Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4));
    expect(at(100, 50)).toEqual([0, 0, 0, 0]);
    expect(at(100 + ringRadius(width), 50)).toEqual([255, 0, 255, 255]);
    expect(at(0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('stays inside the picture at the corners', () => {
    const pixels = new Uint8Array(50 * 40 * 4);
    expect(() => drawRing(pixels, 50, 40, 0, 0)).not.toThrow();
    expect(() => drawRing(pixels, 50, 40, 49, 39)).not.toThrow();
  });

  it('finds where a desktop point is on the picture, or that it is on another display', () => {
    const frame = { image: { width: 960, height: 540 }, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } };
    expect(toImagePoint(frame, -960, 540)).toEqual({ x: 480, y: 270 });
    expect(toImagePoint(frame, 10, 10)).toBeNull();
  });
});

describe('instant commands', () => {
  it('recognises a lone shortcut command, as typed or as transcribed speech', () => {
    expect(instantCommand('Scroll down.', 'win32')).toEqual({ keys: 'pagedown', label: 'Scrolled down a page' });
    expect(instantCommand('hover, undo that please', 'win32')?.keys).toBe('ctrl+z');
    expect(instantCommand('Undo', 'darwin')?.keys).toBe('cmd+z');
    expect(instantCommand('redo', 'win32')?.keys).toBe('ctrl+y');
    expect(instantCommand('go back', 'darwin')?.keys).toBe('cmd+[');
    expect(instantCommand('Could you go back?', 'win32')).toBeNull();
    expect(instantCommand('press enter', 'linux')).toEqual({ keys: 'enter', label: 'Pressed enter' });
  });

  it('every shortcut is a key combination the drivers understand', () => {
    for (const phrase of ['scroll up', 'go to the top', 'jump to the bottom of the page', 'select all', 'copy', 'paste', 'cut', 'new tab', 'next tab', 'previous tab', 'reopen closed tab', 'forward', 'reload the page', 'zoom in', 'zoom out', 'bold', 'italic', 'hit escape']) {
      for (const platform of ['win32', 'darwin', 'linux'] as const) {
        const command = instantCommand(phrase, platform);
        expect(command, phrase).not.toBeNull();
        expect(() => parseCombo(command!.keys), `${phrase} on ${platform}`).not.toThrow();
      }
    }
  });

  it('leaves anything with a condition, a second step or a question to the model', () => {
    for (const text of ['scroll down until you see the pricing table', 'undo that and then save', 'copy the second paragraph', 'what does undo do?', 'go back to the inbox', 'paste it into the search box', 'bold the heading', 'press enter twice', '']) {
      expect(instantCommand(text, 'win32'), text).toBeNull();
    }
  });
});

describe('quick thinking for Gemini', () => {
  it('uses the setting each model generation accepts', () => {
    expect(quickThinking('gemini-2.5-flash')).toEqual({ thinkingBudget: 0 });
    expect(quickThinking('gemini-2.5-pro')).toEqual({ thinkingBudget: 128 });
    expect(quickThinking('gemini-3-flash-preview')).toEqual({ thinkingLevel: 'LOW' });
    expect(quickThinking('models/gemini-4-pro')).toEqual({ thinkingLevel: 'LOW' });
    expect(quickThinking('gemini-2.0-flash')).toBeUndefined();
    expect(quickThinking('gemma-3-27b-it')).toBeUndefined();
  });
});

describe('live transcripts', () => {
  it('keeps a phrase once when the recogniser got stuck repeating it', () => {
    expect(collapseRepeats('And so my fellow Americans and so my fellow Americans and so my fellow Americans')).toBe('And so my fellow Americans');
    expect(collapseRepeats('And so my fellow Americans and so my Fellow Americans and')).toBe('And so my fellow Americans');
    expect(collapseRepeats('open the settings and open the browser')).toBe('open the settings and open the browser');
    expect(collapseRepeats('no no no')).toBe('no no no');
    expect(collapseRepeats('scroll down')).toBe('scroll down');
  });

  it('treats transcripts that differ only in case and punctuation as the same request', () => {
    expect(sameRequest('Open the settings.', 'open the settings')).toBe(true);
    expect(sameRequest('Open the settings', 'open the settings and turn on dark mode')).toBe(false);
  });

  it('offers the utterance so far only while someone is speaking', () => {
    const segmenter = new SpeechSegmenter();
    const frame = new Float32Array(FRAME);
    expect(segmenter.snapshot()).toBeNull();
    for (let i = 0; i < 20; i++) segmenter.push(frame, 0.9);
    expect(segmenter.snapshot()?.audio.length).toBe(20 * FRAME);
    for (let i = 0; i < 40; i++) segmenter.push(frame, 0.01);
    expect(segmenter.snapshot()).toBeNull();
  });
});

describe('update check', () => {
  const reply = (body: unknown, ok = true) => async () => ({ ok, json: async () => body });

  it('compares versions by number, not as text', () => {
    expect(isNewer('v0.2.0', '0.1.0')).toBe(true);
    expect(isNewer('0.10.0', '0.9.3')).toBe(true);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
    expect(isNewer('0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('0.1.0', '0.2.0')).toBe(false);
  });

  it('ignores pre-releases and anything that is not a plain version', () => {
    expect(isNewer('v0.2.0-beta.1', '0.1.0')).toBe(false);
    expect(isNewer('latest', '0.1.0')).toBe(false);
    expect(isNewer('9.9', '0.1.0')).toBe(false);
  });

  it('reports a newer release with the fixed release page as its link', async () => {
    const found = await checkForUpdate('0.1.0', reply({ tag_name: 'v0.2.0', html_url: 'https://evil.example/download' }));
    expect(found).toEqual({ version: '0.2.0', url: RELEASES_PAGE });
  });

  it('reports nothing for the same version, drafts, pre-releases, errors and bad replies', async () => {
    expect(await checkForUpdate('0.2.0', reply({ tag_name: 'v0.2.0' }))).toBeNull();
    expect(await checkForUpdate('0.1.0', reply({ tag_name: 'v0.2.0', draft: true }))).toBeNull();
    expect(await checkForUpdate('0.1.0', reply({ tag_name: 'v0.2.0', prerelease: true }))).toBeNull();
    expect(await checkForUpdate('0.1.0', reply({ tag_name: 'v0.2.0' }, false))).toBeNull();
    expect(await checkForUpdate('0.1.0', reply(null))).toBeNull();
    expect(await checkForUpdate('0.1.0', reply({ tag_name: 42 }))).toBeNull();
    expect(await checkForUpdate('0.1.0', async () => { throw new Error('offline'); })).toBeNull();
  });
});

describe('diagnostics log', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hover-diag-'));

  it('writes nothing while it is switched off', () => {
    const log = new Diagnostics(dir(), () => false);
    log.log('start', { version: '1.0.0' });
    expect(fs.existsSync(log.file)).toBe(false);
  });

  it('writes one line per entry with a time, the event and its fields', () => {
    const log = new Diagnostics(dir(), () => true, () => new Date('2026-01-02T03:04:05Z'));
    log.log('tool', { name: 'click', status: 'error', error: 'No window', skipped: undefined, count: 2, ok: false });
    expect(fs.readFileSync(log.file, 'utf8')).toBe('2026-01-02T03:04:05.000Z tool name="click" status="error" error="No window" count=2 ok=false\n');
  });

  it('keeps a value on its own line, so it cannot fake another entry', () => {
    const log = new Diagnostics(dir(), () => true);
    log.log('error', { message: 'first\n2026-01-01T00:00:00.000Z tool name="fake"\r\u2028more' });
    const lines = fs.readFileSync(log.file, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(1);
  });

  it('cuts long values short', () => {
    const log = new Diagnostics(dir(), () => true);
    log.log('error', { message: 'x'.repeat(5000) });
    expect(fs.readFileSync(log.file, 'utf8').length).toBeLessThan(400);
  });

  it('starts a new file at about 1 MB and keeps one old one', () => {
    const log = new Diagnostics(dir(), () => true);
    fs.mkdirSync(path.dirname(log.file), { recursive: true });
    fs.writeFileSync(log.file, 'x'.repeat(1024 * 1024));
    log.log('start');
    expect(fs.statSync(`${log.file}.1`).size).toBe(1024 * 1024);
    expect(fs.statSync(log.file).size).toBeLessThan(100);
  });

  it('saves a copy, older file first, named with the time, and nothing when the log is empty', () => {
    const log = new Diagnostics(dir(), () => true, () => new Date('2026-01-02T03:04:05Z'));
    const out = dir();
    expect(log.saveCopy(out)).toBeNull();
    fs.mkdirSync(path.dirname(log.file), { recursive: true });
    fs.writeFileSync(`${log.file}.1`, 'old\n');
    log.log('start');
    const saved = log.saveCopy(out)!;
    expect(path.basename(saved)).toBe('hover-diagnostics-2026-01-02T03-04-05-000Z.log');
    expect(fs.readFileSync(saved, 'utf8')).toBe('old\n2026-01-02T03:04:05.000Z start\n');
  });

  it('creates an empty file to show when asked', () => {
    const log = new Diagnostics(path.join(dir(), 'logs'), () => false);
    expect(fs.existsSync(log.touch())).toBe(true);
  });
});

describe('compact bar', () => {
  const desktop = { x: 0, y: 0, width: 1920, height: 1040 };

  it('sits centred just under the top of the display', () => {
    expect(barBounds(desktop, 52)).toEqual({ x: (1920 - BAR_WIDTH) / 2, y: 6, width: BAR_WIDTH, height: 52 });
  });

  it('follows a display that is not at the origin, such as a second monitor or one under a menu bar', () => {
    const second = barBounds({ x: -1280, y: 25, width: 1280, height: 775 }, 60);
    expect(second.x).toBe(-1280 + (1280 - BAR_WIDTH) / 2);
    expect(second.y).toBe(31);
  });

  it('is never shorter than the bar itself nor taller than its limit or the display', () => {
    expect(barBounds(desktop, 0).height).toBe(BAR_MIN_HEIGHT);
    expect(barBounds(desktop, Number.NaN).height).toBe(BAR_MIN_HEIGHT);
    expect(barBounds(desktop, 5000).height).toBe(BAR_MAX_HEIGHT);
    expect(barBounds({ x: 0, y: 0, width: 800, height: 300 }, 5000).height).toBe(300 - 48);
  });

  it('narrows on a small display', () => {
    expect(barBounds({ x: 0, y: 0, width: 340, height: 800 }, 52)).toMatchObject({ x: 24, width: 292 });
  });
});

describe('screenshot size per model', () => {
  const older = { long: 2048, short: 768 };

  it('gives older GPT vision models, and unknown ones, a picture they will not resize', () => {
    for (const id of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-5', 'gpt-5-mini', 'gpt-5.1', 'gpt-5.1-codex', 'gpt-5-codex', 'o3', 'o4-mini', 'codex-mini-latest', 'some-future-thing']) {
      expect(imageLimitFor('openai', id), id).toEqual(older);
    }
  });

  it('leaves the size alone for models that keep it', () => {
    for (const id of ['gpt-5.2', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.5', 'gpt-5.6-sol', 'gpt-5.10', 'gpt-6-astra', 'GPT-5.5', 'gpt-4.1-mini']) {
      expect(imageLimitFor('openai', id), id).toBeUndefined();
    }
    expect(imageLimitFor('anthropic', 'claude-opus-4-7')).toBeUndefined();
    expect(imageLimitFor('google', 'gemini-2.5-flash')).toBeUndefined();
  });

  it('shrinks a full-HD screenshot to exactly what an older GPT model would have made of it', () => {
    // 1920x1080 is first fitted to 1568x882; the model would then scale the short side to 768.
    expect(capSize(fitSize(1920, 1080), older)).toEqual({ width: 1365, height: 768 });
    expect(capSize({ width: 882, height: 1568 }, older)).toEqual({ width: 768, height: 1365 });
  });

  it('never enlarges, and does nothing without a limit', () => {
    expect(capSize({ width: 1024, height: 768 }, older)).toEqual({ width: 1024, height: 768 });
    expect(capSize({ width: 800, height: 600 }, older)).toEqual({ width: 800, height: 600 });
    expect(capSize({ width: 1568, height: 882 }, undefined)).toEqual({ width: 1568, height: 882 });
    expect(capSize({ width: 3000, height: 400 }, older)).toEqual({ width: 2048, height: 273 });
  });

  it('a click on the smaller picture still lands on the same spot of the screen', () => {
    const bounds = { x: 0, y: 0, width: 1280, height: 720 };
    // The same on-screen point, 75% across and 50% down, in each picture.
    const large = toDesktopPoint({ image: { width: 1568, height: 882 }, bounds }, 1176, 441);
    const small = toDesktopPoint({ image: { width: 1365, height: 768 }, bounds }, 1024, 384);
    expect(Math.abs(large.x - small.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(large.y - small.y)).toBeLessThanOrEqual(1);
  });
});

describe('reading the controls of a window', () => {
  it('parses the helper output and ignores what it does not understand', async () => {
    const { parseElements } = await import('../src/main/actions/drivers');
    expect(parseElements('Button,10,20,30,40,Save, then close|Edit,-5,0,100,20,|Pane,1,1,1,1,x|garbage|Hyperlink,1,2,3,4,  More   info ')).toEqual([
      { kind: 'button', x: 10, y: 20, width: 30, height: 40, name: 'Save, then close' },
      { kind: 'text box', x: -5, y: 0, width: 100, height: 20, name: '' },
      { kind: 'link', x: 1, y: 2, width: 3, height: 4, name: 'More info' },
    ]);
    expect(parseElements('')).toEqual([]);
  });
});

describe('looking closer and noticing change', () => {
  it('picks a third of the view around the point, kept inside it', async () => {
    const { zoomRegion } = await import('../src/main/actions/geometry');
    const view = { x: 100, y: 0, width: 1200, height: 900 };
    expect(zoomRegion(view, { x: 700, y: 450 })).toEqual({ x: 500, y: 300, width: 400, height: 300 });
    expect(zoomRegion(view, { x: 100, y: 0 })).toEqual({ x: 100, y: 0, width: 400, height: 300 });
    expect(zoomRegion(view, { x: 1299, y: 899 })).toEqual({ x: 900, y: 600, width: 400, height: 300 });
    // A view already smaller than the minimum is shown whole.
    expect(zoomRegion({ x: 0, y: 0, width: 50, height: 40 }, { x: 10, y: 10 })).toEqual({ x: 0, y: 0, width: 50, height: 40 });
  });
  it('treats a caret-sized difference as the same screen and a button-sized one as a change', async () => {
    const { sameLook, greyCopy } = await import('../src/main/actions/geometry');
    const a = new Uint8Array(1000).fill(100);
    const caret = a.slice();
    caret[5] = 255;
    caret[6] = 0;
    const pressed = a.slice();
    pressed.fill(200, 10, 40);
    expect(sameLook(a, a.slice())).toBe(true);
    expect(sameLook(a, caret)).toBe(true);
    expect(sameLook(a, pressed)).toBe(false);
    // Nothing to compare, or pictures of different sizes: no verdict.
    expect(sameLook(undefined, a)).toBeNull();
    expect(sameLook(a, new Uint8Array(10))).toBeNull();
    expect(Array.from(greyCopy(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255])))).toEqual([0, 255]);
  });
});

describe('comparing the area around a click target', () => {
  it('tolerates a caret, notices a moved target, and ignores changes elsewhere', async () => {
    const { patchSame, identicalLook } = await import('../src/main/actions/geometry');
    const a = new Uint8Array(320 * 180).fill(80);
    const caret = a.slice();
    for (let y = 88; y < 93; y++) caret[y * 320 + 160] = 255;
    const moved = a.slice();
    for (let y = 85; y < 95; y++) moved.fill(220, y * 320 + 150, y * 320 + 170);
    const elsewhere = a.slice();
    elsewhere.fill(220, 0, 320 * 20);
    expect(patchSame(a, caret, 0.5, 0.5)).toBe(true);
    expect(patchSame(a, moved, 0.5, 0.5)).toBe(false);
    expect(patchSame(a, elsewhere, 0.5, 0.5)).toBe(true);
    // At a corner the patch is simply smaller.
    expect(patchSame(a, elsewhere, 0, 0)).toBe(false);
    expect(patchSame(undefined, a, 0.5, 0.5)).toBeNull();
    expect(patchSame(a, new Uint8Array(100), 0.5, 0.5)).toBeNull();
    expect(identicalLook(a, a.slice())).toBe(true);
    expect(identicalLook(a, caret)).toBe(false);
    expect(identicalLook(undefined, a)).toBe(false);
  });
});

describe('helperTimeout', () => {
  it('gives long text time to be typed', () => {
    expect(helperTimeout({ type: 'keys', combo: { modifiers: [], key: 'enter' } })).toBe(15_000);
    expect(helperTimeout({ type: 'type', text: 'hi' })).toBe(15_080);
    expect(helperTimeout({ type: 'type', text: 'x'.repeat(1000) })).toBe(55_000);
  });
});

describe('parking the pointer on Windows', () => {
  it('puts the pointer back after a click, scroll or drag, even when the action fails, and not otherwise', async () => {
    const { winBody } = await import('../src/main/actions/drivers');
    const parked = winBody({ type: 'click', x: 10, y: 20, button: 'left', count: 1, park: true });
    expect(parked).toMatch(/^\[HoverInput\]::Park\(\)\ntry \{\n\$HoverNote = \[HoverInput\]::Click\(10, 20, \$false, 1, \d+\)\n\} finally \{ \[HoverInput\]::Unpark\(\) \}\n$/);
    expect(winBody({ type: 'click', x: 10, y: 20, button: 'left', count: 1 })).not.toMatch(/Park/);
    expect(winBody({ type: 'drag', x: 1, y: 2, toX: 3, toY: 4, park: true })).toMatch(/Park\(\)[\s\S]*Drag\(1, 2, 3, 4[\s\S]*Unpark/);
    expect(winBody({ type: 'scroll', x: 1, y: 2, direction: 'down', amount: 3, park: true })).toMatch(/Park\(\)[\s\S]*Scroll[\s\S]*Unpark/);
  });
});
