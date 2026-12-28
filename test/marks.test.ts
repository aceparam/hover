import { describe, expect, it } from 'vitest';
import { coveredRects, layoutMark, makeMark, MAX_MARK_TEXT, NOTE_HEIGHT, NOTE_WIDTH } from '../src/shared/marks';

const area = { width: 1280, height: 720 };

describe('marks', () => {
  it('cleans what the model asked for', () => {
    expect(makeMark('star', { x: 10.4, y: 20.6 }, -5, 42)).toEqual({ shape: 'arrow', x: 10, y: 21, size: 28, text: '', color: 'red' });
    expect(makeMark('box', { x: 1, y: 2 }, 100000, 'a'.repeat(500)).size).toBe(400);
    expect(makeMark('box', { x: 1, y: 2 }, 1, 'x').size).toBe(10);
    expect(makeMark('circle', { x: 1, y: 2 }, 30, ` line one\n\tline two `).text).toBe('line one line two');
    expect(makeMark('circle', { x: 1, y: 2 }, 30, 'a'.repeat(500)).text).toHaveLength(MAX_MARK_TEXT);
  });

  it('keeps the note inside the display wherever the point is', () => {
    for (const shape of ['arrow', 'circle', 'box', 'note'] as const) {
      for (const [x, y] of [[0, 0], [1279, 0], [0, 719], [1279, 719], [640, 360], [1270, 360], [640, 710]] as const) {
        const note = layoutMark(makeMark(shape, { x, y }, 30, 'note'), area).note!;
        expect(note.x).toBeGreaterThanOrEqual(0);
        expect(note.y).toBeGreaterThanOrEqual(0);
        expect(note.x + NOTE_WIDTH).toBeLessThanOrEqual(area.width);
        expect(note.y + NOTE_HEIGHT).toBeLessThanOrEqual(area.height);
      }
    }
  });

  it('points an arrow at the point, from the side that has room', () => {
    const open = layoutMark(makeMark('arrow', { x: 100, y: 100 }, undefined, 'here'), area);
    expect(open.tail!.x).toBeGreaterThan(100);
    expect(open.tail!.y).toBeGreaterThan(100);
    const corner = layoutMark(makeMark('arrow', { x: 1270, y: 710 }, undefined, 'here'), area);
    expect(corner.tail!.x).toBeLessThan(1270);
    expect(corner.tail!.y).toBeLessThan(710);
    expect(layoutMark(makeMark('arrow', { x: 5, y: 5 }, undefined, ''), area).note).toBeUndefined();
  });

  it('covers each mark and its note, inside the display', () => {
    const rects = coveredRects([makeMark('circle', { x: 5, y: 5 }, 40, 'a'), makeMark('arrow', { x: 600, y: 300 }, undefined, '')], area);
    expect(rects).toHaveLength(3);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(area.width);
      expect(r.y + r.height).toBeLessThanOrEqual(area.height);
      expect(r.width).toBeGreaterThan(0);
    }
  });
});
