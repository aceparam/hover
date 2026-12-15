// Mouse and keyboard control without native add-ons: each platform is driven
// through a tool that ships with (or is standard on) the OS.
//   macOS   — osascript (CoreGraphics events via JXA, System Events for keys)
//   Windows — PowerShell calling user32
//   Linux   — xdotool (X11 only)
// Commands are built as argument vectors and run with execFile: no shell is
// involved and model-supplied text is always passed as data, never as code.

import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import type { KeyCombo, Modifier } from './keys';

export type InputAction =
  | { type: 'click'; x: number; y: number; button: 'left' | 'right'; count: 1 | 2 }
  | { type: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { type: 'type'; text: string }
  | { type: 'keys'; combo: KeyCombo }
  | { type: 'openApp'; name: string };

export interface Command {
  file: string;
  args: string[];
}

// ---------- macOS ----------

const JXA_CLICK = `ObjC.import('CoreGraphics');
function run(argv) {
  var p = $.CGPointMake(Number(argv[0]), Number(argv[1]));
  var right = argv[2] === 'right', count = Number(argv[3]);
  var down = right ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown;
  var up = right ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp;
  var btn = right ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft;
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), $.kCGEventMouseMoved, p, btn));
  delay(0.05);
  for (var i = 1; i <= count; i++) {
    var d = $.CGEventCreateMouseEvent($(), down, p, btn);
    $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, d);
    var u = $.CGEventCreateMouseEvent($(), up, p, btn);
    $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, u);
    delay(0.06);
  }
}`;

const JXA_SCROLL = `ObjC.import('CoreGraphics');
function run(argv) {
  var p = $.CGPointMake(Number(argv[0]), Number(argv[1]));
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), $.kCGEventMouseMoved, p, $.kCGMouseButtonLeft));
  delay(0.05);
  var e = $.CGEventCreateScrollWheelEvent2($(), $.kCGScrollEventUnitLine, 2, Number(argv[2]), Number(argv[3]), 0);
  $.CGEventPost($.kCGHIDEventTap, e);
}`;

const MAC_KEY_CODES: Record<string, number> = {
  enter: 36, escape: 53, tab: 48, space: 49, backspace: 51, delete: 117, up: 126, down: 125, left: 123, right: 124,
  home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
const MAC_MODIFIERS: Record<Modifier, string> = { cmd: 'command down', ctrl: 'control down', alt: 'option down', shift: 'shift down' };

function macCommand(a: InputAction): Command {
  switch (a.type) {
    case 'click':
      return { file: 'osascript', args: ['-l', 'JavaScript', '-e', JXA_CLICK, String(a.x), String(a.y), a.button, String(a.count)] };
    case 'scroll': {
      const dy = a.direction === 'up' ? a.amount : a.direction === 'down' ? -a.amount : 0;
      const dx = a.direction === 'left' ? a.amount : a.direction === 'right' ? -a.amount : 0;
      return { file: 'osascript', args: ['-l', 'JavaScript', '-e', JXA_SCROLL, String(a.x), String(a.y), String(dy), String(dx)] };
    }
    case 'type':
      return {
        file: 'osascript',
        args: ['-e', 'on run argv', '-e', 'tell application "System Events" to keystroke (item 1 of argv)', '-e', 'end run', a.text],
      };
    case 'keys': {
      const using = a.combo.modifiers.length ? ` using {${a.combo.modifiers.map((m) => MAC_MODIFIERS[m]).join(', ')}}` : '';
      const code = MAC_KEY_CODES[a.combo.key];
      const press = code !== undefined ? `key code ${code}${using}` : `keystroke (item 1 of argv)${using}`;
      return { file: 'osascript', args: ['-e', 'on run argv', '-e', `tell application "System Events" to ${press}`, '-e', 'end run', a.combo.key] };
    }
    case 'openApp':
      return { file: 'open', args: ['-a', a.name] };
  }
}

// ---------- Windows ----------

const PS_STRICT = "$ErrorActionPreference = 'Stop'\n";
const PS_PRELUDE = `${PS_STRICT}Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class HoverInput {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }

  static uint Owner(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
  static string Title(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }

  // Makes sure keystrokes will go to the user's app, not to Hover's own window,
  // and returns the title of the window that will receive them.
  public static string Target(uint hoverPid) {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero || Owner(fg) == hoverPid) {
      // Hover has the keyboard (the user just clicked in it): hand it to the app right behind.
      IntPtr h = fg == IntPtr.Zero ? IntPtr.Zero : GetWindow(fg, 2);
      while (h != IntPtr.Zero && !(IsWindowVisible(h) && !IsIconic(h) && Owner(h) != hoverPid && Title(h).Length > 0)) h = GetWindow(h, 2);
      if (h != IntPtr.Zero) {
        keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
        SetForegroundWindow(h);
        System.Threading.Thread.Sleep(120);
      }
      fg = GetForegroundWindow();
      if (fg == IntPtr.Zero || Owner(fg) == hoverPid) throw new Exception("No app has keyboard focus, so nothing was typed. Click inside the target app or field first, then try again.");
    }
    return Title(fg);
  }

  static void Key(ushort vk, ushort scan, uint flags) {
    var input = new INPUT[1];
    input[0].type = 1; input[0].u.ki.vk = vk; input[0].u.ki.scan = scan; input[0].u.ki.flags = flags;
    if (SendInput(1, input, Marshal.SizeOf(typeof(INPUT))) == 0)
      throw new Exception("Windows blocked the keystrokes. This happens when the target app runs as administrator; Hover cannot type into those.");
  }

  // Types text as Unicode key events: works in any app and with any characters.
  public static void TypeText(string text) {
    foreach (char c in text.Replace("\\r\\n", "\\n")) {
      if (c == '\\n') { Key(0x0D, 0, 0); Key(0x0D, 0, 2); }
      else if (c == '\\t') { Key(0x09, 0, 0); Key(0x09, 0, 2); }
      else { Key(0, c, 4); Key(0, c, 6); }
      System.Threading.Thread.Sleep(4);
    }
  }
}
"@
# Per-monitor DPI awareness, so coordinates are physical pixels on every display.
try { if (-not [HoverInput]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [HoverInput]::SetProcessDPIAware() | Out-Null } } catch { [HoverInput]::SetProcessDPIAware() | Out-Null }
$HoverNote = ''
`;

const WIN_VK: Record<string, number> = {
  enter: 0x0d, escape: 0x1b, tab: 0x09, space: 0x20, backspace: 0x08, delete: 0x2e, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
};
const WIN_MODIFIER_VK: Record<Modifier, number> = { ctrl: 0x11, alt: 0x12, shift: 0x10, cmd: 0x5b };

/** PowerShell single-quoted string literal. */
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

function powershell(script: string): Command {
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  };
}

/** The PowerShell statements for one action, assuming the prelude has already run. */
export function winBody(a: InputAction): string {
  switch (a.type) {
    case 'click': {
      const [down, up] = a.button === 'right' ? [0x08, 0x10] : [0x02, 0x04];
      const one = `[HoverInput]::mouse_event(${down},0,0,0,[UIntPtr]::Zero); [HoverInput]::mouse_event(${up},0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60\n`;
      return `[HoverInput]::SetCursorPos(${a.x},${a.y}) | Out-Null; Start-Sleep -Milliseconds 50\n${one.repeat(a.count)}`;
    }
    case 'scroll': {
      const horizontal = a.direction === 'left' || a.direction === 'right';
      const sign = a.direction === 'up' || a.direction === 'right' ? 1 : -1;
      return `[HoverInput]::SetCursorPos(${a.x},${a.y}) | Out-Null; Start-Sleep -Milliseconds 50\n[HoverInput]::mouse_event(${horizontal ? 0x1000 : 0x0800},0,0,${sign * 120 * a.amount},[UIntPtr]::Zero)\n`;
    }
    case 'type':
      return `$HoverNote = [HoverInput]::Target(${process.pid})\n[HoverInput]::TypeText(${psQuote(a.text)})\n`;
    case 'keys': {
      const named = WIN_VK[a.combo.key];
      const vk = named !== undefined ? String(named) : `([HoverInput]::VkKeyScan([char]${a.combo.key.codePointAt(0)}) -band 0xFF)`;
      const mods = a.combo.modifiers.map((m) => WIN_MODIFIER_VK[m]);
      const downs = mods.map((m) => `[HoverInput]::keybd_event(${m},0,0,[UIntPtr]::Zero)`);
      const ups = [...mods].reverse().map((m) => `[HoverInput]::keybd_event(${m},0,2,[UIntPtr]::Zero)`);
      return `$HoverNote = [HoverInput]::Target(${process.pid})\n$vk = [byte]${vk}\n${[...downs, '[HoverInput]::keybd_event($vk,0,0,[UIntPtr]::Zero)', '[HoverInput]::keybd_event($vk,0,2,[UIntPtr]::Zero)', ...ups].join('\n')}\n`;
    }
    case 'openApp':
      return `Start-Process -FilePath ${psQuote(a.name)}\n`;
  }
}

const winScript = (a: InputAction) => PS_PRELUDE + winBody(a);

// ---------- Linux (X11) ----------

const X_KEYS: Record<string, string> = {
  enter: 'Return', escape: 'Escape', tab: 'Tab', space: 'space', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next',
  '+': 'plus', '-': 'minus', '=': 'equal', ',': 'comma', '.': 'period', '/': 'slash', '\\': 'backslash', ';': 'semicolon', "'": 'apostrophe',
  '[': 'bracketleft', ']': 'bracketright', '`': 'grave',
};
const X_MODIFIERS: Record<Modifier, string> = { cmd: 'super', ctrl: 'ctrl', alt: 'alt', shift: 'shift' };

function linuxCommand(a: InputAction): Command {
  switch (a.type) {
    case 'click':
      return { file: 'xdotool', args: ['mousemove', String(a.x), String(a.y), 'click', '--repeat', String(a.count), '--delay', '80', a.button === 'right' ? '3' : '1'] };
    case 'scroll': {
      const button = { up: '4', down: '5', left: '6', right: '7' }[a.direction];
      return { file: 'xdotool', args: ['mousemove', String(a.x), String(a.y), 'click', '--repeat', String(a.amount), '--delay', '20', button] };
    }
    case 'type':
      return { file: 'xdotool', args: ['type', '--clearmodifiers', '--delay', '8', '--', a.text] };
    case 'keys': {
      const k = a.combo.key;
      const sym = X_KEYS[k] ?? (/^f\d+$/.test(k) ? k.toUpperCase() : /^[a-z0-9]$/.test(k) ? k : undefined);
      if (!sym) throw new Error(`the key "${k}" is not supported on Linux`);
      return { file: 'xdotool', args: ['key', '--clearmodifiers', [...a.combo.modifiers.map((m) => X_MODIFIERS[m]), sym].join('+')] };
    }
    case 'openApp': {
      const bin = a.name.trim().toLowerCase().replace(/\s+/g, '-');
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(bin)) throw new Error(`"${a.name}" is not a launchable application name`);
      return { file: 'gtk-launch', args: [bin] };
    }
  }
}

