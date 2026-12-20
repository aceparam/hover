import { describe, expect, it } from 'vitest';
import { checkClick, labelMatches, type ListedControl, mismatchMessage, normalize } from '../src/main/actions/target';

const at = (kind: string, name: string, x: number, y: number, width = 100, height = 40): ListedControl => ({ kind, name, bounds: { x, y, width, height } });

describe('name matching', () => {
  it('ignores case, spacing, punctuation and accents', () => {
    expect(normalize(' Sign-In! ')).toBe('signin');
    expect(labelMatches('sign in', 'Sign In')).toBe(true);
    expect(labelMatches('Cafe', 'Café')).toBe(true);
  });

  it('accepts either name containing the other', () => {
    expect(labelMatches('Sign in', 'Sign in to your account')).toBe(true);
    expect(labelMatches('Eight button', 'Eight')).toBe(true);
    expect(labelMatches('Eight', 'Seven')).toBe(false);
  });

  it('never matches one or two characters inside a longer name', () => {
    expect(labelMatches('C', 'Clear entry')).toBe(false);
    expect(labelMatches('Clear entry', 'C')).toBe(false);
    expect(labelMatches('C', 'C')).toBe(true);
    expect(labelMatches('', 'Anything')).toBe(false);
    expect(labelMatches('Anything', '')).toBe(false);
  });
});

describe('checking a position click against the listed controls', () => {
  const list = [at('list item', 'Inbox row', 0, 0, 600, 100), at('button', 'Archive', 500, 30, 80, 40), at('button', 'Delete', 400, 30, 80, 40), at('button', 'Archive all', 0, 300)];

  it('lets a click through when the control at the point, or one around it, has the name', () => {
    expect(checkClick('Archive', { x: 520, y: 50 }, list).verdict).toBe('match');
    expect(checkClick('Inbox row', { x: 520, y: 50 }, list).verdict).toBe('match');
  });

  it('stops a click on a different named control and lists the matching ones, exact name first', () => {
    expect(checkClick('Archive', { x: 420, y: 50 }, list)).toEqual({ verdict: 'mismatch', found: 3, matches: [2, 4] });
  });

  it('lets a click through when it cannot tell', () => {
    // No target, nothing listed at the point, no list, or an unnamed control at the point.
    expect(checkClick(undefined, { x: 420, y: 50 }, list).verdict).toBe('unknown');
    expect(checkClick('  ', { x: 420, y: 50 }, list).verdict).toBe('unknown');
    expect(checkClick('Archive', { x: 900, y: 900 }, list).verdict).toBe('unknown');
    expect(checkClick('Archive', { x: 420, y: 50 }, []).verdict).toBe('unknown');
    expect(checkClick('Email', { x: 10, y: 10 }, [at('text box', '', 0, 0)]).verdict).toBe('unknown');
    // Controls listed without bounds are never hit.
    expect(checkClick('Archive', { x: 10, y: 10 }, [{ kind: 'button', name: 'Delete' }]).verdict).toBe('unknown');
  });

  it('stops a click that lands just outside the one control with exactly that name', () => {
    // Archive spans x 500-579, y 30-69, inside the Inbox row (x 0-599). 21 points to the right of it is on nothing listed.
    expect(checkClick('Archive', { x: 600, y: 50 }, list)).toEqual({ verdict: 'near', matches: [2], off: 21 });
    // Too far away to be a near miss, or the name is not exactly one listed control's.
    expect(checkClick('Archive', { x: 640, y: 50 }, list).verdict).toBe('unknown');
    expect(checkClick('Arch', { x: 600, y: 50 }, list).verdict).toBe('unknown');
    const twice = [at('button', 'OK', 0, 0), at('button', 'OK', 0, 200)];
    expect(checkClick('OK', { x: 130, y: 10 }, twice).verdict).toBe('unknown');
    expect(mismatchMessage('Archive', checkClick('Archive', { x: 600, y: 50 }, list), list)).toBe(
      'Not clicked: that position is just outside the button "Archive" (item 2), about 21 points from its edge, so the click would most likely miss it. Click it with click_element 2, which hits its exact middle. Nothing was clicked.',
    );
  });

  it('treats the right and bottom edges as outside the control', () => {
    const pair = [at('button', 'Delete', 400, 30, 80, 40), at('button', 'Archive', 0, 300)];
    expect(checkClick('Archive', { x: 480, y: 50 }, pair).verdict).toBe('unknown');
    expect(checkClick('Archive', { x: 479, y: 69 }, pair).verdict).toBe('mismatch');
  });
});

describe('the message to the model', () => {
  const list = [at('button', 'Seven', 0, 0), at('button', 'Eight', 120, 0), at('link', 'Eight "fold"', 0, 100)];

  it('names what is at the position and which items match, at most three', () => {
    const check = checkClick('Eight', { x: 10, y: 10 }, list);
    expect(mismatchMessage('Eight', check, list)).toBe(
      'Not clicked: that position is on the button "Seven" (item 1), not "Eight". Matching items in the list: item 2, the button "Eight"; item 3, the link "Eight  fold ". If that is what you meant, click it with click_element. Nothing was clicked.',
    );
  });

  it('lets a click through when nothing in the list has the target\'s name', () => {
    // A "Reply" icon inside a mail row: the row is listed, the icon is not. Stopping it would stop it every time.
    const row = [at('list item', 'Mail from Bob', 0, 0, 600, 60), at('button', 'Delete', 700, 0)];
    expect(checkClick('Reply', { x: 550, y: 30 }, row).verdict).toBe('unknown');
    expect(checkClick('Nine', { x: 10, y: 10 }, list).verdict).toBe('unknown');
    // With a listed control of that name elsewhere, the same click is stopped and pointed there.
    expect(checkClick('Delete', { x: 550, y: 30 }, row)).toEqual({ verdict: 'mismatch', found: 1, matches: [2] });
  });
});
