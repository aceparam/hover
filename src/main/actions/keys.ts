// Parsing of key combinations such as "cmd+shift+t" into a neutral form that
// each platform driver translates.

export type Modifier = 'cmd' | 'ctrl' | 'alt' | 'shift';

export interface KeyCombo {
  modifiers: Modifier[];
  /** A named key from KEY_NAMES, or a single printable character. */
  key: string;
}

const MODIFIER_ALIASES: Record<string, Modifier> = {
  cmd: 'cmd', command: 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd', windows: 'cmd',
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt',
  shift: 'shift',
};

const KEY_ALIASES: Record<string, string> = {
  return: 'enter', esc: 'escape', del: 'delete', backspace: 'backspace', spacebar: 'space',
  pgup: 'pageup', pgdn: 'pagedown', pagedn: 'pagedown', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
};

export const KEY_NAMES = [
  'enter', 'escape', 'tab', 'space', 'backspace', 'delete', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
] as const;

export function parseCombo(input: string): KeyCombo {
  const raw = input.trim().toLowerCase();
  if (!raw) throw new Error('empty key combination');
  // "ctrl++" means ctrl and the plus key.
  const parts = raw === '+' ? ['+'] : raw.replace(/\+\+$/, '+plus').split('+').map((p) => p.trim());
  const modifiers: Modifier[] = [];
  let key: string | undefined;
  for (const part of parts) {
    const name = part === 'plus' ? '+' : part;
    const mod = MODIFIER_ALIASES[name];
    if (mod) {
      if (!modifiers.includes(mod)) modifiers.push(mod);
      continue;
    }
    if (key !== undefined) throw new Error(`"${input}" has more than one non-modifier key; press them one at a time`);
    key = KEY_ALIASES[name] ?? name;
  }
  if (key === undefined) {
    // Usually an attempt to open the Start menu or Spotlight to start an app: point at the direct way.
    if (modifiers.length === 1 && modifiers[0] === 'cmd') throw new Error(`"${input}" alone cannot be pressed; to start an app use open_app, or press it with another key (for example win+r)`);
    throw new Error(`"${input}" has no key to press`);
  }
  if (!(KEY_NAMES as readonly string[]).includes(key) && [...key].length !== 1) throw new Error(`unknown key "${key}"`);
  return { modifiers, key };
}
