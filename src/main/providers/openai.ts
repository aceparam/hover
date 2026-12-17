import OpenAI from 'openai';
import type { ModelInfo } from '../../shared/types';
import type { ToolDef } from '../actions/tools';
import { type ChatSession, type ImageData, type Provider, type SeedMessage, type StepOptions, type StepResult, type ToolCall, type ToolResult, UserFacingError, imagesToDrop, OLD_SCREENSHOT } from './types';

import Responses = OpenAI.Responses;

const BASE_URL = 'https://api.openai.com/v1';

export interface OpenAIAuth {
  /** 'oauth' = Sign in with ChatGPT (plan usage); 'apiKey' = the user's API key. */
  method: 'oauth' | 'apiKey';
  /** Returns a currently valid bearer token, refreshing an OAuth token when needed. */
  token: () => Promise<string>;
}

// Error codes of the ChatGPT plan-usage route, with what the user can do about each.
const PLAN_ERRORS: Record<string, string> = {
  subscription_sharing_user_not_eligible: 'Your ChatGPT plan or workspace does not allow plan usage in other apps. Add an OpenAI API key in Settings instead.',
  subscription_sharing_usage_limit_exceeded: 'You have reached a ChatGPT usage limit for this app. See ChatGPT Settings → Usage, or add an OpenAI API key.',
  subscription_sharing_usage_unavailable: 'ChatGPT could not check your usage right now. Try again shortly.',
  subscription_sharing_user_unavailable: 'ChatGPT account information is temporarily unavailable. Try again shortly.',
  subscription_sharing_unsupported_capability: 'This request uses something ChatGPT plan usage does not support with this model. Try another model, or use an OpenAI API key.',
  subscription_sharing_invalid_user: 'ChatGPT could not validate this sign-in. Try again; if it keeps failing, sign out and back in.',
  subscription_sharing_route_not_supported: 'ChatGPT plan usage does not support this request.',
  chatpass_v2_scope_not_authorized: 'This sign-in is not authorized for plan usage. Sign out and sign in again, allowing plan usage.',
  chatpass_v2_invalid_authorization_context: 'This sign-in is not authorized for plan usage. Sign out and sign in again, allowing plan usage.',
};

