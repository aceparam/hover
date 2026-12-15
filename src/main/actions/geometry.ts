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
  return {
    x: Math.round(frame.bounds.x + ((cx + 0.5) * frame.bounds.width) / frame.image.width),
    y: Math.round(frame.bounds.y + ((cy + 0.5) * frame.bounds.height) / frame.image.height),
  };
}
