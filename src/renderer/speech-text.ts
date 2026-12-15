// Text handling for spoken replies. Pure functions, unit tested.

/** Turns a piece of a markdown reply into plain words worth saying. */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' (code is shown on screen) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ' ') // table rules
    .replace(/\|/g, ', ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_~#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits streamed text into what can be said now and what must wait for more:
 * whole sentences are released as they complete, and nothing is released from
 * inside an unfinished code block.
 */
export function takeSentences(buffer: string): { ready: string; rest: string } {
  const fences = buffer.match(/```/g)?.length ?? 0;
  let limit = buffer.length;
  if (fences % 2 === 1) limit = buffer.lastIndexOf('```');
  const head = buffer.slice(0, limit);
  // The last sentence end (or line break) that is followed by something.
  let cut = -1;
  const ends = /[.!?。！？]+["')\]]*\s+|\n+/g;
  for (let m = ends.exec(head); m; m = ends.exec(head)) {
    // Not inside a finished code block, and not a decimal point or an abbreviation dot mid-number.
    if ((head.slice(0, m.index).match(/```/g)?.length ?? 0) % 2 === 0) cut = m.index + m[0].length;
  }
  if (cut <= 0) return { ready: '', rest: buffer };
  return { ready: buffer.slice(0, cut), rest: buffer.slice(cut) };
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/**
 * True when what the microphone picked up is just Hover's own voice coming
 * back through the speakers. `spoken` is what Hover has said recently. Anything
 * with real new content counts as the user talking.
 */
export function isEcho(heard: string, spoken: string): boolean {
  const said = new Set(words(spoken));
  const got = words(heard);
  if (got.length === 0) return true;
  if (said.size === 0) return false;
  const fresh = got.filter((w) => !said.has(w)).length;
  return fresh < 2 || fresh / got.length <= 0.5;
}
