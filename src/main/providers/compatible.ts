// Any server that speaks the OpenAI Chat Completions format: Ollama, LM Studio, OpenRouter,
// llama.cpp, vLLM and others. The user gives its address; a key is optional (local servers need none).
import type { ModelInfo } from '../../shared/types';
import { type ChatSession, type ImageData, type Provider, type SeedMessage, type StepOptions, type StepResult, type ToolCall, type ToolResult, UserFacingError, imagesToDrop, OLD_SCREENSHOT } from './types';

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type Message =
  | { role: 'user'; content: string | Part[] }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Accepts only an http(s) address, without credentials in it. Returns it without a trailing slash, or null. */
export function cleanServerUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** OpenRouter's own address: it needs a key, and it can check one. */
export const isOpenRouter = (base: string): boolean => {
  try {
    const h = new URL(base).hostname;
    return h === 'openrouter.ai' || h.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
};

/** What servers say when the chosen model cannot take pictures (OpenRouter, LM Studio, Ollama, vLLM). */
const NO_IMAGES = /image input|support(s|ing)? (images?|vision)|not (a )?(vision|multimodal)|missing data required for image/i;
/** What servers say when the chosen model cannot call tools. */
const NO_TOOLS = /does not support tools|support tool use|tool use is not supported|tools? (are|is) not supported/i;

export const NO_IMAGES_MESSAGE = 'This model cannot take pictures, so it cannot see the screen. Pick a model that can (OpenRouter marks them as taking images, LM Studio as vision), or turn Screen off.';
export const NO_TOOLS_NOTE = 'This model cannot use Hover’s tools, so it answered without looking or acting. Pick a model that can call tools to let Hover act.';

const host = (base: string): string => {
  try {
    return new URL(base).host;
  } catch {
    return 'the server';
  }
};

async function request(base: string, key: string | undefined, path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) } });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new UserFacingError(`Could not reach ${host(base)}. Check that the server is running and the address is right.`);
  }
  if (res.ok) return res;
  let detail = '';
  try {
    const body = (await res.json()) as { error?: { message?: unknown } | string };
    const message = typeof body.error === 'string' ? body.error : body.error?.message;
    if (typeof message === 'string') detail = `: ${message.slice(0, 300)}`;
  } catch {
    /* no readable body */
  }
  if (res.status !== 401 && res.status !== 403 && NO_IMAGES.test(detail) && !NO_TOOLS.test(detail)) throw new UserFacingError(NO_IMAGES_MESSAGE);
  if (res.status === 401 || res.status === 403) throw new UserFacingError(`${host(base)} did not accept the key. Check it in Settings.`);
  if (res.status === 404) throw new UserFacingError(`${host(base)} does not have that model or address (404)${detail}`);
  if (res.status === 429) throw new UserFacingError(`${host(base)} is rate limiting requests. Wait a moment and try again.`);
  throw new UserFacingError(`${host(base)} answered with error ${res.status}${detail}`);
}

class CompatibleSession implements ChatSession {
  readonly provider = 'custom' as const;
  private messages: Message[] = [];
  private calls = 0;
  /** The model refused tools once: it is not offered them again. */
  private noTools = false;

  constructor(private base: string, private key: string | undefined, public model: string, seed: SeedMessage[]) {
    for (const m of seed) this.messages.push(m.role === 'user' ? { role: 'user', content: m.text } : { role: 'assistant', content: m.text });
  }

