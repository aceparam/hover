// The check before a position click. A screenshot on Windows comes with a
// numbered list of the front window's controls and their bounds. When the model
// clicks a position and names what it means to click, the position is looked up
// in that list: if it falls on a different named control, nothing is clicked and
// the model is pointed to the listed control that matches. Pure, so the rules
// are tested without a desktop.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A listed control as the check needs it: its kind, its name and its bounds in desktop points. */
export interface ListedControl {
  kind: string;
  name: string;
  bounds?: Rect;
}

/** Lower case, with accents and everything but letters and digits removed. */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Whether a control's name is the one the model gave. Lenient on wording:
 * case, spacing, punctuation and accents are ignored, and either text may
 * contain the other ("Sign in" matches "Sign in to your account"). One or two
 * characters never match inside a longer name.
 */
export function labelMatches(target: string, name: string): boolean {
  const t = normalize(target);
  const n = normalize(name);
  if (!t || !n) return false;
  if (n === t) return true;
  if (t.length >= 2 && n.includes(t)) return true;
  return n.length >= 3 && t.includes(n);
}

const inside = (r: Rect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;

export interface ClickCheck {
  /**
   * match    — the point is on a listed control with that name
   * mismatch — the point is on a listed control with a different name
   * near     — the point is on no listed control, just outside the one listed control with exactly that name
   * unknown  — no target, no list, nothing listed and named at the point, or no listed control with
   *            the target's name to point to instead; click as before
   */
  verdict: 'match' | 'mismatch' | 'near' | 'unknown';
  /** On a mismatch: the 1-based list number of the control at the point. */
  found?: number;
  /** On a mismatch: the 1-based list numbers of the controls whose name matches the target, best first. */
  matches?: number[];
  /** On a near miss: how far outside the control the point is, in desktop points. */
  off?: number;
}

/** How far outside its control a click may land and still count as a near miss (desktop points). */
export const NEAR_MISS = 40;

/** Distance from a point to the nearest part of a rectangle; 0 inside. */
function distance(r: Rect, x: number, y: number): number {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.width - 1));
  const dy = Math.max(r.y - y, 0, y - (r.y + r.height - 1));
  return Math.round(Math.hypot(dx, dy));
}

/**
 * Checks a position click against the list that came with the screenshot it
 * was aimed on. When controls are nested (a button inside a list item) the
 * smallest one at the point decides; a match on any of them lets the click
 * through. An unnamed control at the point proves nothing either way, and a
 * click is only stopped when the list holds a control with the target's name.
 */
export function checkClick(target: string | undefined, point: { x: number; y: number }, list: ListedControl[]): ClickCheck {
  if (!target || !normalize(target)) return { verdict: 'unknown' };
  const under = list
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => c.bounds && c.bounds.width > 0 && c.bounds.height > 0 && inside(c.bounds, point.x, point.y))
    .sort((a, b) => a.c.bounds!.width * a.c.bounds!.height - b.c.bounds!.width * b.c.bounds!.height);
  if (under.length === 0) return nearMiss(target, point, list);
  if (under.some(({ c }) => labelMatches(target, c.name))) return { verdict: 'match' };
  const innermost = under[0]!;
  if (!normalize(innermost.c.name)) return { verdict: 'unknown' };
  const t = normalize(target);
  const matches = list
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => labelMatches(target, c.name))
    .sort((a, b) => Number(normalize(b.c.name) === t) - Number(normalize(a.c.name) === t) || a.n - b.n)
    .map(({ n }) => n);
  // Nothing listed has that name: the target is something inside this control that the list does not
  // describe (an icon in a row, a word in an editor). Stopping it would stop it every time.
  if (matches.length === 0) return { verdict: 'unknown' };
  return { verdict: 'mismatch', found: innermost.n, matches };
}

/**
 * A click that lands on nothing listed, a little outside the one listed control
 * with exactly the target's name, is the model's aim being slightly off: on a
 * real screen that click usually does nothing. It is stopped, never moved.
 */
function nearMiss(target: string, point: { x: number; y: number }, list: ListedControl[]): ClickCheck {
  const t = normalize(target);
  const same = list.map((c, i) => ({ c, n: i + 1 })).filter(({ c }) => c.bounds && c.bounds.width > 0 && c.bounds.height > 0 && normalize(c.name) === t);
  if (same.length !== 1) return { verdict: 'unknown' };
  const { c, n } = same[0]!;
  const off = distance(c.bounds!, point.x, point.y);
  return off > 0 && off <= NEAR_MISS ? { verdict: 'near', matches: [n], off } : { verdict: 'unknown' };
}

const quote = (name: string) => `"${name.replace(/["\n\r]/g, ' ').slice(0, 60)}"`;

/** What the model is told when a position click is stopped. Names come from the list, numbers are its numbers. */
export function mismatchMessage(target: string, check: ClickCheck, list: ListedControl[]): string {
  if (check.verdict === 'near') {
    const n = check.matches![0]!;
    const c = list[n - 1]!;
    return `Not clicked: that position is just outside the ${c.kind} ${quote(c.name)} (item ${n}), about ${check.off} points from its edge, so the click would most likely miss it. Click it with click_element ${n}, which hits its exact middle. Nothing was clicked.`;
  }
  const found = list[(check.found ?? 0) - 1];
  const at = found ? `the ${found.kind} ${quote(found.name)} (item ${check.found})` : 'a different control';
  const options = (check.matches ?? []).slice(0, 3).map((n) => `item ${n}, the ${list[n - 1]!.kind} ${quote(list[n - 1]!.name)}`);
  const next = options.length
    ? ` Matching ${options.length === 1 ? 'item' : 'items'} in the list: ${options.join('; ')}. If that is what you meant, click it with click_element.`
    : ` No item named ${quote(target)} is in the list. Look at the screenshot again, and give target the name exactly as it is shown or listed.`;
  return `Not clicked: that position is on ${at}, not ${quote(target)}.${next} Nothing was clicked.`;
}
