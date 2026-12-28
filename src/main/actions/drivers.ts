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
  /** `park` (Windows): the user's pointer is put back where it was as soon as the action is done. */
  | { type: 'click'; x: number; y: number; button: 'left' | 'right'; count: 1 | 2; park?: boolean }
  | { type: 'drag'; x: number; y: number; toX: number; toY: number; park?: boolean }
  | { type: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number; park?: boolean }
  | { type: 'type'; text: string }
  | { type: 'keys'; combo: KeyCombo }
  /** `near`: on Windows, the app's window is moved onto the display holding this rectangle (physical pixels) if it opens elsewhere. */
  | { type: 'openApp'; name: string; near?: { x: number; y: number; width: number; height: number } };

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

const JXA_DRAG = `ObjC.import('CoreGraphics');
function run(argv) {
  var x = Number(argv[0]), y = Number(argv[1]), x2 = Number(argv[2]), y2 = Number(argv[3]);
  var btn = $.kCGMouseButtonLeft;
  var post = function (type, px, py) { $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), type, $.CGPointMake(px, py), btn)); };
  post($.kCGEventMouseMoved, x, y);
  delay(0.05);
  post($.kCGEventLeftMouseDown, x, y);
  delay(0.08);
  for (var i = 1; i <= 10; i++) {
    post($.kCGEventLeftMouseDragged, x + (x2 - x) * i / 10, y + (y2 - y) * i / 10);
    delay(0.015);
  }
  delay(0.08);
  post($.kCGEventLeftMouseUp, x2, y2);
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
    case 'drag':
      return { file: 'osascript', args: ['-l', 'JavaScript', '-e', JXA_DRAG, String(a.x), String(a.y), String(a.toX), String(a.toY)] };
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
using System; using System.Text; using System.Threading; using System.Runtime.InteropServices;
public static class HoverInput {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int left; public int top; public int right; public int bottom; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public int data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromRect(ref RECT r, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO info);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

  const string BLOCKED = "Windows blocked the input. This happens when the target app runs as administrator; Hover cannot control those.";
  static uint hover;
  static IntPtr last = IntPtr.Zero;
  static Timer timer;

  static uint Owner(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
  static uint ThreadOf(IntPtr h) { uint pid; return GetWindowThreadProcessId(h, out pid); }
  static string Title(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }
  static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  // Parts of Windows itself that can hold the foreground for a moment but are never where typing should go:
  // the desktop, the taskbar, the Start menu and search, notifications, the tray overflow, and tool or
  // no-activate pop-ups. A notification has a title ("New notification"), so a title alone does not tell.
  static bool Shellish(IntPtr h) {
    string c = ClassOf(h);
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd" || c == "NotifyIconOverflowWindow" ||
        c == "Windows.UI.Core.CoreWindow" || c == "XamlExplorerHostIslandWindow" || c == "TopLevelWindowForOverflowXamlIsland" || c == "Shell_InputSwitchTopLevelWindow") return true;
    int ex = GetWindowLong(h, -20);
    return (ex & 0x00000080) != 0 || (ex & 0x08000000) != 0; // WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE
  }
  static bool Usable(IntPtr h) { return h != IntPtr.Zero && IsWindow(h) && IsWindowVisible(h) && Owner(h) != hover && !Shellish(h); }

  // Remembers which app the user was last working in, so the keyboard can be
  // handed back to exactly that window after they have clicked or typed in Hover.
  public static void Track(uint hoverPid) {
    hover = hoverPid;
    if (timer != null) return;
    timer = new Timer(delegate {
      // Untitled foreground windows are the taskbar, the tray and pop-ups, not something to type into.
      try {
        IntPtr fg = GetForegroundWindow();
        string now = fg == IntPtr.Zero ? "none" : (Owner(fg) == hover ? "Hover" : Title(fg));
        if (now != seen) { seen = now; Note("front:" + now); }
        if (Usable(fg) && Title(fg).Length > 0) last = fg;
      } catch { }
    }, null, 0, 150);
  }

  // Makes a window the active one and confirms that it happened.
  static bool Activate(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    uint me = GetCurrentThreadId();
    for (int attempt = 0; attempt < 4; attempt++) {
      IntPtr fg = GetForegroundWindow();
      if (fg != IntPtr.Zero && Owner(fg) == Owner(h)) return true;
      uint fgThread = fg == IntPtr.Zero ? 0 : ThreadOf(fg);
      uint target = ThreadOf(h);
      // Windows only lets the thread that owns the keyboard give it away: join it for a moment.
      // Windows only lets the process that sent the last input change the foreground window. On a real
      // desktop that is the user's, so a mouse move of zero distance makes this helper the last sender.
      Nudge();
      bool a = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
      bool b = target != 0 && target != me && target != fgThread && AttachThreadInput(me, target, true);
      BringWindowToTop(h);
      SetForegroundWindow(h);
      if (a) AttachThreadInput(me, fgThread, false);
      if (b) AttachThreadInput(me, target, false);
      Thread.Sleep(70);
    }
    IntPtr now = GetForegroundWindow();
    return now != IntPtr.Zero && Owner(now) == Owner(h);
  }

  // Makes sure keystrokes will go to the user's app, not to Hover's own window,
  // and returns the title of the window that will receive them.
  // Where the app the user is working in sits on the desktop, in physical pixels: "left,top,width,height".
  public static string ActiveRect(uint hoverPid) {
    hover = hoverPid;
    IntPtr h = GetForegroundWindow();
    if (!Usable(h)) h = last;
    RECT r;
    if (!Usable(h) || IsIconic(h) || !GetWindowRect(h, out r)) return "";
    return r.left + "," + r.top + "," + (r.right - r.left) + "," + (r.bottom - r.top);
  }

  // The window in front now, to tell afterwards which window an app opened.
  public static IntPtr Foreground() { return GetForegroundWindow(); }

  // After an app was started: waits for its window to come to the front and, when it opened on another
  // display than the one Hover is on (the rectangle given), moves it there, keeping its size where it fits.
  // That is the display the user is looking at, and the one Hover shows the model and records.
  public static string BringNear(IntPtr before, int x, int y, int w, int h, int waitMs) {
    IntPtr win = IntPtr.Zero;
    for (int waited = 0; waited <= waitMs; waited += 100) {
      IntPtr fg = GetForegroundWindow();
      if (fg != before && Usable(fg)) { win = fg; break; }
      Thread.Sleep(100);
    }
    if (win == IntPtr.Zero) return "";
    RECT want = new RECT { left = x, top = y, right = x + w, bottom = y + h };
    IntPtr target = MonitorFromRect(ref want, 2);
    if (target == IntPtr.Zero || MonitorFromWindow(win, 2) == target) return "";
    var info = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
    if (!GetMonitorInfo(target, ref info)) return "";
    bool max = IsZoomed(win);
    if (max) ShowWindow(win, 9);
    RECT r;
    if (!GetWindowRect(win, out r)) return "";
    RECT a = info.rcWork;
    int ww = Math.Min(r.right - r.left, a.right - a.left), wh = Math.Min(r.bottom - r.top, a.bottom - a.top);
    int nx = a.left + (a.right - a.left - ww) / 2, ny = a.top + (a.bottom - a.top - wh) / 2;
    // SWP_NOZORDER | SWP_NOACTIVATE
    SetWindowPos(win, IntPtr.Zero, nx, ny, ww, wh, 0x0004 | 0x0010);
    if (max) ShowWindow(win, 3);
    return "moved";
  }

  // The window the user is working in, for reading what can be clicked in it. Zero when there is none.
  public static IntPtr Front(uint hoverPid) {
    hover = hoverPid;
    IntPtr h = GetForegroundWindow();
    if (!Usable(h)) h = last;
    return Usable(h) && !IsIconic(h) ? h : IntPtr.Zero;
  }

  static string trace = "";
  static string history = "";
  static string seen = "";
  static void Note(string s) { lock (typeof(HoverInput)) { history += " | " + (Environment.TickCount % 100000) + " " + s; if (history.Length > 1500) history = history.Substring(history.Length - 1500); } }
  // What recent hand-overs of the keyboard saw and did, for diagnosing wrong-window reports.
  public static string Trace() { Note(trace); string h = history; history = ""; return h; }

  // How the last keyboard hand-back went, for the diagnostics log: kept (the user's app already had the
  // keyboard), handed-back, refused (Windows kept another window in front), no-app. Never a title.
  public static string Focus = "";

  public static string Target(uint hoverPid) {
    hover = hoverPid;
    Focus = "kept";
    IntPtr fg = GetForegroundWindow();
    if (trace.Length > 0) Note(trace);
    trace = "front=[" + Title(fg) + (fg != IntPtr.Zero && Owner(fg) == hoverPid ? " (Hover)" : "") + "] lastUsed=[" + (Usable(last) ? Title(last) : "none") + "]";
    // The taskbar or a pop-up in front (after a click on the tray icon, say) counts as no app at all.
    bool shell = fg != IntPtr.Zero && Owner(fg) != hoverPid && (Title(fg).Length == 0 || Shellish(fg)) && fg != last;
    if (fg == IntPtr.Zero || Owner(fg) == hoverPid || shell) {
      IntPtr h = Usable(last) ? last : IntPtr.Zero;
      if (h == IntPtr.Zero) {
        // No history yet: take the first ordinary window behind Hover.
        h = fg == IntPtr.Zero ? IntPtr.Zero : GetWindow(fg, 2);
        while (h != IntPtr.Zero && !(Usable(h) && !IsIconic(h) && Title(h).Length > 0)) h = GetWindow(h, 2);
      }
      trace += " picked=[" + (h == IntPtr.Zero ? "none" : Title(h)) + "]";
      bool done = h != IntPtr.Zero && Activate(h);
      if (h != IntPtr.Zero) trace += " activated=" + done;
      fg = GetForegroundWindow();
      trace += " now=[" + Title(fg) + "]";
      Focus = h == IntPtr.Zero ? "no-app" : done ? "handed-back" : "refused";
      if (fg == IntPtr.Zero || Owner(fg) == hoverPid) throw new Exception("No app has keyboard focus, so nothing was typed. Click inside the target app or field first, then try again.");
    }
    string title = Title(fg);
    if (title.Length > 0) { last = fg; return title; }
    try { return "(untitled window of " + System.Diagnostics.Process.GetProcessById((int)Owner(fg)).ProcessName + ")"; } catch { return "(untitled window)"; }
  }

  static void Send(INPUT input) {
    if (SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT))) == 0) throw new Exception(BLOCKED);
  }
  static void Mouse(uint flags, int data) {
    var input = new INPUT(); input.type = 0; input.u.mi.flags = flags; input.u.mi.data = data; Send(input);
  }
  static void Key(ushort vk, ushort scan, uint flags) {
    var input = new INPUT(); input.type = 1; input.u.ki.vk = vk; input.u.ki.scan = scan; input.u.ki.flags = flags; Send(input);
  }
  // A mouse move of zero distance: a real input event that changes nothing on screen. Blocked only
  // when an app running as administrator is in front, which the next step reports anyway.
  static void Nudge() { try { Mouse(0x0001u, 0); } catch { } }

  // Ctrl or Shift still held down (from a shortcut the user just pressed) would turn typed letters into
  // shortcuts in the app. Alt and the Windows key are left alone: letting them go on their own opens a menu.
  static void ReleaseModifiers() {
    foreach (int vk in new int[] { 0x11, 0x10 }) { if ((GetAsyncKeyState(vk) & 0x8000) != 0) Vk((ushort)vk, true); }
  }

  // A real key press, with the hardware scan code that some apps insist on.
  static void Vk(ushort vk, bool up) {
    bool extended = (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B;
    Key(vk, (ushort)MapVirtualKey(vk, 0), (uint)((up ? 2 : 0) | (extended ? 1 : 0)));
  }

  // Moves the pointer, checks it arrived and what is under it, and returns that window's title.
  static IntPtr MoveTo(int x, int y, uint hoverPid) {
    hover = hoverPid;
    SetCursorPos(x, y);
    Thread.Sleep(20);
    POINT p;
    if (!GetCursorPos(out p) || Math.Abs(p.x - x) > 2 || Math.Abs(p.y - y) > 2) {
      SetCursorPos(x, y); Thread.Sleep(40);
      if (!GetCursorPos(out p) || Math.Abs(p.x - x) > 2 || Math.Abs(p.y - y) > 2) throw new Exception("The pointer could not be moved to that position.");
    }
    // SetCursorPos alone sends no input event: apps that track the pointer through input (browsers,
    // Electron apps, games) may not notice it arrived and ignore the press. A zero move tells them.
    Nudge();
    Thread.Sleep(20);
    IntPtr root = GetAncestor(WindowFromPoint(p), 2);
    if (root != IntPtr.Zero && Owner(root) == hoverPid) throw new Exception("Hover's own window is covering that spot. Ask the user to move Hover, or use the keyboard instead.");
    return root;
  }

  // Where the user's pointer was before Hover borrowed it, to put it back afterwards.
  static POINT parked; static bool hasParked;
  public static void Park() { hasParked = GetCursorPos(out parked); }
  public static void Unpark() { if (hasParked) { Thread.Sleep(30); SetCursorPos(parked.x, parked.y); hasParked = false; } }

  public static string Click(int x, int y, bool right, int count, uint hoverPid) {
    IntPtr root = MoveTo(x, y, hoverPid);
    for (int i = 0; i < count; i++) {
      Mouse(right ? 0x0008u : 0x0002u, 0);
      Thread.Sleep(30);
      Mouse(right ? 0x0010u : 0x0004u, 0);
      // The gap between the two presses of a double-click; after the last one, a moment for the app to react.
      Thread.Sleep(i + 1 < count ? 70 : 30);
    }
    // The click normally makes that window the active one; remember it for the typing that follows.
    if (Usable(root)) last = root;
    return root == IntPtr.Zero ? "" : Title(root);
  }

  // Press, move in small steps so the app sees a real drag, release. The button is always let go.
  public static string Drag(int x, int y, int x2, int y2, uint hoverPid) {
    IntPtr root = MoveTo(x, y, hoverPid);
    Mouse(0x0002u, 0);
    try {
      Thread.Sleep(80);
      for (int i = 1; i <= 10; i++) {
        SetCursorPos(x + (x2 - x) * i / 10, y + (y2 - y) * i / 10);
        Mouse(0x0001u, 0);
        Thread.Sleep(15);
      }
      Thread.Sleep(80);
    } finally {
      Mouse(0x0004u, 0);
    }
    Thread.Sleep(50);
    if (Usable(root)) last = root;
    return root == IntPtr.Zero ? "" : Title(root);
  }

  public static string Scroll(int x, int y, bool horizontal, int amount, uint hoverPid) {
    IntPtr root = MoveTo(x, y, hoverPid);
    Mouse(horizontal ? 0x1000u : 0x0800u, amount);
    return root == IntPtr.Zero ? "" : Title(root);
  }

  public static void Chord(int[] modifiers, int key) {
    ReleaseModifiers();
    foreach (int m in modifiers) { Vk((ushort)m, false); Thread.Sleep(15); }
    Vk((ushort)key, false); Thread.Sleep(30); Vk((ushort)key, true);
    for (int i = modifiers.Length - 1; i >= 0; i--) { Thread.Sleep(15); Vk((ushort)modifiers[i], true); }
  }

  // The key that produces a character on the current keyboard layout.
  public static int CharKey(char c) { return VkKeyScan(c) & 0xFF; }

  // Types text as Unicode key events: works with any characters and any keyboard layout.
  public static void TypeText(string text) {
    // If another app comes to the front part-way, the rest would go to the wrong place: stop there.
    ReleaseModifiers();
    uint app = Owner(GetForegroundWindow());
    int typed = 0;
    foreach (char c in text.Replace("\\r\\n", "\\n")) {
      if (typed > 0 && typed % 8 == 0 && Owner(GetForegroundWindow()) != app) throw new Exception("Stopped typing after " + typed + " characters: another app came to the front. The rest was not typed.");
      typed++;
      if (c == '\\n') { Vk(0x0D, false); Vk(0x0D, true); }
      else if (c == '\\t') { Vk(0x09, false); Vk(0x09, true); }
      else { Key(0, c, 4); Key(0, c, 6); }
      // Windows 11 Notepad drops characters sent closer together than this.
      Thread.Sleep(10);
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
  // The pointer is borrowed for the action and put back even when the action fails.
  if ((a.type === 'click' || a.type === 'drag' || a.type === 'scroll') && a.park) {
    return `[HoverInput]::Park()\ntry {\n${winAct({ ...a, park: false })}} finally { [HoverInput]::Unpark() }\n`;
  }
  return winAct(a);
}

function winAct(a: InputAction): string {
  const pid = process.pid;
  switch (a.type) {
    case 'click':
      return `$HoverNote = [HoverInput]::Click(${a.x}, ${a.y}, $${a.button === 'right'}, ${a.count}, ${pid})\n`;
    case 'drag':
      return `$HoverNote = [HoverInput]::Drag(${a.x}, ${a.y}, ${a.toX}, ${a.toY}, ${pid})\n`;
    case 'scroll': {
      const horizontal = a.direction === 'left' || a.direction === 'right';
      const sign = a.direction === 'up' || a.direction === 'right' ? 1 : -1;
      return `$HoverNote = [HoverInput]::Scroll(${a.x}, ${a.y}, $${horizontal}, ${sign * 120 * a.amount}, ${pid})\n`;
    }
    case 'type':
      return `$HoverNote = [HoverInput]::Target(${pid})\n[HoverInput]::TypeText(${psQuote(a.text)})\n`;
    case 'keys': {
      const named = WIN_VK[a.combo.key];
      const key = named !== undefined ? String(named) : `[HoverInput]::CharKey([char]${a.combo.key.codePointAt(0)})`;
      const mods = a.combo.modifiers.map((m) => WIN_MODIFIER_VK[m]);
      return `$HoverNote = [HoverInput]::Target(${pid})\n[HoverInput]::Chord([int[]]@(${mods.join(',')}), ${key})\n`;
    }
    case 'openApp': {
      // A program on the path ("notepad") starts directly. Most installed apps ("Google Chrome",
      // "Calculator") are only known to the Start menu: find the closest name there and start it
      // through its app ID, as the Start menu does. The name is passed as data, never as code.
      const name = psQuote(a.name);
      const near = a.near && [a.near.x, a.near.y, a.near.width, a.near.height].every(Number.isFinite) ? [a.near.x, a.near.y, a.near.width, a.near.height].map(Math.round) : null;
      return `$HoverApp = ${name}
