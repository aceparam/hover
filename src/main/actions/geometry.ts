// Screenshot sizing and coordinate mapping.

export interface Size {
  width: number;
  height: number;
}

// Limits of the standard vision tier shared by all Claude models: 1568 px long
// edge and 1568 visual tokens (28 px patches). Sending the screenshot already
// at a size inside these limits means no model resizes it again, so the pixel
// coordinates a model returns refer to exactly the image we sent.
const MAX_EDGE = 1568;
const MAX_TOKENS = 1568;

function fits(w: number, h: number): boolean {
  const cw = Math.ceil(w / 28);
  const ch = Math.ceil(h / 28);
  return cw * 28 <= MAX_EDGE && ch * 28 <= MAX_EDGE && cw * ch <= MAX_TOKENS;
}

/** Round half to even, as Python's round() does (the reference algorithm relies on it). */
function roundHalfEven(n: number): number {
  const r = Math.round(n);
  return Math.abs(n % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** Largest aspect-preserving size within the limits. */
export function fitSize(width: number, height: number): Size {
  if (fits(width, height)) return { width, height };
  if (height > width) {
    const s = fitSize(height, width);
    return { width: s.height, height: s.width };
  }
  const aspect = width / height;
  let lo = 1;
  let hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(roundHalfEven(mid / aspect), 1))) lo = mid;
    else hi = mid;
  }
  return { width: lo, height: Math.max(roundHalfEven(lo / aspect), 1) };
}

/** The largest picture a model takes without resizing it itself: longest and shortest edge, in pixels. */
export interface ImageLimit {
  long: number;
  short: number;
}

/** Scales a size down, keeping its shape, until it is inside the limit. Never enlarges. */
export function capSize(size: Size, limit: ImageLimit | undefined): Size {
  if (!limit) return size;
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  const k = Math.min(1, limit.long / long, limit.short / short);
  return k === 1 ? size : { width: Math.max(1, Math.floor(size.width * k)), height: Math.max(1, Math.floor(size.height * k)) };
}

/**
 * A model that resizes a screenshot answers with positions on its own, smaller
 * copy, and the click then lands short of the target, further off the further
 * it is from the top-left corner. So the picture is sent at a size the model
 * keeps as it is.
 *
 * OpenAI's older vision models (GPT-4o, GPT-4.1, GPT-5 and 5.1, the o-series)
 * shrink any image whose shortest side is over 768 px, or longest over 2048 px.
 * The newer ones (GPT-5.2 and later) keep images of the size Hover sends. A
 * model Hover does not recognise gets the smaller size, which every one of them
 * keeps. Claude models keep the default size; Gemini models point on a grid,
 * which does not depend on the size.
 */
export function imageLimitFor(provider: string, model: string): ImageLimit | undefined {
  // A model on the user's own server: its limits are unknown, so pictures are kept to a moderate size.
  if (provider === 'custom') return { long: 1568, short: 1024 };
  if (provider !== 'openai') return undefined;
  const id = model.toLowerCase();
  const keepsSize = /^gpt-(5\.[2-9]|5\.\d\d|[6-9]|\d\d)/.test(id) || id.startsWith('gpt-4.1-mini');
  return keepsSize ? undefined : { long: 2048, short: 768 };
}

export interface ScreenFrame {
  /** Size of the image the model saw. */
  image: Size;
  /** The captured display's bounds in desktop coordinates (DIPs). */
  bounds: { x: number; y: number; width: number; height: number };
}

/** Maps a point on the screenshot to desktop coordinates, clamped to the display. */
export function toDesktopPoint(frame: ScreenFrame, x: number, y: number): { x: number; y: number } {
  const cx = Math.min(Math.max(x, 0), frame.image.width - 1);
  const cy = Math.min(Math.max(y, 0), frame.image.height - 1);
  // Rounding a pixel center can reach the first coordinate outside the
  // display, especially at equal or enlarged image sizes. Clamp the integer
  // point after rounding, not just the source coordinate.
  const xPoint = Math.round(frame.bounds.x + ((cx + 0.5) * frame.bounds.width) / frame.image.width);
  const yPoint = Math.round(frame.bounds.y + ((cy + 0.5) * frame.bounds.height) / frame.image.height);
  return {
    x: Math.max(frame.bounds.x, Math.min(xPoint, frame.bounds.x + frame.bounds.width - 1)),
    y: Math.max(frame.bounds.y, Math.min(yPoint, frame.bounds.y + frame.bounds.height - 1)),
  };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Displays in the order they are numbered for the model: left to right, then top to bottom. */
export function orderDisplays<T extends { bounds: Rect }>(displays: T[]): T[] {
  return [...displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
}

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function distance(r: Rect, p: { x: number; y: number }): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width - 1));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height - 1));
  return dx * dx + dy * dy;
}

/**
 * Picks the display to capture, as an index into `displays`: the one asked for
 * (1-based), else the one holding most of the window the user is working in,
 * else the one under the pointer.
 */