  addUser(text: string, image?: ImageData): void {
    this.messages.push({ role: 'user', content: image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }] : text });
    this.trimImages();
  }

  addToolResults(results: ToolResult[]): void {
    for (const r of results) this.messages.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? `Error: ${r.text}` : r.text });
    // A tool message carries text only in this format, so pictures follow in a user message.
    const images = results.filter((r) => r.image);
    if (images.length) {
      this.messages.push({
        role: 'user',
        content: [{ type: 'text', text: '[Hover: the screenshot that goes with the results above.]' }, ...images.map((r): Part => ({ type: 'image_url', image_url: { url: `data:${r.image!.mediaType};base64,${r.image!.base64}` } }))],
      });
    }
    this.trimImages();
  }

  checkpoint(): () => void {
    const length = this.messages.length;
    const calls = this.calls;
    return () => {
      this.messages.length = length;
      this.calls = calls;
    };
  }

  /** Keeps only the newest screenshots: the model needs the latest view, and old ones are most of every request. */
  private trimImages(): void {
    const holders = this.messages.flatMap((m) => (m.role === 'user' && Array.isArray(m.content) ? m.content.map((_, i) => ({ m, i })).filter(({ m: msg, i }) => (msg.content as Part[])[i]!.type === 'image_url') : []));
    const drop = imagesToDrop(holders.length);
    for (const { m, i } of holders.slice(0, drop)) (m.content as Part[])[i] = { type: 'text', text: OLD_SCREENSHOT };
  }

  async step(opts: StepOptions): Promise<StepResult> {
    const body = {
      model: this.model,
      stream: true,
      messages: [{ role: 'system', content: opts.system }, ...this.messages],
      ...(opts.tools.length && !this.noTools ? { tools: opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    };
    let res: Response;
    let dropped = false;
    try {
      res = await request(this.base, this.key, '/chat/completions', { method: 'POST', body: JSON.stringify(body), signal: opts.signal });
    } catch (err) {
      // Some local models cannot call tools at all: they can still answer, so ask again without any.
      if (!(err instanceof UserFacingError) || !opts.tools.length || !NO_TOOLS.test(err.message)) throw err;
      this.noTools = true;
      dropped = true;
      const { tools: _tools, ...plain } = body;
      res = await request(this.base, this.key, '/chat/completions', { method: 'POST', body: JSON.stringify(plain), signal: opts.signal });
    }
    if (!res.body) throw new UserFacingError(`${host(this.base)} sent no reply.`);

    let text = '';
    let finish = '';
    const building: { id: string; name: string; args: string }[] = [];
    const toolCalls: ToolCall[] = [];
    const finished = (upTo: number): void => {
      while (toolCalls.length < upTo) {
        const b = building[toolCalls.length]!;
        let input: unknown;
        try {
          input = b.args.trim() ? JSON.parse(b.args) : {};
        } catch {
          input = undefined;
        }
        const call = { id: b.id, name: b.name, input };
        toolCalls.push(call);
        opts.onToolCall?.(call);
      }
    };
    const onData = (data: string): void => {
      if (data === '[DONE]') return;
      let chunk: { choices?: { delta?: { content?: unknown; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[] };
      try {
        chunk = JSON.parse(data);
      } catch {
        return;
      }
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? {};
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        opts.onText(delta.content);
      }
      for (const part of delta.tool_calls ?? []) {
        const index = typeof part.index === 'number' ? part.index : building.length - (part.id ? 0 : 1);
        if (!building[index]) {
          // A new call starting means the ones before it are complete.
          finished(index);
          building[index] = { id: part.id || `call_${++this.calls}`, name: '', args: '' };
        }
        if (part.function?.name) building[index]!.name += part.function.name;
        if (typeof part.function?.arguments === 'string') building[index]!.args += part.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    };

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line.startsWith('data:')) onData(line.slice(5).trim());
      }
    }
    if (buffer.trim().startsWith('data:')) onData(buffer.trim().slice(5).trim());
    finished(building.length);

    this.messages.push({
      role: 'assistant',
      content: text || null,
      ...(building.length ? { tool_calls: building.map((b) => ({ id: b.id, type: 'function' as const, function: { name: b.name, arguments: b.args || '{}' } })) } : {}),
    });
    if (toolCalls.length) return { stop: 'tools', toolCalls };
    if (finish === 'length') return { stop: 'stopped', toolCalls: [], note: 'The model stopped because its reply reached the length limit.' };
    if (finish === 'content_filter') return { stop: 'stopped', toolCalls: [], note: 'The reply was blocked by the server’s content filter.' };
    // Said once, when the model first turns tools down, so a reply that did nothing is not a mystery.
    return dropped ? { stop: 'end', toolCalls: [], note: NO_TOOLS_NOTE } : { stop: 'end', toolCalls: [] };
  }
}

export class CompatibleProvider implements Provider {
  readonly id = 'custom' as const;

  /** needsKey: the server needs a key and checks it at GET /key, as OpenRouter does. */
  constructor(private base: string, private key?: string, private needsKey = isOpenRouter(base)) {}

  async listModels(): Promise<ModelInfo[]> {
    const res = await request(this.base, this.key, '/models', { method: 'GET' });
    const body = (await res.json().catch(() => ({}))) as { data?: unknown[] };
    return pickModels(Array.isArray(body.data) ? body.data : []);
  }

  /**
   * Proves the address and key work before they are saved. Most servers list models for anyone,
   * so for OpenRouter, where a key is needed, the key itself is checked (a free call).
   */
  async check(): Promise<void> {
    if (this.needsKey) {
      if (!this.key) throw new UserFacingError('OpenRouter needs a key. Make one on OpenRouter’s Keys page and paste it here.');
      await request(this.base, this.key, '/key', { method: 'GET' });
    }
    const models = await this.listModels();
    if (this.needsKey && !models.length) throw new UserFacingError('OpenRouter lists no models that can both see pictures and call tools right now.');
  }

  createSession(model: string, seed: SeedMessage[]): ChatSession {
    return new CompatibleSession(this.base, this.key, model, seed);
  }
}

type Listed = { id?: unknown; name?: unknown; architecture?: { input_modalities?: unknown; output_modalities?: unknown }; supported_parameters?: unknown };

/**
 * The model list to offer. Plain servers (Ollama, LM Studio) give only names, and all are offered.
 * Where the server says what each model can do (OpenRouter), only models that take pictures and call
 * tools are kept, since Hover needs both to see and act; if that would leave none, all are offered.
 */
export function pickModels(data: unknown[]): ModelInfo[] {
  const listed = data.filter((m): m is Listed => typeof m === 'object' && m !== null && typeof (m as Listed).id === 'string' && ((m as Listed).id as string).length > 0 && ((m as Listed).id as string).length < 200);
  const strings = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null);
  const described = listed.filter((m) => strings(m.architecture?.input_modalities) && strings(m.supported_parameters));
  const able = described.filter((m) => strings(m.architecture!.input_modalities)!.includes('image') && strings(m.supported_parameters)!.includes('tools') && (strings(m.architecture!.output_modalities) ?? ['text']).includes('text'));
  const chosen = described.length && able.length ? able : listed;
  const label = (m: Listed): string => (typeof m.name === 'string' && m.name.trim() && m.name.length < 200 ? m.name.trim() : (m.id as string));
  return chosen
    .map((m): ModelInfo => ({ provider: 'custom', id: m.id as string, label: label(m) }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}
