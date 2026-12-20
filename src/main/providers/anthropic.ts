import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo } from '../../shared/types';
import type { ToolDef } from '../actions/tools';
import { type ChatSession, type ImageData, type Provider, type SeedMessage, type StepOptions, type StepResult, type ToolResult, UserFacingError, imagesToDrop, OLD_SCREENSHOT } from './types';

import Beta = Anthropic.Beta;

// Models whose safety classifiers can decline a request and that support
// server-side fallback: on a decline the API re-runs the request on another
// model inside the same call instead of just stopping.
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const DEFAULT_MAX_TOKENS = 32_000;

function imageBlock(image: ImageData): Beta.BetaImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } };
}

function friendly(err: unknown): Error {
  if (err instanceof Anthropic.APIUserAbortError) return err;
  if (err instanceof Anthropic.AuthenticationError) return new UserFacingError('Anthropic rejected the API key. Check it in Settings.');
  if (err instanceof Anthropic.PermissionDeniedError) return new UserFacingError(`Anthropic denied access: ${err.message}`);
  if (err instanceof Anthropic.NotFoundError) return new UserFacingError('That Claude model is not available to this API key. Pick another model.');
  if (err instanceof Anthropic.RateLimitError) return new UserFacingError('Anthropic rate limit reached. Wait a moment and try again.');
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) {
    return new UserFacingError('Your Anthropic API account has no credit. API use is billed separately from a Claude subscription: add credit under Plans & Billing in the Claude Console, then try again.');
  }
  if (err instanceof Anthropic.APIConnectionError) return new UserFacingError('Could not reach Anthropic. Check your internet connection.');
  if (err instanceof Anthropic.APIError) return new UserFacingError(`Anthropic error${err.status ? ` ${err.status}` : ''}: ${err.message}`);
  return err instanceof Error ? err : new Error(String(err));
}

class AnthropicSession implements ChatSession {
  readonly provider = 'anthropic' as const;
  private messages: Beta.BetaMessageParam[] = [];
  /** Cleared when the model rejects an effort setting (older models), so it is not sent again. */
  private effortControl = true;

  constructor(private client: Anthropic, public model: string, private maxTokens: () => number, seed: SeedMessage[]) {
    for (const m of seed) this.messages.push({ role: m.role, content: m.text });
  }

  addUser(text: string, image?: ImageData): void {
    // The instruction comes before the screenshot: the model then reads the picture knowing what it is looking for, which aims clicks better.
    this.messages.push({ role: 'user', content: image ? [{ type: 'text', text }, imageBlock(image)] : text });
  }

  addToolResults(results: ToolResult[]): void {
    // All results for one assistant turn go back in a single user message.
    this.messages.push({
      role: 'user',
      content: results.map(
        (r): Beta.BetaToolResultBlockParam => ({
          type: 'tool_result',
          tool_use_id: r.id,
          is_error: r.isError || undefined,
          content: r.image ? [{ type: 'text', text: r.text }, imageBlock(r.image)] : r.text,
        }),
      ),
    });
  }

  /** Replaces all but the newest screenshots with a short note. */
  checkpoint(): () => void {
    const length = this.messages.length;
    return () => void (this.messages.length = Math.min(this.messages.length, length));
  }

  private trimImages(): void {
    const holders: { list: unknown[]; index: number }[] = [];
    for (const message of this.messages) {
      if (message.role !== 'user' || typeof message.content === 'string') continue;
      message.content.forEach((block, index) => {
        if (block.type === 'image') holders.push({ list: message.content as unknown[], index });
        else if (block.type === 'tool_result' && Array.isArray(block.content)) {
          const inner = block.content as unknown[];
          inner.forEach((b, i) => (b as { type: string }).type === 'image' && holders.push({ list: inner, index: i }));
        }
      });
    }
    for (const h of holders.slice(0, imagesToDrop(holders.length))) h.list[h.index] = { type: 'text', text: OLD_SCREENSHOT };
  }