function friendly(err: unknown, auth: OpenAIAuth): Error {
  if (err instanceof OpenAI.APIUserAbortError || err instanceof UserFacingError) return err as Error;
  if (err instanceof OpenAI.APIError) {
    const known = typeof err.code === 'string' ? PLAN_ERRORS[err.code] : undefined;
    if (known) return new UserFacingError(known);
    if (err instanceof OpenAI.AuthenticationError) {
      return new UserFacingError(
        auth.method === 'oauth' ? 'ChatGPT did not accept this sign-in. Check the account, or sign out and back in from Settings.' : 'OpenAI rejected the API key. Check it in Settings.',
      );
    }
    if (err instanceof OpenAI.NotFoundError) return new UserFacingError('That model is not available to this account. Pick another model.');
    if (err instanceof OpenAI.RateLimitError) return new UserFacingError('OpenAI rate limit reached. Wait a moment and try again.');
    if (err instanceof OpenAI.APIConnectionError) return new UserFacingError('Could not reach OpenAI. Check your internet connection.');
    return new UserFacingError(`OpenAI error${err.status ? ` ${err.status}` : ''}: ${err.message}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

const imageUrl = (image: ImageData) => `data:${image.mediaType};base64,${image.base64}`;

class OpenAISession implements ChatSession {
  readonly provider = 'openai' as const;
  private input: Responses.ResponseInputItem[] = [];
  private includeReasoning = true;
  /** Cleared when the model rejects a reasoning-effort setting. */
  private effortControl = true;

  constructor(private auth: OpenAIAuth, private baseURL: string, public model: string, seed: SeedMessage[]) {
    for (const m of seed) this.input.push({ role: m.role, content: m.text });
  }

  addUser(text: string, image?: ImageData): void {
    const content: Responses.ResponseInputContent[] = [{ type: 'input_text', text }];
    if (image) content.push({ type: 'input_image', image_url: imageUrl(image), detail: 'auto' });
    this.input.push({ role: 'user', content });
  }

  addToolResults(results: ToolResult[]): void {
    for (const r of results) {
      const text = r.isError ? `Error: ${r.text}` : r.text;
      this.input.push({
        type: 'function_call_output',
        call_id: r.id,
        output: r.image ? [{ type: 'input_text', text }, { type: 'input_image', image_url: imageUrl(r.image), detail: 'auto' }] : text,
      });
    }
  }

  /** Replaces all but the newest screenshots with a short note. */
  checkpoint(): () => void {
    const length = this.input.length;
    return () => void (this.input.length = Math.min(this.input.length, length));
  }

  private trimImages(): void {
    const holders: { list: unknown[]; index: number }[] = [];
    for (const item of this.input as unknown as { content?: unknown; output?: unknown }[]) {
      for (const list of [item.content, item.output]) {
        if (Array.isArray(list)) list.forEach((part, index) => (part as { type?: string }).type === 'input_image' && holders.push({ list, index }));
      }
    }
    for (const h of holders.slice(0, imagesToDrop(holders.length))) h.list[h.index] = { type: 'input_text', text: OLD_SCREENSHOT };
  }

  async step(opts: StepOptions): Promise<StepResult> {
    this.trimImages();
    const tools = opts.tools.map(
      (t: ToolDef): Responses.FunctionTool => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false }),
    );
    let response: Responses.Response | undefined;
    // Items as they finish, by position: the ChatGPT-plan route can end with an empty `output`.
    const items = new Map<number, Responses.ResponseOutputItem>();
    for (;;) {
      try {
        // Plan usage requires store:false and stream:true, and its docs use no SDK retries.
        const client = new OpenAI({ apiKey: await this.auth.token(), baseURL: this.baseURL, maxRetries: this.auth.method === 'oauth' ? 0 : 2 });
        // The raw event stream is read here rather than through the SDK's stream helper:
        // that helper throws on event types it does not know, and the plan route sends some.
        const events = await client.responses.create(
          {
            model: this.model,
            instructions: opts.system,
            input: this.input,
            store: false,
            stream: true,
            ...(tools.length ? { tools } : {}),
            // Without server-side storage, reasoning must be carried in the history itself.
            ...(this.includeReasoning ? { include: ['reasoning.encrypted_content' as const] } : {}),
            // Quick replies: ask reasoning models to think briefly. Models that reason more by default are much slower per step.
            ...(opts.fast && this.effortControl ? { reasoning: { effort: 'low' as const } } : {}),
          },
          { signal: opts.signal },
        );
        for await (const event of events) {
          switch (event.type) {
            case 'response.output_text.delta':
              opts.onText(event.delta);
              break;
            case 'response.output_item.done':
              items.set(event.output_index, event.item);
              if (event.item.type === 'function_call') opts.onToolCall?.(toCall(event.item));
              break;
            case 'response.completed':
            case 'response.incomplete':
            case 'response.failed':
              response = event.response;
              break;
            case 'error':
              throw new UserFacingError((event.code && PLAN_ERRORS[event.code]) || `OpenAI could not complete the reply: ${event.message}`);
            default:
              break; // anything else, including event types newer than this app, is not needed
          }
        }
        break;
      } catch (err) {
        // Models without reasoning reject the include; retry once without it.
        if (this.includeReasoning && err instanceof OpenAI.BadRequestError && err.param === 'include') {
          this.includeReasoning = false;
          continue;
        }
        // Models that do not reason, or do not take this level, reject the setting; retry once without it.
        if (opts.fast && this.effortControl && err instanceof OpenAI.BadRequestError && /reasoning/i.test(`${err.param ?? ''} ${err.message}`)) {
          this.effortControl = false;
          continue;
        }
        throw friendly(err, this.auth);
      }
    }
    if (opts.signal.aborted) throw new Error('aborted');
    if (!response) throw new UserFacingError('OpenAI ended the reply early. Try again.');
    if (!response.output?.length && items.size) {
      response = { ...response, output: [...items.entries()].sort((x, y) => x[0] - y[0]).map(([, item]) => item) } as Responses.Response;
    }

    if (response.status === 'failed') {
      const code = response.error?.code as string | undefined;
      throw new UserFacingError((code && PLAN_ERRORS[code]) || `OpenAI could not complete the reply: ${response.error?.message ?? 'unknown error'}`);
    }

    const calls = response.output.filter((i): i is Responses.ResponseFunctionToolCall => i.type === 'function_call');
    if (response.status === 'incomplete') {
      // Keep what was said, but never run tool calls from a truncated reply.
      this.input.push(...(response.output.filter((i) => i.type === 'message') as Responses.ResponseInputItem[]));
      const reason = response.incomplete_details?.reason;
      return { toolCalls: [], stop: 'stopped', note: reason === 'content_filter' ? 'The reply was stopped by a content filter.' : 'The reply hit the length limit and was cut off.' };
    }

    this.input.push(...(response.output as Responses.ResponseInputItem[]));
    if (calls.length === 0) return { toolCalls: [], stop: 'end' };
    return {
      stop: 'tools',
      toolCalls: calls.map(toCall),
    };
  }
}

function toCall(c: Responses.ResponseFunctionToolCall): ToolCall {
  let input: unknown;
  try {
    input = JSON.parse(c.arguments || '{}');
  } catch {
    input = undefined;
  }
  return { id: c.call_id, name: c.name, input };
}

const NOT_CHAT = /embedding|whisper|tts|dall-e|image|audio|realtime|moderation|transcribe|search|instruct|babbage|davinci|sora|codex-mini-latest/;

export class OpenAIProvider implements Provider {
  readonly id = 'openai' as const;

  constructor(private auth: OpenAIAuth, private baseURL: string = BASE_URL) {}

  async listModels(): Promise<ModelInfo[]> {
    let res: Response;
    try {
      res = await fetch(`${this.baseURL}/models`, { headers: { Authorization: `Bearer ${await this.auth.token()}` } });
    } catch (err) {
      if (err instanceof UserFacingError) throw err;
      throw new UserFacingError('Could not reach OpenAI. Check your internet connection.');
    }
    if (!res.ok) {
      throw new UserFacingError(res.status === 401 ? (this.auth.method === 'oauth' ? 'ChatGPT did not accept this sign-in.' : 'OpenAI rejected the API key.') : `OpenAI returned ${res.status} when listing models.`);
    }
    const body = (await res.json()) as {
      // Plan-usage shape
      models?: { slug: string; display_name?: string; visibility?: string }[];
      // API-key shape
      data?: { id: string; created?: number }[];
    };
    if (body.models) {
      return body.models.filter((m) => !m.visibility || m.visibility === 'list').map((m) => ({ provider: 'openai', id: m.slug, label: m.display_name || m.slug }));
    }
    return (body.data ?? [])
      .filter((m) => /^(gpt-|o\d|chatgpt-)/.test(m.id) && !NOT_CHAT.test(m.id))
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
      .map((m) => ({ provider: 'openai', id: m.id, label: m.id }));
  }

  createSession(model: string, seed: SeedMessage[]): ChatSession {
    return new OpenAISession(this.auth, this.baseURL, model, seed);
  }
}
