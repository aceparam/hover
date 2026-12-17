/** Geometry of the compact bar: centred at the top of a display, only as tall as what it shows. */
export const BAR_WIDTH = 580;
export const BAR_TOP = 6;
export const BAR_MIN_HEIGHT = 48;
export const BAR_MAX_HEIGHT = 520;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the bar sits in a display's work area (which already excludes the taskbar or menu bar). */
export function barBounds(area: Rect, height: number, margin = 24): Rect {
  const width = Math.max(1, Math.min(BAR_WIDTH, area.width - 2 * margin));
  const wanted = Number.isFinite(height) ? height : BAR_MIN_HEIGHT;
  const tall = Math.round(Math.max(BAR_MIN_HEIGHT, Math.min(wanted, BAR_MAX_HEIGHT, area.height - 2 * margin)));
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + BAR_TOP, width, height: tall };
}