export function chooseDisplay(displays: { bounds: Rect }[], opts: { requested?: number; activeWindow?: Rect | null; cursor: { x: number; y: number } }): number {
  if (opts.requested !== undefined && Number.isInteger(opts.requested) && opts.requested >= 1 && opts.requested <= displays.length) return opts.requested - 1;
  if (opts.activeWindow) {
    let best = -1;
    let area = 0;
    displays.forEach((d, i) => {
      const a = overlap(d.bounds, opts.activeWindow!);
      if (a > area) [best, area] = [i, a];
    });
    if (best >= 0) return best;
  }
  let nearest = 0;
  displays.forEach((d, i) => {
    if (distance(d.bounds, opts.cursor) < distance(displays[nearest]!.bounds, opts.cursor)) nearest = i;
  });
  return nearest;
}

/**
 * Finds the capture source for a display. Sources normally carry the display's
 * id; when they do not, they are listed in the same order as the displays.
 */
export function matchSource(sourceDisplayIds: string[], displayIds: number[], wanted: number): number {
  const byId = sourceDisplayIds.indexOf(String(wanted));
  if (byId >= 0) return byId;
  const position = displayIds.indexOf(wanted);
  if (sourceDisplayIds.length === displayIds.length && position >= 0) return position;
  return sourceDisplayIds.length === 1 ? 0 : -1;
}

/** Where a desktop point falls on the picture of a display, or null when it is outside it. */
export function toImagePoint(frame: ScreenFrame, x: number, y: number): { x: number; y: number } | null {
  const ix = Math.floor(((x - frame.bounds.x) * frame.image.width) / frame.bounds.width);
  const iy = Math.floor(((y - frame.bounds.y) * frame.image.height) / frame.bounds.height);
  return ix >= 0 && iy >= 0 && ix < frame.image.width && iy < frame.image.height ? { x: ix, y: iy } : null;
}

/** Ring radius used to mark a click on a picture of the given width. */
export const ringRadius = (width: number): number => Math.max(9, Math.round(width / 110));

/**
 * Draws a hollow ring on a 4-bytes-per-pixel bitmap, in place: magenta with a
 * white edge, so it shows on any background. The middle stays clear, so what
 * was clicked remains visible.
 */
export function drawRing(pixels: Uint8Array, width: number, height: number, cx: number, cy: number): void {
  const r = ringRadius(width);
  const outer = r + 2;
  for (let y = Math.max(cy - outer, 0); y <= Math.min(cy + outer, height - 1); y++) {
    for (let x = Math.max(cx - outer, 0); x <= Math.min(cx + outer, width - 1); x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d > outer + 0.5 || d < r - 3.5) continue;
      const edge = d > r + 0.5 || d < r - 1.5;
      const i = (y * width + x) * 4;
      // Magenta reads the same whether the bitmap is BGRA or RGBA.
      pixels[i] = 255;
      pixels[i + 1] = edge ? 255 : 0;
      pixels[i + 2] = 255;
      pixels[i + 3] = 255;
    }
  }
}

/**
 * The part of a view shown enlarged when the model asks to look closer: a
 * third of its width and height around the point, kept inside the view.
 */
export function zoomRegion(view: Rect, point: { x: number; y: number }): Rect {
  const width = Math.min(view.width, Math.max(60, Math.round(view.width / 3)));
  const height = Math.min(view.height, Math.max(60, Math.round(view.height / 3)));
  const x = Math.min(Math.max(Math.round(point.x - width / 2), view.x), view.x + view.width - width);
  const y = Math.min(Math.max(Math.round(point.y - height / 2), view.y), view.y + view.height - height);
  return { x, y, width, height };
}

/** Width of the small grey copy of a screenshot kept to tell whether the screen changed. */
export const LOOK_WIDTH = 320;

/** A small grey copy of a 4-bytes-per-pixel bitmap: one byte per pixel. */
export function greyCopy(pixels: Uint8Array | Buffer): Uint8Array {
  const out = new Uint8Array(pixels.length >> 2);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (pixels[i]! + 2 * pixels[i + 1]! + pixels[i + 2]!) >> 2;
  return out;
}

/**
 * Whether two small grey copies show the same screen. A couple of differing
 * pixels (a blinking caret, a clock) still count as the same; anything a click
 * normally causes (a pressed button, a tick, a menu) does not.
 */
export function sameLook(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean | null {
  if (!a || !b || a.length !== b.length || a.length === 0) return null;
  let differing = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) > 20 && ++differing > 2) return false;
  }
  return true;
}

/** Whether two small grey copies are the same picture, with no tolerance beyond capture noise. */
export function identicalLook(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 6) return false;
  return true;
}

/**
 * Whether the area around a point looks the same in two small grey copies of
 * one display. The point is given as a fraction of the display's width and
 * height. A few differing cells (a caret, a tooltip's edge) still count as the
 * same; a target that moved, scrolled away or got covered does not.
 * Null when there is nothing to compare.
 */
export function patchSame(a: Uint8Array | undefined, b: Uint8Array | undefined, fx: number, fy: number, width = LOOK_WIDTH): boolean | null {
  if (!a || !b || a.length !== b.length || a.length === 0 || a.length % width !== 0) return null;
  const height = a.length / width;
  const cx = Math.round(fx * width);
  const cy = Math.round(fy * height);
  // About 240x108 pixels of a 1456-wide screenshot.
  const x0 = Math.max(0, cx - 27);
  const x1 = Math.min(width - 1, cx + 27);
  const y0 = Math.max(0, cy - 12);
  const y1 = Math.min(height - 1, cy + 12);
  let differing = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * width + x;
      if (Math.abs(a[i]! - b[i]!) > 24 && ++differing > 12) return false;
    }
  }
  return true;
}
