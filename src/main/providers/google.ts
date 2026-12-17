import { ApiError, GoogleGenAI, type Content, type Part, type ThinkingConfig, ThinkingLevel } from '@google/genai';
import type { ModelInfo } from '../../shared/types';
import { type ChatSession, type ImageData, type Provider, type SeedMessage, type StepOptions, type StepResult, type ToolCall, type ToolResult, UserFacingError, imagesToDrop } from './types';

/** Google's own explanation, pulled out of the JSON the SDK puts in the error message. */
function reason(err: ApiError): string {
  try {
    const inner = (JSON.parse(err.message) as { error?: { message?: string } }).error?.message;
    if (inner) return inner.split('\n')[0]!.slice(0, 300);
  } catch {
    /* not JSON */
  }
  return err.message.slice(0, 300);
}

/**
 * The least private reasoning a Gemini model accepts, for quick replies:
 * 2.5 models take a token budget (Pro cannot go to zero), later ones a level,
 * earlier ones and other model families take neither.
 */
export function quickThinking(model: string): ThinkingConfig | undefined {
  const version = /gemini-(\d+(?:\.\d+)?)/.exec(model)?.[1];
  if (!version) return undefined;
  const n = Number(version);
  if (n < 2.5) return undefined;
  if (n === 2.5) return { thinkingBudget: /pro/.test(model) ? 128 : 0 };
  return { thinkingLevel: ThinkingLevel.LOW };
}

