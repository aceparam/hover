import { createHash } from 'node:crypto';
import { type BrowserWindow, desktopCapturer, nativeImage, screen, systemPreferences } from 'electron';
import { activeWindowRect, captureRect } from './actions/drivers';
import { type CaptureMethod, CapturePicker } from './capturePick';
import { capSize, chooseDisplay, drawRing, fitSize, greyCopy, type ImageLimit, LOOK_WIDTH, matchSource, orderDisplays, type Rect, type ScreenFrame, toImagePoint } from './actions/geometry';
import { type ImageData, UserFacingError } from './providers/types';

export interface Capture {
  image: ImageData;
  frame: ScreenFrame;
  /** Which display this is, counting from 1 from the left, and how many there are. */
  display: { index: number; count: number };
  /** True when the requested click marker was drawn on the image. */
  marked: boolean;
  /** A small grey copy of the whole display, for telling whether the screen changed. Absent for an enlarged part. */
  look?: Uint8Array;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Captures one display, already scaled to the size sent to the model: the one
 * asked for, else the one with the app the user is working in (Windows), else
 * the one under the pointer. Hover's own window is excluded: on macOS and Windows through content
 * protection, on Linux by hiding it for the moment of the capture.
 */
export interface CaptureOptions {
  /** Longest edge of the image in pixels. Default: the largest size models take without resizing. */
  maxEdge?: number;
  /** A tighter size limit for models that would otherwise resize the picture themselves. */
  limit?: ImageLimit;
  /** JPEG quality, 1-100. */
  quality?: number;
  /** Linux only: skip hiding Hover's window. Used for continuous capture, where hiding would make it flicker. */
  keepWindow?: boolean;
  /** Capture this display (1 = leftmost) instead of the one the user is working on. */
  display?: number;
  /** A desktop point (where the last click landed) to ring on the image, when it is on this display. */
  mark?: { x: number; y: number };
  /** Show only this part of the display (desktop points), enlarged, taken from the display's full resolution. */
  region?: Rect;
  /** Also return a small grey copy of the picture, to compare with the next one. */
  look?: boolean;
}

/** The window the user is working in, in desktop points, where the system can tell us. */
async function activeWindow(): Promise<Electron.Rectangle | null> {
  const rect = await activeWindowRect();
  if (!rect) return null;
  try {
    return screen.screenToDipRect(null, rect);
  } catch {
    return null;
  }
}

/** A display as captured, before it is cropped, marked and encoded for the model. */
interface Grab {
  thumb: Electron.NativeImage;
  bounds: Rect;
  region: Rect | null;
  limit?: ImageLimit;
  display: { index: number; count: number };
  look?: Uint8Array;
}

const picker = new CapturePicker();
/** Set only by the end-to-end check, to take a screenshot one particular way. */
let forced: CaptureMethod | null = null;

/** Starts from the speeds an earlier run measured on this computer. */
export function seedCaptureSpeeds(avg: Partial<Record<CaptureMethod, unknown>>): void {
  picker.seed(avg);
}

/** How long each way of taking a screenshot has been taking, for the diagnostics log. */
export function captureSpeeds(): Record<CaptureMethod, number | undefined> {
  return picker.averages();
}

async function grab(win: BrowserWindow | null, options: CaptureOptions): Promise<Grab> {
  const all = screen.getAllDisplays();
  const ordered = orderDisplays(all);
  const index = chooseDisplay(ordered, {
    requested: options.display,
    activeWindow: options.display === undefined && ordered.length > 1 ? await activeWindow() : null,
    cursor: screen.getCursorScreenPoint(),
  });
  const display = ordered[index];
  if (!display) throw new UserFacingError('Hover could not find a display to capture.');
  const full = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  let size = fitSize(full.width, full.height);
  size = capSize(size, options.limit);
  // An enlarged part is cut from the display at its full resolution, which holds more detail than the usual picture.
  const region = options.region ? clip(options.region, display.bounds) : null;
  if (region) size = full;
  if (options.maxEdge && Math.max(size.width, size.height) > options.maxEdge) {
    const k = options.maxEdge / Math.max(size.width, size.height);
    size = { width: Math.round(size.width * k), height: Math.round(size.height * k) };
  }

  // Windows: straight from the screen through the input helper when that has been the quicker way here.
  const method = forced ?? (process.platform === 'win32' && !process.env.HOVER_E2E_ELECTRON_CAPTURE ? picker.pick() : 'electron');
  if (method === 'quick') {
    const began = Date.now();
    const quick = await windowsShot(display, size);
    if (quick) {
      if (!forced) picker.record('quick', Date.now() - began);
      return finishGrab(quick, display, region, options, index, ordered.length);
    }
    if (!forced) picker.fail('quick');
  }
  const electronBegan = Date.now();
  // End-to-end test of a computer where Electron's screenshots are slow, as they are on some.
  const slowBy = Number(process.env.HOVER_E2E_SLOW_ELECTRON_MS);
  if (process.env.HOVER_E2E && slowBy > 0 && !forced) await delay(slowBy);

  const hideForCapture = !options.keepWindow && process.platform === 'linux' && win !== null && !win.isDestroyed() && win.isVisible();
  if (hideForCapture) {
    win.hide();
    await delay(150);
  }
  let sources: Electron.DesktopCapturerSource[];
  try {
    sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  } catch {
    throw new UserFacingError(screenPermissionHelp());
  } finally {
    if (hideForCapture && !win.isDestroyed()) win.showInactive();
  }

  if (sources.length === 0) throw new UserFacingError(screenPermissionHelp());
  const found = matchSource(
    sources.map((s) => s.display_id),
    all.map((d) => d.id),
    display.id,
  );
  // Never show the model one display while clicks are mapped onto another.
  if (found < 0) throw new UserFacingError('Hover could not tell which display it captured. Try again with the pointer on the display you are working on.');
  const thumb = sources[found]!.thumbnail;
  if (thumb.isEmpty()) throw new UserFacingError(screenPermissionHelp());
  // Hiding the window on Linux is not part of the capture's own time.
  if (!forced) picker.record('electron', Date.now() - electronBegan - (hideForCapture ? 150 : 0));
  return finishGrab(thumb, display, region, options, index, ordered.length);
}

function finishGrab(thumb: Electron.NativeImage, display: Electron.Display, region: Rect | null, options: CaptureOptions, index: number, count: number): Grab {
  let look: Uint8Array | undefined;
  if (options.look && !region) {
    try {
      look = greyCopy(thumb.resize({ width: LOOK_WIDTH, quality: 'good' }).toBitmap());
    } catch {
      /* without it the change check is simply skipped */
    }
  }
  return { thumb, bounds: display.bounds, region, limit: options.limit, display: { index: index + 1, count }, look };
}

/** Windows: the display as a picture of the given size, taken by the input helper. Null when it cannot. */
async function windowsShot(display: Electron.Display, size: { width: number; height: number }): Promise<Electron.NativeImage | null> {
  if (process.platform !== 'win32') return null;
  let physical: Rect;
  try {
    physical = screen.dipToScreenRect(null, display.bounds);
  } catch {
    return null;
  }
  const jpeg = await captureRect(physical, size);
  if (!jpeg) return null;
  const image = nativeImage.createFromBuffer(jpeg);
  const got = image.getSize();
  // Anything other than exactly the size asked for means something went wrong: use Electron's capture.
  return !image.isEmpty() && got.width === size.width && got.height === size.height ? image : null;
}

/** Crops, marks and encodes a grabbed display into the picture sent to the model. */
function finish(g: Grab, options: { mark?: { x: number; y: number }; quality?: number }): Capture {
  const thumb = g.thumb;
  let shown = thumb;
  let bounds: Rect = g.bounds;
  const region = g.region;
  if (region) {
    const got = thumb.getSize();
    const kx = got.width / g.bounds.width;
    const ky = got.height / g.bounds.height;
    const cut = {
      x: Math.round((region.x - g.bounds.x) * kx),
      y: Math.round((region.y - g.bounds.y) * ky),
      width: Math.max(1, Math.round(region.width * kx)),
      height: Math.max(1, Math.round(region.height * ky)),
    };
    // Enlarged up to four times, but never beyond what the model takes without resizing it again.
    const target = capSize(fitSize(cut.width * 4, cut.height * 4), g.limit);
    shown = thumb.crop(cut).resize({ width: target.width, height: target.height, quality: 'best' });
    bounds = region;
    if (shown.isEmpty()) throw new UserFacingError('Hover could not enlarge that part of the screen.');
  }
  const actual = shown.getSize();
  const frame: ScreenFrame = { image: actual, bounds };
  let picture = shown;
  let marked = false;
  const at = options.mark ? toImagePoint(frame, options.mark.x, options.mark.y) : null;
  if (at) {
    try {
      const pixels = shown.toBitmap();
      if (pixels.length === actual.width * actual.height * 4) {
        drawRing(pixels, actual.width, actual.height, at.x, at.y);
        picture = nativeImage.createFromBitmap(pixels, { width: actual.width, height: actual.height });
        marked = !picture.isEmpty();
        if (!marked) picture = shown;
      }
    } catch {
      /* the plain screenshot is still useful */
    }
  }
  return {
    image: { mediaType: 'image/jpeg', base64: picture.toJPEG(options.quality ?? 80).toString('base64') },
    frame,
    marked,
    look: g.look,
    display: g.display,
  };
}

export async function captureScreen(win: BrowserWindow | null, options: CaptureOptions = {}): Promise<Capture> {
  return finish(await grab(win, options), options);
}

/** Live mode: make the cheap visual fingerprint first and encode only frames actually sent.
 * Keep the same display and dimensions; the closure encodes this exact grab, never a later capture.
 * No screenshot is retained by the caller after the frame has been sent. */
export async function captureLiveFrame(win: BrowserWindow | null, options: CaptureOptions = {}) {
  const g = await grab(win, { ...options, look: true, keepWindow: true });
  // Hash the full thumbnail, not the tiny greyscale look: a small changed
  // control still deserves a new frame. No bitmap or digest leaves the app.
  let fingerprint: string | undefined;
  try { fingerprint = createHash('sha256').update(g.thumb.toBitmap()).digest('hex'); }
  catch { /* Fall back to the existing exact JPEG comparison. */ }
  return {
    frame: { image: g.thumb.getSize(), bounds: g.bounds },
    display: g.display,
    look: g.look,
    fingerprint,
    imageForSend: (): ImageData => finish(g, options).image,
  };
}

/** A quick look at a display: only the small grey copy, with the picture itself encoded later if it is wanted. */
export interface Glance {
  look?: Uint8Array;
  /** The full screenshot of exactly this moment, as captureScreen would have made it. */
  shot(mark?: { x: number; y: number }): Capture;
}

/**
 * Captures a display without encoding it: cheap enough to repeat every few
 * dozen milliseconds while waiting for the screen to settle. The look is made
 * exactly as captureScreen makes it, so the two can be compared. When the
 * settled frame is wanted, shot() encodes it without capturing again.
 */
export async function glanceScreen(win: BrowserWindow | null, options: Omit<CaptureOptions, 'region' | 'look' | 'mark' | 'keepWindow'> = {}): Promise<Glance> {
  await hideWhileWatching(win);
  const g = await grab(win, { ...options, look: true, keepWindow: true });
  return { look: g.look, shot: (mark) => finish(g, { mark, quality: options.quality }) };
}

/** How long Hover's window stays hidden after the last quick look on Linux. */
const WATCH_HIDE_MS = 300;
let watchTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenForWatch = false;

/**
 * Linux has no way to leave Hover's window out of a capture, so it is hidden.
 * Quick looks come a few dozen milliseconds apart: the window stays hidden
 * until they stop, instead of blinking (and waiting for it to vanish) for each.
 * A window the user had hidden themselves is never shown.
 */
async function hideWhileWatching(win: BrowserWindow | null): Promise<void> {
  if (process.platform !== 'linux' || !win || win.isDestroyed()) return;
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = null;
  if (win.isVisible()) {
    win.hide();
    hiddenForWatch = true;
    await delay(150);
  }
  if (!hiddenForWatch) return;
  watchTimer = setTimeout(() => {
    watchTimer = null;
    hiddenForWatch = false;
    if (!win.isDestroyed()) win.showInactive();
  }, WATCH_HIDE_MS);
}

/** The part of a rectangle that lies inside another, at least one point wide and high. */
function clip(r: Rect, inside: Rect): Rect {
  const x = Math.min(Math.max(r.x, inside.x), inside.x + inside.width - 1);
  const y = Math.min(Math.max(r.y, inside.y), inside.y + inside.height - 1);
  return { x, y, width: Math.max(1, Math.min(r.width, inside.x + inside.width - x)), height: Math.max(1, Math.min(r.height, inside.y + inside.height - y)) };
}

function screenPermissionHelp(): string {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    return 'Hover cannot see the screen yet. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording, then try again.';
  }
  return 'Hover could not capture the screen.';
}

