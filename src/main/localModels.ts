/**
 * Downloading a small model that runs on this computer, through Ollama, and
 * connecting Hover to it. Hover talks only to the Ollama program on this
 * computer; Ollama fetches the model from its own library.
 */

/** Where Ollama listens unless the user changed it. */
export const OLLAMA_URL = 'http://127.0.0.1:11434';
export const OLLAMA_DOWNLOAD = 'https://ollama.com/download';

export interface LocalSuggestion {
  name: string;
  /** Download size in GB, as Ollama's library listed it when this was written; the real size is shown while downloading. */
  gb: number;
  /** The least memory (GB) a computer should have for this to be the one suggested. */
  ram: number;
}

/**
 * Small models that Ollama's library lists as both seeing images and calling tools,
 * which is what Hover needs to look at the screen and act. Any other name can be typed.
 */
export const LOCAL_SUGGESTIONS: LocalSuggestion[] = [
  { name: 'qwen3-vl:2b', gb: 1.9, ram: 0 },
  { name: 'qwen3-vl:4b', gb: 3.3, ram: 12 },
  { name: 'qwen3-vl:8b', gb: 6.2, ram: 24 },
];

/** The largest suggestion this computer's memory is comfortable with. */
export function suggestFor(ramGb: number): string {
  return LOCAL_SUGGESTIONS.filter((s) => ramGb >= s.ram).at(-1)!.name;
}

/** A model name as Ollama writes them: name, optional namespace, optional tag. Nothing that could be a path or a flag. */
export function cleanModelName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  if (name.length > 120 || name.includes('..') || name.includes('//')) return null;
  return /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){0,2}(:[a-z0-9][a-z0-9._-]*)?$/.test(name) ? name : null;
}

export interface LocalStatus {
  running: boolean;
  installed: { name: string; bytes: number }[];
}

export async function localStatus(base = OLLAMA_URL): Promise<LocalStatus> {
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { running: false, installed: [] };
    const body = (await res.json()) as { models?: { name?: unknown; size?: unknown }[] };
    const installed = (Array.isArray(body.models) ? body.models : [])
      .filter((m) => typeof m.name === 'string')
      .map((m) => ({ name: m.name as string, bytes: typeof m.size === 'number' ? m.size : 0 }));
    return { running: true, installed };
  } catch {
    return { running: false, installed: [] };
  }
}

export interface PullProgress {
  status: string;
  /** Bytes so far and in all, over every part of the model seen so far; total is 0 until known. */
  done: number;
  total: number;
}

/** Adds up Ollama's per-part progress lines into one figure. */
export class PullTally {
  private parts = new Map<string, { done: number; total: number }>();
  status = 'Starting';

  /** Takes one line of Ollama's reply. Throws its error message if the line is one. */
  line(text: string): PullProgress | null {
    let msg: { status?: unknown; error?: unknown; digest?: unknown; total?: unknown; completed?: unknown };
    try {
      msg = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof msg.error === 'string') throw new Error(msg.error);
    if (typeof msg.status === 'string') this.status = msg.status.startsWith('pulling ') && typeof msg.digest === 'string' ? 'Downloading' : msg.status.slice(0, 60);
    if (typeof msg.digest === 'string' && typeof msg.total === 'number') {
      this.parts.set(msg.digest, { done: typeof msg.completed === 'number' ? Math.min(msg.completed, msg.total) : 0, total: msg.total });
    }
    let done = 0;
    let total = 0;
    for (const p of this.parts.values()) {
      done += p.done;
      total += p.total;
    }
    return { status: this.status, done, total };
  }
}

/** Has Ollama download a model, reporting progress. Resolves when the model is ready; rejects with a plain message. */
export async function pullModel(name: string, onProgress: (p: PullProgress) => void, signal: AbortSignal, base = OLLAMA_URL): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${base}/api/pull`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name, stream: true }), signal });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error('Could not reach Ollama on this computer. Check that it is running.');
  }
  if (!res.ok || !res.body) {
    let detail = '';
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === 'string') detail = body.error.slice(0, 200);
    } catch {
      /* no readable body */
    }
    throw new Error(detail || `Ollama answered with error ${res.status}.`);
  }
  const tally = new PullTally();
  const decoder = new TextDecoder();
  let buffer = '';
  let success = false;
  const take = (line: string): void => {
    if (!line.trim()) return;
    const p = tally.line(line);
    if (!p) return;
    if (p.status === 'success') success = true;
    onProgress(p);
  };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      take(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
    }
  }
  take(buffer);
  if (!success) throw new Error('The download ended before the model was complete. Try again: it continues from where it stopped.');
}

/** What Ollama says the model can do ("vision", "tools", ...); empty when it does not say. */
export async function modelAbilities(name: string, base = OLLAMA_URL): Promise<string[]> {
  try {
    const res = await fetch(`${base}/api/show`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [];
    const body = (await res.json()) as { capabilities?: unknown };
    return Array.isArray(body.capabilities) ? body.capabilities.filter((c): c is string => typeof c === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}