$HoverBefore = [HoverInput]::Foreground()
try { Start-Process -FilePath $HoverApp } catch {
  $HoverLike = '*' + [Management.Automation.WildcardPattern]::Escape($HoverApp) + '*'
  # Reading the Start menu takes a second or two: keep the list, and read it again only when the name is not in it.
  $HoverPick = { @($HoverStartApps | Where-Object { $_.Name -like $HoverLike } | Sort-Object @{ Expression = { $_.Name -ne $HoverApp } }, @{ Expression = { $_.Name.Length } }) | Select-Object -First 1 }
  $HoverFound = $null
  if ($null -ne (Get-Variable -Name HoverStartApps -Scope Global -ErrorAction SilentlyContinue)) { $HoverFound = & $HoverPick }
  if ($null -eq $HoverFound) { $global:HoverStartApps = @(Get-StartApps); $HoverFound = & $HoverPick }
  if ($null -eq $HoverFound) { throw ('No app named "' + $HoverApp + '" was found on this PC or in the Start menu.') }
  Start-Process -FilePath ('shell:AppsFolder\\' + $HoverFound.AppID)
  $HoverNote = $HoverFound.Name
}
${near ? `[void][HoverInput]::BringNear($HoverBefore, ${near.join(', ')}, 3000)
` : ''}`;
    }
  }
}

let focusListener: ((result: string) => void) | null = null;

/** Windows: called after each keyboard hand-back with how it went (kept, handed-back, refused, no-app). */
export function onFocusResult(listener: ((result: string) => void) | null): void {
  focusListener = listener;
}

async function reportFocus(): Promise<void> {
  if (!focusListener) return;
  const result = await windowsHost.run('$HoverNote = [HoverInput]::Focus\n').catch(() => '');
  if (/^[a-z-]{1,20}$/.test(result)) focusListener(result);
}

/** Hands the keyboard back to the app the user was in. */
const WIN_RELEASE = `[HoverInput]::Target(${process.pid}) | Out-Null\n`;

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
    case 'drag': {
      // Press, move in small steps so the app sees a real drag, release.
      const args = ['mousemove', String(a.x), String(a.y), 'sleep', '0.05', 'mousedown', '1', 'sleep', '0.08'];
      for (let i = 1; i <= 8; i++) args.push('mousemove', String(Math.round(a.x + ((a.toX - a.x) * i) / 8)), String(Math.round(a.y + ((a.toY - a.y) * i) / 8)), 'sleep', '0.015');
      return { file: 'xdotool', args: [...args, 'sleep', '0.08', 'mouseup', '1'] };
    }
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

// Reads, through Windows UI Automation, the controls of the window the user is
// working in: what kind each is, its name and where it is. A model that picks
// one of these by number does not have to estimate a position on a picture.
// Only names and positions are read, never the contents of a field. Compiled
// separately, so that if it cannot be built the mouse and keyboard still work.
const PS_SEE = `$HoverSeeOk = $false
try {
Add-Type -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition @"
using System; using System.Text; using System.Threading; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Windows; using System.Windows.Automation;
public static class HoverSee {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  static int busy;

  // A slow app must not hold up the screenshot: after the time limit, whatever was found so far is returned.
  public static string List(IntPtr front, uint hoverPid, int max, int timeoutMs) {
    if (front == IntPtr.Zero) return "";
    if (Interlocked.Exchange(ref busy, 1) == 1) return "";
    var lines = new List<string>();
    var t = new Thread(delegate() { try { Scan(front, hoverPid, max, lines); } catch { } finally { busy = 0; } });
    t.IsBackground = true;
    t.Start();
    t.Join(timeoutMs);
    lock (lines) { return String.Join("|", lines.ToArray()); }
  }

  static string Clean(string s) {
    if (s == null) return "";
    var b = new StringBuilder();
    foreach (char c in s) { if (b.Length >= 80) break; b.Append(c < ' ' || c == '|' || c == 127 ? ' ' : c); }
    return b.ToString().Trim();
  }

  static void Scan(IntPtr front, uint hoverPid, int max, List<string> lines) {
    uint pid; GetWindowThreadProcessId(front, out pid);
    ControlType[] kinds = { ControlType.Button, ControlType.Hyperlink, ControlType.MenuItem, ControlType.TabItem, ControlType.ListItem, ControlType.TreeItem, ControlType.CheckBox, ControlType.RadioButton, ControlType.ComboBox, ControlType.Edit, ControlType.SplitButton, ControlType.DataItem };
    var types = new Condition[kinds.Length];
    for (int i = 0; i < kinds.Length; i++) types[i] = new PropertyCondition(AutomationElement.ControlTypeProperty, kinds[i]);
    var want = new AndCondition(new PropertyCondition(AutomationElement.IsOffscreenProperty, false), new PropertyCondition(AutomationElement.IsEnabledProperty, true), new OrCondition(types));
    var cache = new CacheRequest();
    cache.Add(AutomationElement.NameProperty); cache.Add(AutomationElement.ControlTypeProperty); cache.Add(AutomationElement.BoundingRectangleProperty); cache.Add(AutomationElement.NativeWindowHandleProperty);
    using (cache.Activate()) {
      // The front window, and the app's other windows: its open menus and drop-downs are windows of their own.
      var tops = new List<AutomationElement>();
      var handles = new List<int>();
      try {
        foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ProcessIdProperty, (int)pid))) {
          tops.Add(w); handles.Add(w.Cached.NativeWindowHandle);
        }
      } catch { }
      if (!handles.Contains(front.ToInt32())) { tops.Add(AutomationElement.FromHandle(front)); handles.Add(front.ToInt32()); }
      var seen = new HashSet<string>();
      for (int n = 0; n < tops.Count && n < 6; n++) {
        AutomationElementCollection found;
        try { found = tops[n].FindAll(TreeScope.Descendants, want); } catch { continue; }
        foreach (AutomationElement e in found) {
          try {
            Rect r = e.Cached.BoundingRectangle;
            if (r.IsEmpty || r.Width < 4 || r.Height < 4) continue;
            POINT p; p.x = (int)(r.Left + r.Width / 2); p.y = (int)(r.Top + r.Height / 2);
            // Skip what another window covers: only what is actually under that point can be clicked.
            IntPtr root = GetAncestor(WindowFromPoint(p), 2);
            uint owner; GetWindowThreadProcessId(root, out owner);
            if (root.ToInt32() != handles[n] && owner != hoverPid) continue;
            string kind = e.Cached.ControlType.ProgrammaticName.Replace("ControlType.", "");
            string name = Clean(e.Cached.Name);
            if (name.Length == 0 && kind != "Edit" && kind != "ComboBox" && kind != "CheckBox") continue;
            string where = (int)r.Left + "," + (int)r.Top + "," + (int)r.Width + "," + (int)r.Height;
            if (!seen.Add(where)) continue;
            lock (lines) { lines.Add(kind + "," + where + "," + name); if (lines.Count >= max) return; }
          } catch { }
        }
      }
    }
  }
}
"@
$HoverSeeOk = $true
} catch { }
`;

// Starting PowerShell and compiling the user32 bindings takes around a second.
// Doing that once and keeping the process open makes each later action take
// milliseconds. Actions are sent to it base64-encoded, one per line.
// The bindings are too long for a command line, so the process starts with only
// this loop and receives them as its first two jobs.
// Screenshots straight from the screen through GDI. Electron's own capture (desktopCapturer) takes
// about three seconds per picture on some PCs; this takes a few dozen milliseconds. A window that
// asks to be left out of captures, as Hover's does, is left out here too. Compiled on its own, so
// that if it cannot be built, Hover falls back to Electron's capture.
const PS_SHOT = `$HoverShotOk = $false
try {
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.IO; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Imaging;
public static class HoverShot {
  static ImageCodecInfo jpeg;
  // Part of the desktop in physical pixels, scaled to the size asked for, as a JPEG in base64.
  public static string Capture(int x, int y, int w, int h, int outW, int outH) {
    if (jpeg == null) foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpeg = c;
    using (var full = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
      Bitmap shown = full;
      if (outW != w || outH != h) {
        shown = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(shown)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.CompositingQuality = CompositingQuality.HighSpeed;
          using (var wrap = new ImageAttributes()) {
            wrap.SetWrapMode(WrapMode.TileFlipXY);
            g.DrawImage(full, new Rectangle(0, 0, outW, outH), 0, 0, w, h, GraphicsUnit.Pixel, wrap);
          }
        }
      }
      try {
        var p = new EncoderParameters(1);
        p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L);
        using (var ms = new MemoryStream()) { shown.Save(ms, jpeg, p); return Convert.ToBase64String(ms.ToArray()); }
      } finally {
        if (shown != full) shown.Dispose();
      }
    }
  }
}
"@
$HoverShotOk = $true
} catch { }
`;

const PS_SETUP = [`${PS_PRELUDE}[HoverInput]::Track(${process.pid})\n`, PS_SEE, PS_SHOT];
const PS_HOST = `${PS_STRICT}[Console]::Out.WriteLine('READY')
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
    this.ready = (async () => {
      if ((await this.readLine(20_000)) !== 'READY') throw new Error('The input helper could not start.');
      for (const part of PS_SETUP) {
        const answer = this.readLine(30_000);
        proc.stdin.write(`${Buffer.from(part, 'utf8').toString('base64')}\n`);
        if (!(await answer).startsWith('OK')) throw new Error('The input helper could not start.');
      }
    })();
    this.ready.catch(() => this.stop(true));
    return this.ready;
  }

  /** Runs one action. Resolves with the title of the window that received keystrokes, when there was one. */
  run(script: string, timeoutMs = 15_000): Promise<string> {
    const job = this.queue.then(async () => {
      await this.start();
      const answer = this.readLine(timeoutMs);
      this.proc!.stdin.write(`${Buffer.from(script, 'utf8').toString('base64')}\n`);
      let line: string;
      try {
        line = await answer;
      } catch (err) {
        // The helper is still busy with this job, and its late answer would be taken as the next job's.
        // Start a fresh one instead: answers stay in step, and whatever it was still doing stops.
        this.stop();
        throw err;
      }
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

/**
 * Windows: gives the keyboard back to the app the user was working in, when
 * Hover's own window has it. Resolves false when that could not be done here.
 */
export async function releaseKeyboard(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform !== 'win32' || windowsHost.broken) return false;
  try {
    await windowsHost.run(WIN_RELEASE);
    return true;
  } catch {
    return false;
  } finally {
    await reportFocus();
  }
}

/**
 * Windows: the bounds, in physical pixels, of the window the user is working
 * in. Null elsewhere, or when there is none or the helper is not available.
 */
export async function activeWindowRect(platform: NodeJS.Platform = process.platform): Promise<{ x: number; y: number; width: number; height: number } | null> {
  if (platform !== 'win32' || windowsHost.broken) return null;
  try {
    const [x = NaN, y = NaN, width = NaN, height = NaN] = (await windowsHost.run(`$HoverNote = [HoverInput]::ActiveRect(${process.pid})\n`)).split(',').map(Number);
    return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null;
  } catch {
    return null;
  }
}

/** Something in the front window that can be clicked: its kind, its name and its bounds in physical pixels. */
export interface ScreenElement {
  kind: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const ELEMENT_KINDS: Record<string, string> = {
  Button: 'button', SplitButton: 'button', Hyperlink: 'link', MenuItem: 'menu item', TabItem: 'tab', ListItem: 'list item', TreeItem: 'tree item',
  CheckBox: 'checkbox', RadioButton: 'radio button', ComboBox: 'drop-down', Edit: 'text box', DataItem: 'row',
};

/** Reads the helper's answer: entries separated by "|", each "Kind,left,top,width,height,name". */
export function parseElements(text: string): ScreenElement[] {
  const out: ScreenElement[] = [];
  for (const entry of text.split('|')) {
    const m = /^(\w+),(-?\d+),(-?\d+),(\d+),(\d+),(.*)$/.exec(entry);
    const kind = m && ELEMENT_KINDS[m[1]!];
    if (!m || !kind) continue;
    out.push({ kind, x: Number(m[2]), y: Number(m[3]), width: Number(m[4]), height: Number(m[5]), name: m[6]!.replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/**
 * Windows: the buttons, links, fields and other controls of the window the
 * user is working in, with their bounds in physical pixels. Null elsewhere or
 * when they cannot be read; an empty list when the app does not describe itself.
 */
export async function listElements(platform: NodeJS.Platform = process.platform): Promise<ScreenElement[] | null> {
  if (platform !== 'win32' || windowsHost.broken) return null;
  try {
    const pid = process.pid;
    const answer = await windowsHost.run(`$HoverNote = if ($HoverSeeOk) { [HoverSee]::List([HoverInput]::Front(${pid}), ${pid}, 90, 700) } else { '?' }\n`);
    return answer === '?' ? null : parseElements(answer);
  } catch {
    return null;
  }
}

/**
 * Windows: a picture of part of the desktop (physical pixels), scaled to the size given, as JPEG.
 * Null elsewhere, or when the helper cannot take it; the caller then uses Electron's capture.
 */
export async function captureRect(rect: { x: number; y: number; width: number; height: number }, out: { width: number; height: number }, platform: NodeJS.Platform = process.platform): Promise<Buffer | null> {
  if (platform !== 'win32' || windowsHost.broken) return null;
  const n = [rect.x, rect.y, rect.width, rect.height, out.width, out.height].map(Math.round);
  if (n.some((v) => !Number.isFinite(v)) || n[2]! < 1 || n[3]! < 1 || n[4]! < 1 || n[5]! < 1) return null;
  try {
    const b64 = await windowsHost.run(`$HoverNote = if ($HoverShotOk) { [HoverShot]::Capture(${n.join(', ')}) } else { '' }\n`);
    if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
    return Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
}

/** Stops the Windows input helper. */
export function shutDown(): void {
  windowsHost.stop();
}

/** How long the helper may take for an action: typing takes about 25 ms a character on a slow PC, so long text gets longer. */
export function helperTimeout(action: InputAction): number {
  // End-to-end test of a job that takes too long: a short limit for typing.
  const forced = process.env.HOVER_E2E ? Number(process.env.HOVER_E2E_TYPE_TIMEOUT_MS) : 0;
  if (action.type === 'type' && forced > 0) return forced;
  return action.type === 'type' ? 15_000 + 40 * [...action.text].length : 15_000;
}

/**
 * Performs one action. On Windows, resolves with the title of the window that
 * was clicked or that received the keystrokes, so the model is told where its
 * input actually went.
 */
export async function perform(action: InputAction, platform: NodeJS.Platform = process.platform): Promise<string | void> {
  if (platform === 'win32' && !windowsHost.broken) {
    const keyboard = action.type === 'type' || action.type === 'keys';
    try {
      const title = await windowsHost.run(winBody(action), helperTimeout(action));
      if (keyboard) await reportFocus();
      if (process.env.HOVER_E2E && (action.type === 'type' || action.type === 'keys')) {
        console.error(`[input] ${await windowsHost.run('$HoverNote = [HoverInput]::Trace()\n').catch(() => 'no trace')}`);
      }
      return title || undefined;
    } catch (err) {
      // A failure of the action itself is reported; a failure of the helper falls through to the slow path.
      if (!windowsHost.broken) {
        if (keyboard) await reportFocus();
        throw err;
      }
    }
  }
  if (process.env.HOVER_E2E && platform === 'win32') console.error('[input] helper unavailable, one process per action');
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
