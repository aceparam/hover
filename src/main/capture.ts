import { type BrowserWindow, desktopCapturer, nativeImage, screen, systemPreferences } from 'electron';
import { activeWindowRect } from './actions/drivers';
import { capSize, chooseDisplay, drawRing, fitSize, type ImageLimit, matchSource, orderDisplays, type ScreenFrame, toImagePoint } from './actions/geometry';
import { type ImageData, UserFacingError } from './providers/types';

export interface Capture {
  image: ImageData;
  frame: ScreenFrame;
  /** Which display this is, counting from 1 from the left, and how many there are. */
  display: { index: number; count: number };
  /** True when the requested click marker was drawn on the image. */
  marked: boolean;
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

export async function captureScreen(win: BrowserWindow | null, options: CaptureOptions = {}): Promise<Capture> {
  const all = screen.getAllDisplays();
  const ordered = orderDisplays(all);
  const index = chooseDisplay(ordered, {
    requested: options.display,
    activeWindow: options.display === undefined && ordered.length > 1 ? await activeWindow() : null,
    cursor: screen.getCursorScreenPoint(),
  });
  const display = ordered[index];
  if (!display) throw new UserFacingError('Hover could not find a display to capture.');
  let size = fitSize(Math.round(display.size.width * display.scaleFactor), Math.round(display.size.height * display.scaleFactor));
  size = capSize(size, options.limit);
  if (options.maxEdge && Math.max(size.width, size.height) > options.maxEdge) {
    const k = options.maxEdge / Math.max(size.width, size.height);
    size = { width: Math.round(size.width * k), height: Math.round(size.height * k) };
  }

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
  const actual = thumb.getSize();
  const frame: ScreenFrame = { image: actual, bounds: display.bounds };
  let picture = thumb;
  let marked = false;
  const at = options.mark ? toImagePoint(frame, options.mark.x, options.mark.y) : null;
  if (at) {
    try {
      const pixels = thumb.toBitmap();
      if (pixels.length === actual.width * actual.height * 4) {
        drawRing(pixels, actual.width, actual.height, at.x, at.y);
        picture = nativeImage.createFromBitmap(pixels, { width: actual.width, height: actual.height });
        marked = !picture.isEmpty();
        if (!marked) picture = thumb;
      }
    } catch {
      /* the plain screenshot is still useful */
    }
  }
  return {
    image: { mediaType: 'image/jpeg', base64: picture.toJPEG(options.quality ?? 80).toString('base64') },
    frame,
    marked,
    display: { index: index + 1, count: ordered.length },
  };
}

function screenPermissionHelp(): string {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    return 'Hover cannot see the screen yet. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording, then try again.';
  }
  return 'Hover could not capture the screen.';
}
