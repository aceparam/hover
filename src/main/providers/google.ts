import { ApiError, GoogleGenAI, type Content, type Part } from '@google/genai';
import type { ModelInfo } from '../../shared/types';
import { type ChatSession, type ImageData, type Provider, type SeedMessage, type StepOptions, type StepResult, type ToolCall, type ToolResult, UserFacingError } from './types';

function friendly(err: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted) return err instanceof Error ? err : new Error('aborted');
  if (err instanceof ApiError) {
    if (err.status === 400 && /API key/i.test(err.message)) return new UserFacingError('Google rejected the API key. Check it in Settings.');
    if (err.status === 401 || err.status === 403) return new UserFacingError('Google rejected the API key, or it lacks access to this model. Check it in Settings.');
    if (err.status === 404) return new UserFacingError('That Gemini model is not available to this API key. Pick another model.');
    if (err.status === 429) return new UserFacingError('Gemini rate limit or quota reached. Wait a moment and try again.');
    return new UserFacingError(`Gemini error ${err.status}: ${err.message}`);
  }
  if (err instanceof TypeError) return new UserFacingError('Could not reach Google. Check your internet connection.');
  return err instanceof Error ? err : new Error(String(err));
}

const imagePart = (image: ImageData): Part => ({ inlineData: { mimeType: image.mediaType, data: image.base64 } });

class GeminiSession implements ChatSession {
  readonly provider = 'google' as const;
  private contents: Content[] = [];
  private callSeq = 0;
  /** Function calls of the last model turn, to pair results with names and ids. */
  private pending = new Map<string, { name: string; id?: string }>();

  constructor(private ai: GoogleGenAI, public model: string, seed: SeedMessage[]) {
    for (const m of seed) this.contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] });
  }

  addUser(text: string, image?: ImageData): void {
    this.contents.push({ role: 'user', parts: image ? [imagePart(image), { text }] : [{ text }] });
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

  async step(opts: StepOptions): Promise<StepResult> {
    const parts: Part[] = [];
    let finishReason: string | undefined;
    let blockReason: string | undefined;
    try {
      const stream = await this.ai.models.generateContentStream({
        model: this.model,
        contents: this.contents,
        config: {
          systemInstruction: opts.system,
          abortSignal: opts.signal,
          ...(opts.tools.length
            ? { tools: [{ functionDeclarations: opts.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] }
            : {}),
        },
      });
      for await (const chunk of stream) {
        blockReason ??= chunk.promptFeedback?.blockReason;
        const candidate = chunk.candidates?.[0];
        finishReason = candidate?.finishReason ?? finishReason;
        for (const part of candidate?.content?.parts ?? []) {
          // Keep every part as received: thought signatures must be replayed unchanged.
          parts.push(part);
          if (part.text && !part.thought) opts.onText(part.text);
        }
      }
    } catch (err) {
      throw friendly(err, opts.signal);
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
      if (!part.functionCall) continue;
      const id = part.functionCall.id ?? `call_${++this.callSeq}`;
      this.pending.set(id, { name: part.functionCall.name ?? '', id: part.functionCall.id });
      toolCalls.push({ id, name: part.functionCall.name ?? '', input: part.functionCall.args ?? {} });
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
      return models;
    } catch (err) {
      throw friendly(err);
    }
  }

  createSession(model: string, seed: SeedMessage[]): ChatSession {
    return new GeminiSession(this.ai, model, seed);
  }
}
