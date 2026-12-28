import { describe, expect, it } from 'vitest';
import { DoublePress } from '../src/main/escStop';
import { livePrompt } from '../src/main/live';

describe('Esc twice', () => {
  it('counts two presses within a second, and nothing else', () => {
    const d = new DoublePress();
    expect(d.press(1000)).toBe(false);
    expect(d.press(2500)).toBe(false);
    expect(d.press(3200)).toBe(true);
    // The third quick press starts over.
    expect(d.press(3300)).toBe(false);
    expect(d.press(3900)).toBe(true);
  });
});

describe('custom instructions in Live mode', () => {
  it('are part of the Live prompt as preferences', () => {
    const prompt = livePrompt('win32', { screen: true, actions: true, instructions: 'Use Outlook.' });
    expect(prompt).toMatch(/preferences, not permissions/);
    expect(prompt).toContain('Use Outlook.');
    expect(livePrompt('win32', { screen: true, actions: true })).not.toMatch(/user_preferences/);
  });
});
