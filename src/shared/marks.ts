// Marks Hover draws over the screen to show the user where something is.
// Nothing here acts on the user's apps: a mark is a picture on top of them.

export type MarkShape = 'arrow' | 'circle' | 'box' | 'note';
export const MARK_SHAPES: MarkShape[] = ['arrow', 'circle', 'box', 'note'];
export type MarkColor = 'red' | 'yellow' | 'green' | 'blue' | 'white' | 'black';
export const MARK_COLORS: MarkColor[] = ['red', 'yellow', 'green', 'blue', 'white', 'black'];

export interface Mark {
  shape: MarkShape;
  /** The point meant, in desktop points. */
  x: number;
  y: number;
  /** Half the width of a circle or box, in desktop points. */
  size: number;
  /** A short note shown beside the mark. May be empty. */
  text: string;
  color: MarkColor;
}

export interface Rect { x: number; y: number; width: number; height: number }

/** Most marks on screen at once: more than this is clutter, and the oldest go. */
export const MAX_MARKS = 12;
export const MAX_MARK_TEXT = 140;
export const DEFAULT_MARK_SIZE = 28;
const MIN_SIZE = 10;
const MAX_SIZE = 400;
/** How far an arrow's tail is from the point it shows. */
export const ARROW_LENGTH = 64;
export const NOTE_WIDTH = 260;
/** Room kept for a note: three lines. Longer notes are cut by the page. */
export const NOTE_HEIGHT = 72;
const GAP = 10;

/** Makes a mark from what the model asked for. Text is cut and flattened to one line; sizes are kept sensible. */
export function makeMark(shape: unknown, at: { x: number; y: number }, size: unknown, text: unknown, color?: unknown): Mark {
  const s = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : DEFAULT_MARK_SIZE;
  return {
    shape: MARK_SHAPES.includes(shape as MarkShape) ? (shape as MarkShape) : 'arrow',
    x: Math.round(at.x),
    y: Math.round(at.y),
    size: Math.round(Math.min(Math.max(s, MIN_SIZE), MAX_SIZE)),
    text: typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, MAX_MARK_TEXT) : '',
    color: MARK_COLORS.includes(color as MarkColor) ? (color as MarkColor) : 'red',
  };
}

export interface MarkLayout {
  /** Where the shape is drawn, relative to the area. */
  shape: Rect;
  /** Arrow only: where its tail starts. */
  tail?: { x: number; y: number };
  /** Where the note goes, when the mark has one. */
  note?: Rect;
}

/**
 * Where a mark and its note go inside an area (a display), in points relative to that
 * area's top-left corner. The note is kept inside the area: it goes right of and below the point
 * when there is room, otherwise to the other side.
 */
export function layoutMark(mark: Mark, area: { width: number; height: number }): MarkLayout {
  const x = mark.x;
  const y = mark.y;
  const right = x + ARROW_LENGTH + NOTE_WIDTH <= area.width;
  const below = y + ARROW_LENGTH + NOTE_HEIGHT <= area.height;
  const clampX = (v: number): number => Math.max(0, Math.min(v, Math.max(0, area.width - NOTE_WIDTH)));
  const clampY = (v: number): number => Math.max(0, Math.min(v, Math.max(0, area.height - NOTE_HEIGHT)));
  if (mark.shape === 'arrow') {
    const d = ARROW_LENGTH * Math.SQRT1_2;
    const tail = { x: x + (right ? d : -d), y: y + (below ? d : -d) };
    const shape = { x: Math.min(x, tail.x) - 8, y: Math.min(y, tail.y) - 8, width: d + 16, height: d + 16 };
    if (!mark.text) return { shape, tail };
    return { shape, tail, note: { x: clampX(right ? tail.x : tail.x - NOTE_WIDTH), y: clampY(below ? tail.y : tail.y - NOTE_HEIGHT), width: NOTE_WIDTH, height: NOTE_HEIGHT } };
  }
  // A note alone sits at the point itself.
  if (mark.shape === 'note') {
    const note = { x: clampX(x), y: clampY(y), width: NOTE_WIDTH, height: NOTE_HEIGHT };
    return { shape: { x: note.x, y: note.y, width: 0, height: 0 }, note };
  }
  const r = mark.size;
  const shape = { x: x - r, y: y - r, width: r * 2, height: r * 2 };
  if (!mark.text) return { shape };
  const under = y + r + GAP + NOTE_HEIGHT <= area.height;
  return { shape, note: { x: clampX(x - NOTE_WIDTH / 2), y: clampY(under ? y + r + GAP : y - r - GAP - NOTE_HEIGHT), width: NOTE_WIDTH, height: NOTE_HEIGHT } };
}

/** The parts of an area that marks cover, a little padded. Used to shape the overlay window where it cannot be see-through. */
export function coveredRects(marks: Mark[], area: { width: number; height: number }): Rect[] {
  const pad = (r: Rect): Rect => {
    const x = Math.max(0, Math.floor(r.x - 6));
    const y = Math.max(0, Math.floor(r.y - 6));
    return { x, y, width: Math.max(1, Math.min(area.width, Math.ceil(r.x + r.width + 6)) - x), height: Math.max(1, Math.min(area.height, Math.ceil(r.y + r.height + 6)) - y) };
  };
  return marks.flatMap((m) => {
    const l = layoutMark(m, area);
    return l.note ? [pad(l.shape), pad(l.note)] : [pad(l.shape)];
  });
}