  async step(opts: StepOptions): Promise<StepResult> {
    this.trimImages();
    const tools = opts.tools.map(
      (t: ToolDef): Beta.BetaTool => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
        // Stream tool input as it is generated; inputs are validated locally before anything runs.
        eager_input_streaming: true,
      }),
    );
    const useFallback = FALLBACK_MODELS.test(this.model);

    let message: Beta.BetaMessage;
    let reported = false;
    for (let attempt = 0; ; attempt++) {
      // Quick replies: current Claude models think before every step, at high effort by default on most.
      // Low effort means less thinking and fewer words per step, which is most of the wait in a click-type-check loop.
      const lowEffort = opts.fast && this.effortControl;
      const stream = this.client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: this.maxTokens(),
          system: opts.system,
          messages: this.messages,
          cache_control: { type: 'ephemeral' },
          ...(lowEffort ? { output_config: { effort: 'low' as const } } : {}),
          ...(tools.length ? { tools } : {}),
          ...(useFallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal: opts.signal },
      );
      stream.on('text', (delta) => opts.onText(delta));
      stream.on('contentBlock', (block) => {
        if (block.type !== 'tool_use' || !opts.onToolCall) return;
        reported = true;
        opts.onToolCall({ id: block.id, name: block.name, input: structuredClone(block.input) });
      });
      try {
        message = await stream.finalMessage();
        break;
      } catch (err) {
        // A model that does not take an effort setting says so: ask again without it, once.
        if (lowEffort && !reported && !opts.signal.aborted && err instanceof Anthropic.BadRequestError && /effort|output_config/i.test(err.message)) {
          this.effortControl = false;
          continue;
        }
        // A dropped connection or an unparseable streamed tool input is not an
        // APIError; re-issue the turn a couple of times. API errors are final.
        // Nor once a tool call has been passed on: it may already have run, and a second reply would repeat it.
        if (err instanceof Anthropic.APIError || opts.signal.aborted || attempt >= 2 || reported) throw friendly(err);
      }
    }

    // A refusal can cut a tool call off mid-input: never run that turn's tools.
    if (message.stop_reason === 'refusal') {
      return { toolCalls: [], stop: 'stopped', note: 'Claude declined this request.' };
    }

    const toolUses = message.content.filter((b): b is Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (message.stop_reason === 'max_tokens') {
      // Tool input cut off at the limit can parse as a valid partial object; don't run it.
      const kept = message.content.filter((b) => b.type !== 'tool_use');
      if (kept.length) this.messages.push({ role: 'assistant', content: kept as Beta.BetaContentBlockParam[] });
      return { toolCalls: [], stop: 'stopped', note: 'The reply hit the length limit and was cut off.' };
    }

    // Append the content unchanged so thinking blocks are replayed exactly.
    this.messages.push({ role: 'assistant', content: message.content as Beta.BetaContentBlockParam[] });
    if (toolUses.length === 0) return { toolCalls: [], stop: 'end' };
    return { toolCalls: toolUses.map((b) => ({ id: b.id, name: b.name, input: b.input })), stop: 'tools' };
  }
}

export class AnthropicProvider implements Provider {
  readonly id = 'anthropic' as const;
  private client: Anthropic;
  private outputCaps = new Map<string, number>();

  constructor(apiKey: string, baseURL?: string) {
    this.client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const models: ModelInfo[] = [];
      for await (const m of this.client.models.list({ limit: 100 })) {
        if (typeof m.max_tokens === 'number') this.outputCaps.set(m.id, m.max_tokens);
        models.push({ provider: 'anthropic', id: m.id, label: m.display_name || m.id });
      }
      return models;
    } catch (err) {
      throw friendly(err);
    }
  }

  createSession(model: string, seed: SeedMessage[]): ChatSession {
    const session: AnthropicSession = new AnthropicSession(
      this.client,
      model,
      () => Math.min(DEFAULT_MAX_TOKENS, this.outputCaps.get(session.model) ?? DEFAULT_MAX_TOKENS),
      seed,
    );
    return session;
  }
}