/**
 * End-to-end check (Windows): takes the display under Hover's window both ways, the quick way and
 * through Electron, which leaves Hover out. If the quick picture showed Hover's window, the area it
 * covers would differ. Returns how long each took and the mean grey difference over that area.
 */
export async function compareCaptures(win: BrowserWindow): Promise<{ quickMs: number; electronMs: number; diff: number } | null> {
  const bounds = win.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const ordered = orderDisplays(screen.getAllDisplays());
  const index = ordered.findIndex((d) => d.id === display.id);
  const timed = async (method: CaptureMethod) => {
    forced = method;
    const began = Date.now();
    try {
      return { shot: await captureScreen(win, { display: index + 1, look: true }), ms: Date.now() - began };
    } finally {
      forced = null;
    }
  };
  // The first copy warms the helper up; the second is the one timed.
  await timed('quick');
  const { shot: quick, ms: quickMs } = await timed('quick');
  const { shot: slow, ms: electronMs } = await timed('electron');
  const a = quick.look;
  const b = slow.look;
  if (!a || !b || a.length !== b.length) return null;
  const width = LOOK_WIDTH;
  const height = a.length / width;
  const fx = (v: number) => Math.round(((v - display.bounds.x) / display.bounds.width) * width);
  const fy = (v: number) => Math.round(((v - display.bounds.y) / display.bounds.height) * height);
  let total = 0;
  let count = 0;
  for (let y = Math.max(0, fy(bounds.y)); y < Math.min(height, fy(bounds.y + bounds.height)); y++) {
    for (let x = Math.max(0, fx(bounds.x)); x < Math.min(width, fx(bounds.x + bounds.width)); x++) {
      total += Math.abs(a[y * width + x]! - b[y * width + x]!);
      count++;
    }
  }
  return { quickMs, electronMs, diff: count ? total / count : 0 };
}