function friendly(err: unknown, signal?: AbortSignal, model?: string): Error {
  if (signal?.aborted) return err instanceof Error ? err : new Error('aborted');
  if (err instanceof ApiError) {
    const why = reason(err);
    if (err.status === 400 && /API key/i.test(err.message)) return new UserFacingError('Google rejected the API key. Check it in Settings.');
    if (err.status === 401 || err.status === 403) return new UserFacingError(`Google rejected the API key, or it lacks access to this model. Google says: ${why}`);
    if (err.status === 404) return new UserFacingError(`Google could not serve the model${model ? ` "${model}"` : ''} with this API key. Pick another model. Google says: ${why}`);
    if (err.status === 429) return new UserFacingError(`Gemini rate limit or quota reached for this model. Wait, or pick another model. Google says: ${why}`);
    return new UserFacingError(`Gemini error ${err.status}: ${why}`);
  }
  if (err instanceof TypeError) return new UserFacingError('Could not reach Google. Check your internet connection.');
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Orders Gemini models so the best default comes first. Google's list is not in
 * release order and still includes models it no longer serves to new keys, so
 * taking its first entry can select a model that answers 404.
 * Order: the "-latest" aliases (flash first, as it is on the free tier), then
 * newest version, stable before preview, flash before pro before the rest.
 */
export function rankGeminiModels<T extends { id: string }>(models: T[]): T[] {
  const key = (id: string): number[] => {
    const alias = /-latest$/.test(id) ? 0 : 1;
    const version = Number(/^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
    const unstable = /preview|exp/.test(id) ? 1 : 0;
    const family = /flash-lite/.test(id) ? 2 : /flash/.test(id) ? 0 : /pro/.test(id) ? 1 : 3;
    return [alias, -version, unstable, family];
  };
  return [...models].sort((a, b) => {
    const ka = key(a.id);
    const kb = key(b.id);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
    return a.id.localeCompare(b.id);
  });
}

const imagePart = (image: ImageData): Part => ({ inlineData: { mimeType: image.mediaType, data: image.base64 } });

class GeminiSession implements ChatSession {
  readonly provider = 'google' as const;
  private contents: Content[] = [];
  private callSeq = 0;
  /** Function calls of the last model turn, to pair results with names and ids. */
  private pending = new Map<string, { name: string; id?: string }>();
  /** Models that rejected a thinking setting, so it is not sent to them again. */
  private noThinkingControl = new Set<string>();

  constructor(private ai: GoogleGenAI, public model: string, seed: SeedMessage[]) {
    for (const m of seed) this.contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] });
  }

  addUser(text: string, image?: ImageData): void {
    // The instruction comes before the screenshot, as for Claude: the model reads the picture knowing what it is looking for.
    this.contents.push({ role: 'user', parts: image ? [{ text }, imagePart(image)] : [{ text }] });
  }

  addToolResults(results: ToolResult[]): void {
    const parts: Part[] = [];
    const images: Part[] = [];
    for (const r of results) {
      const call = this.pending.get(r.id);
      parts.push({
        functionResponse: {
          ...(call?.id ? { id: call.id } : {}),
          name: call?.name ?? r.name,
          response: r.isError ? { error: r.text } : { output: r.text },
        },
      });
      if (r.image) images.push(imagePart(r.image));
    }
    this.pending.clear();
    // Screenshots ride along after the function responses in the same turn.
    this.contents.push({ role: 'user', parts: [...parts, ...images] });
  }

  checkpoint(): () => void {
    const length = this.contents.length;
    const pending = new Map(this.pending);
    return () => {
      this.contents.length = Math.min(this.contents.length, length);
      this.pending = pending;
    };
  }

  /** Drops all but the newest screenshots. */
  private trimImages(): void {
    const holders: { list: Part[]; part: Part }[] = [];
    for (const content of this.contents) {
      if (content.role !== 'user' || !content.parts) continue;
      for (const part of content.parts) if (part.inlineData) holders.push({ list: content.parts, part });
    }
    for (const h of holders.slice(0, imagesToDrop(holders.length))) h.list.splice(h.list.indexOf(h.part), 1);
  }

  private toCall(part: Part): ToolCall {
    return { id: part.functionCall?.id ?? `call_${++this.callSeq}`, name: part.functionCall?.name ?? '', input: part.functionCall?.args ?? {} };
  }

  async step(opts: StepOptions): Promise<StepResult> {
    this.trimImages();
    const ids = new Map<Part, string>();
    const parts: Part[] = [];
    let finishReason: string | undefined;
    let blockReason: string | undefined;
    try {
      const thinkingConfig = opts.fast && !this.noThinkingControl.has(this.model) ? quickThinking(this.model) : undefined;
      const request = (thinking: ThinkingConfig | undefined) =>
        this.ai.models.generateContentStream({
          model: this.model,
          contents: this.contents,
          config: {
            systemInstruction: opts.system,
            ...(thinking ? { thinkingConfig: thinking } : {}),
            abortSignal: opts.signal,
            ...(opts.tools.length
              ? { tools: [{ functionDeclarations: opts.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] }
              : {}),
          },
        });
      let stream: Awaited<ReturnType<typeof request>>;
      try {
        stream = await request(thinkingConfig);
      } catch (err) {
        // A model that does not take this setting rejects the request before answering: ask again without it.
        if (!thinkingConfig || opts.signal.aborted || (err as { status?: number })?.status !== 400) throw err;
        this.noThinkingControl.add(this.model);
        stream = await request(undefined);
      }
      for await (const chunk of stream) {
        blockReason ??= chunk.promptFeedback?.blockReason;
        const candidate = chunk.candidates?.[0];
        finishReason = candidate?.finishReason ?? finishReason;
        for (const part of candidate?.content?.parts ?? []) {
          // Keep every part as received: thought signatures must be replayed unchanged.
          parts.push(part);
          if (part.text && !part.thought) opts.onText(part.text);
          if (part.functionCall) {
            const call = this.toCall(part);
            ids.set(part, call.id);
            opts.onToolCall?.(call);
          }
        }
      }
    } catch (err) {
      throw friendly(err, opts.signal, this.model);
    }
    if (opts.signal.aborted) throw new Error('aborted');

    if (blockReason) return { toolCalls: [], stop: 'stopped', note: `Gemini blocked this request (${blockReason.toLowerCase()}).` };

    const truncated = finishReason === 'MAX_TOKENS';
    const blocked = finishReason !== undefined && !['STOP', 'MAX_TOKENS'].includes(finishReason);
    const kept = truncated || blocked ? parts.filter((p) => !p.functionCall) : parts;
    if (kept.length) this.contents.push({ role: 'model', parts: kept });
    if (truncated) return { toolCalls: [], stop: 'stopped', note: 'The reply hit the length limit and was cut off.' };
    if (blocked) return { toolCalls: [], stop: 'stopped', note: `Gemini stopped the reply (${finishReason!.toLowerCase().replace(/_/g, ' ')}).` };

    const toolCalls: ToolCall[] = [];
    for (const part of parts) {
      const id = ids.get(part);
      if (!part.functionCall || !id) continue;
      this.pending.set(id, { name: part.functionCall.name ?? '', id: part.functionCall.id });
      toolCalls.push({ ...this.toCall(part), id });
    }
    return toolCalls.length ? { toolCalls, stop: 'tools' } : { toolCalls: [], stop: 'end' };
  }
}

const NOT_CHAT = /embedding|tts|image|audio|live|aqa|imagen|veo|robotics|computer-use/;

export class GoogleProvider implements Provider {
  readonly id = 'google' as const;
  private ai: GoogleGenAI;

  constructor(apiKey: string, baseUrl?: string) {
    this.ai = new GoogleGenAI({ apiKey, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) });
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const models: ModelInfo[] = [];
      const pager = await this.ai.models.list({ config: { pageSize: 200 } });
      for await (const m of pager) {
        const id = (m.name ?? '').replace(/^models\//, '');
        if (!id.startsWith('gemini') || NOT_CHAT.test(id)) continue;
        if (m.supportedActions && !m.supportedActions.includes('generateContent')) continue;
        models.push({ provider: 'google', id, label: m.displayName || id });
      }
      return rankGeminiModels(models);
    } catch (err) {
      throw friendly(err);
    }
  }

  createSession(model: string, seed: SeedMessage[]): ChatSession {
    return new GeminiSession(this.ai, model, seed);
  }
}
