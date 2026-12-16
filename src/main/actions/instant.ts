// Commands simple enough to run without asking a model: one well-known
// shortcut, said or typed on its own. Answering these locally takes a few
// milliseconds instead of a model round trip.
//
// Only an exact, whole-message match counts. Anything with a condition, a
// second step or a question ("scroll down until you see...", "can you undo
// that and then...") goes to the model as usual.

export interface InstantCommand {
  /** A key combination for press_keys. */
  keys: string;
  /** What was done, for the reply. */
  label: string;
}

type Rule = [pattern: RegExp, keys: string | { mac: string; other: string }, label: string];

const RULES: Rule[] = [
  [/^(?:scroll|page|go) down(?: a (?:page|bit|little))?$/, 'pagedown', 'Scrolled down a page'],
  [/^(?:scroll|page|go) up(?: a (?:page|bit|little))?$/, 'pageup', 'Scrolled up a page'],
  [/^(?:scroll|go|jump) to (?:the )?top(?: of (?:the |this )?page)?$/, { mac: 'cmd+up', other: 'ctrl+home' }, 'Went to the top'],
  [/^(?:scroll|go|jump) to (?:the )?(?:bottom|end)(?: of (?:the |this )?page)?$/, { mac: 'cmd+down', other: 'ctrl+end' }, 'Went to the bottom'],
  [/^undo(?: that| it)?$/, 'primary+z', 'Pressed undo'],
  [/^redo(?: that| it)?$/, { mac: 'cmd+shift+z', other: 'ctrl+y' }, 'Pressed redo'],
  [/^select (?:all|everything)$/, 'primary+a', 'Selected all'],
  [/^copy(?: that| it| this| the selection)?$/, 'primary+c', 'Copied'],
  [/^paste(?: that| it| here)?$/, 'primary+v', 'Pasted'],
  [/^cut(?: that| it| this| the selection)?$/, 'primary+x', 'Cut'],
  [/^(?:open (?:a )?)?new tab$/, 'primary+t', 'Opened a new tab'],
  [/^(?:go to (?:the )?)?next tab$/, 'ctrl+tab', 'Switched to the next tab'],
  [/^(?:go to (?:the )?)?(?:previous|last) tab$/, 'ctrl+shift+tab', 'Switched to the previous tab'],
  [/^reopen (?:the )?(?:closed |last )?tab$/, 'primary+shift+t', 'Reopened the closed tab'],
  [/^(?:go )?back(?: a page)?$/, { mac: 'cmd+[', other: 'alt+left' }, 'Went back'],
  [/^(?:go )?forward(?: a page)?$/, { mac: 'cmd+]', other: 'alt+right' }, 'Went forward'],
  [/^(?:refresh|reload)(?: (?:the |this )?page)?$/, 'primary+r', 'Reloaded'],
  [/^zoom in$/, 'primary+=', 'Zoomed in'],
  [/^zoom out$/, 'primary+-', 'Zoomed out'],
  [/^(?:make (?:it|that|this) )?bold$/, 'primary+b', 'Pressed bold'],
  [/^(?:make (?:it|that|this) )?italics?$/, 'primary+i', 'Pressed italic'],
  [/^(?:press|hit) (?:the )?(enter|return|escape|tab|space|backspace|delete)(?: key)?$/, '$1', 'Pressed $1'],
];

/** Returns the shortcut for a message that is exactly one known command, or null. */
export function instantCommand(text: string, platform: NodeJS.Platform): InstantCommand | null {
  // Speech recognition adds capitals and a full stop; people add "please".
  const said = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, '')
    .replace(/^(?:(?:hey |ok(?:ay)? )?hover[, ]+)?(?:please |(?:can|could|would) you (?:please )?)?/, '')
    .replace(/(?:,? please| for me)$/, '')
    .trim();
  if (!said || said.length > 40 || /[?\n]/.test(said)) return null;
  for (const [pattern, keys, label] of RULES) {
    const match = pattern.exec(said);
    if (!match) continue;
    const mac = platform === 'darwin';
    const chosen = typeof keys === 'string' ? keys : mac ? keys.mac : keys.other;
    const named = match[1] ?? '';
    return {
      keys: chosen.replace('primary', mac ? 'cmd' : 'ctrl').replace('$1', named),
      label: label.replace('$1', named),
    };
  }
  return null;
}
