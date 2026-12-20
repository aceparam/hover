import { describe, expect, it } from 'vitest';
import { CapturePicker } from '../src/main/capturePick';

describe('CapturePicker', () => {
  it('keeps Electron screenshots while they are quick', () => {
    const p = new CapturePicker();
    for (let i = 0; i < 50; i++) {
      expect(p.pick()).toBe('electron');
      p.record('electron', 60);
    }
  });

  it('switches to the quick copy when Electron is slow, giving its warm-up a second try', () => {
    const p = new CapturePicker();
    expect(p.pick()).toBe('electron');
    p.record('electron', 3000);
    expect(p.pick()).toBe('quick');
    p.record('quick', 1200); // warm-up
    expect(p.pick()).toBe('quick');
    p.record('quick', 110);
    for (let i = 0; i < 100; i++) {
      // Electron is far slower, so it is never tried again.
      expect(p.pick()).toBe('quick');
      p.record('quick', 110);
    }
  });

  it('goes back to Electron when the copy turns out slower', () => {
    const p = new CapturePicker();
    p.record('electron', 400);
    expect(p.pick()).toBe('quick');
    p.record('quick', 1500);
    expect(p.pick()).toBe('quick');
    p.record('quick', 900);
    expect(p.pick()).toBe('electron');
  });

  it('now and then tries the slower way again when the two are close', () => {
    const p = new CapturePicker(300, 5);
    p.record('electron', 350);
    p.record('quick', 1000);
    p.record('quick', 200);
    const picks = Array.from({ length: 10 }, () => p.pick());
    expect(picks.filter((m) => m === 'electron')).toHaveLength(2);
  });

  it('tries the copy again after a failure, and gives it up only when it keeps failing', () => {
    const p = new CapturePicker();
    p.record('electron', 3000);
    expect(p.pick()).toBe('quick');
    p.fail('quick');
    // A couple of screenshots Electron's way, then the copy again.
    expect([p.pick(), p.pick(), p.pick()]).toEqual(['electron', 'electron', 'quick']);
    p.record('quick', 1200);
    p.record('quick', 150);
    expect(p.pick()).toBe('quick');
    // Three failures in a row: Electron's way from then on.
    p.fail('quick');
    p.pick();
    p.pick();
    p.fail('quick');
    p.pick();
    p.pick();
    p.fail('quick');
    for (let i = 0; i < 10; i++) expect(p.pick()).toBe('electron');
  });
});