export function buildCommand(platform: NodeJS.Platform, action: InputAction): Command {
  if (platform === 'darwin') return macCommand(action);
  if (platform === 'win32') return powershell(winScript(action));
  if (platform === 'linux') return linuxCommand(action);
  throw new Error(`Controlling apps is not supported on ${platform}`);
}

function run(cmd: Command, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd.file, cmd.args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
      if (!err) return resolve();
      const reason = (err as NodeJS.ErrnoException).code === 'ENOENT' ? `${cmd.file} is not installed` : stderr.trim().split('\n').pop() || err.message;
      reject(new Error(reason));
    });
  });
}

// Starting PowerShell and compiling the user32 bindings takes around a second.
// Doing that once and keeping the process open makes each later action take
// milliseconds. Actions are sent to it base64-encoded, one per line.
const PS_HOST = `${PS_PRELUDE}[Console]::Out.WriteLine('READY')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  try {
    $HoverNote = ''
    Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)))
    [Console]::Out.WriteLine('OK ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$HoverNote)))
  } catch {
    [Console]::Out.WriteLine('ERR ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$_.Exception.Message)))
  }
}
`;

class WindowsHost {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private waiting: ((line: string) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** Set after a failure, so Hover goes back to one PowerShell per action. */
  broken = false;

  private readLine(timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new Error('The input helper did not answer.'));
      }, timeoutMs);
      this.waiting = (line) => {
        clearTimeout(timer);
        resolve(line);
      };
    });
  }

  start(): Promise<void> {
    if (this.ready) return this.ready;
    const proc = spawn(powershell(PS_HOST).file, powershell(PS_HOST).args, { windowsHide: true });
    this.proc = proc;
    let buffer = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        const waiting = this.waiting;
        this.waiting = null;
        waiting?.(line);
      }
    });
    proc.stderr.resume();
    const gone = () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.ready = null;
      const waiting = this.waiting;
      this.waiting = null;
      waiting?.('ERR');
    };
    proc.on('error', gone);
    proc.on('exit', gone);
    this.ready = this.readLine(20_000).then((line) => {
      if (line !== 'READY') throw new Error('The input helper could not start.');
    });
    this.ready.catch(() => this.stop(true));
    return this.ready;
  }

  /** Runs one action. Resolves with the title of the window that received keystrokes, when there was one. */
  run(script: string): Promise<string> {
    const job = this.queue.then(async () => {
      await this.start();
      const answer = this.readLine(15_000);
      this.proc!.stdin.write(`${Buffer.from(script, 'utf8').toString('base64')}\n`);
      const line = await answer;
      if (line === 'OK' || line.startsWith('OK ')) return Buffer.from(line.slice(3), 'base64').toString('utf8');
      const detail = line.startsWith('ERR ') ? Buffer.from(line.slice(4), 'base64').toString('utf8') : '';
      if (!detail) this.stop(true);
      throw new Error(detail || 'The input helper stopped.');
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  stop(broken = false): void {
    this.broken = this.broken || broken;
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    proc?.stdin.end();
    proc?.kill();
  }
}

const windowsHost = new WindowsHost();

/** Starts the Windows input helper ahead of the first action. Safe to call repeatedly; does nothing elsewhere. */
export function warmUp(platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32' && !windowsHost.broken) void windowsHost.start().catch(() => undefined);
}

/** Stops the Windows input helper. */
export function shutDown(): void {
  windowsHost.stop();
}

/**
 * Performs one action. For keyboard actions on Windows, resolves with the title
 * of the window that received them, so the model is told where its typing went.
 */
export async function perform(action: InputAction, platform: NodeJS.Platform = process.platform): Promise<string | void> {
  if (platform === 'win32' && !windowsHost.broken) {
    try {
      const title = await windowsHost.run(winBody(action));
      return title || undefined;
    } catch (err) {
      // A failure of the action itself is reported; a failure of the helper falls through to the slow path.
      if (!windowsHost.broken) throw err;
    }
  }
  const cmd = buildCommand(platform, action);
  if (platform === 'linux' && action.type === 'openApp') {
    // gtk-launch needs a .desktop id; fall back to running the binary of the same name.
    try {
      await run(cmd);
    } catch {
      await run({ file: 'sh', args: ['-c', 'command -v -- "$1" >/dev/null && (setsid -f "$1" >/dev/null 2>&1 &)', 'sh', cmd.args[0]!] });
    }
    return;
  }
  await run(cmd);
}

/** Whether this machine can be controlled at all, with a reason when it cannot. */
export async function inputControlStatus(platform: NodeJS.Platform = process.platform, env = process.env): Promise<{ ok: boolean; note?: string }> {
  if (platform !== 'linux') return { ok: true };
  if (env.XDG_SESSION_TYPE === 'wayland' || (env.WAYLAND_DISPLAY && !env.DISPLAY)) {
    return { ok: false, note: 'Controlling apps needs an X11 session; Wayland does not allow it.' };
  }
  try {
    await run({ file: 'xdotool', args: ['version'] }, 3000);
    return { ok: true };
  } catch {
    return { ok: false, note: 'Install xdotool to let Hover control apps (e.g. sudo apt install xdotool).' };
  }
}
