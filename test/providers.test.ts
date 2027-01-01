// Each provider adapter is run against a local mock of its API. These tests pin
// down the wire format Hover sends (auth, model, tools, images, replayed
// history) and that streamed replies and tool calls are read correctly.
import { afterEach, describe, expect, it } from 'vitest';
import { availableTools } from '../src/main/actions/tools';
import { AnthropicProvider } from '../src/main/providers/anthropic';
import { GoogleProvider, rankGeminiModels } from '../src/main/providers/google';
import { OpenAIProvider } from '../src/main/providers/openai';
import { CompatibleProvider, NO_IMAGES_MESSAGE, NO_TOOLS_NOTE, cleanServerUrl, isOpenRouter, pickModels } from '../src/main/providers/compatible';
import type { ChatSession, ImageData, StepResult, ToolCall } from '../src/main/providers/types';
import { mockServer, sse, type MockServer } from './helpers';

const image: ImageData = { mediaType: 'image/jpeg', base64: '/9j/AAAA' };
const tools = availableTools({ screen: true, actions: true });
let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function run(session: ChatSession): Promise<{ text: string; result: StepResult; reported: ToolCall[] }> {
  let text = '';
  const reported: ToolCall[] = [];
  const result = await session.step({ system: 'SYS', tools, signal: new AbortController().signal, onText: (d) => (text += d), onToolCall: (c) => reported.push(c) });
  return { text, result, reported };
}

describe('Anthropic', () => {
  const message = (content: any[], stop_reason: string) => {
    const events = [sse('message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })];
    content.forEach((block, index) => {
      if (block.type === 'text') {
        events.push(sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }));
        events.push(sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } }));
      } else {
        events.push(sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }));
        events.push(sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }));
      }
      events.push(sse('content_block_stop', { type: 'content_block_stop', index }));
    });
    events.push(sse('message_delta', { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } }));
    events.push(sse('message_stop', { type: 'message_stop' }));
    return events;
  };

  it('streams text, runs a tool round-trip and replays history unchanged', async () => {
    server = await mockServer((_req, n) =>
      n === 1
        ? { sse: message([{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'toolu_1', name: 'click', input: { x: 3, y: 4 } }], 'tool_use') }
        : { sse: message([{ type: 'text', text: 'Done!' }], 'end_turn') },
    );
    const session = new AnthropicProvider('sk-ant-test', server.url).createSession('claude-opus-5-5', [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'reply' }]);
    session.addUser('click it', image);

    const first = await run(session);
    expect(first.text).toBe('Looking.');
    expect(first.result).toEqual({ stop: 'tools', toolCalls: [{ id: 'toolu_1', name: 'click', input: { x: 3, y: 4 } }] });
    // Each call is also passed on as soon as it has been written, with the same id.
    expect(first.reported).toEqual(first.result.toolCalls);

    const req1 = server.requests[0]!;
    expect(req1.url).toContain('/v1/messages');
    expect(req1.headers.authorization ?? req1.headers['x-api-key']).toContain('sk-ant-test');
    expect(req1.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(req1.body).toMatchObject({ model: 'claude-opus-5-5', system: 'SYS', stream: true, fallbacks: 'default', max_tokens: 32000 });
    expect(req1.body.thinking).toBeUndefined();
    expect(req1.body.tools.find((t: any) => t.name === 'click')).toMatchObject({ eager_input_streaming: true, input_schema: { type: 'object', required: ['x', 'y'] } });
    expect(req1.body.messages).toEqual([
      { role: 'user', content: 'earlier' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: [{ type: 'text', text: 'click it' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } }] },
    ]);

    session.addToolResults([{ id: 'toolu_1', name: 'click', text: 'Done.', image }]);
    const second = await run(session);
    expect(second.text).toBe('Done!');
    expect(second.result.stop).toBe('end');

    const messages = server.requests[1]!.body.messages;
    expect(messages[3]).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'toolu_1', name: 'click', input: { x: 3, y: 4 } }] });
    expect(messages[4]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Done.' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } }] }],
    });
  });

  it('sends only the newest screenshots, so long sessions stay quick', async () => {
    server = await mockServer(() => ({ sse: message([{ type: 'text', text: 'ok' }], 'end_turn') }));
    const session = new AnthropicProvider('sk-ant-test', server.url).createSession('claude-opus-5-5', []);
    for (let i = 0; i < 4; i++) session.addUser(`look ${i}`, image);
    session.addToolResults([{ id: 'toolu_9', name: 'click', text: 'Done.', image }]);
    await run(session);
    expect((JSON.stringify(server.requests[0]!.body).match(/\/9j\/AAAA/g) ?? []).length).toBe(2);
    const last = server.requests[0]!.body.messages.at(-1).content[0];
    expect(last.content.some((b: any) => b.type === 'image')).toBe(true);
    expect(JSON.stringify(server.requests[0]!.body.messages[0])).toContain('earlier screenshot');
  });

  it('does not send fallbacks to models without it, and never runs tools from a refusal', async () => {
    server = await mockServer(() => ({ sse: message([{ type: 'tool_use', id: 'toolu_9', name: 'type_text', input: { text: 'x' } }], 'refusal') }));
    const session = new AnthropicProvider('k', server.url).createSession('claude-haiku-4-5', []);
    session.addUser('hi');
    const { result } = await run(session);
    expect(result.stop).toBe('stopped');
    expect(result.toolCalls).toEqual([]);
    expect(server.requests[0]!.body.fallbacks).toBeUndefined();
    expect(server.requests[0]!.headers['anthropic-beta']).toBeUndefined();
  });

  it('does not ask again after a stream breaks once a tool call has been passed on, since it may have run', async () => {
    const whole = message([{ type: 'tool_use', id: 'toolu_1', name: 'click', input: { x: 3, y: 4 } }, { type: 'text', text: 'more' }], 'tool_use');
    server = await mockServer(() => ({ sse: whole.slice(0, 5) }));
    const session = new AnthropicProvider('sk-ant-test', server.url).createSession('claude-opus-5-5', []);
    session.addUser('click it');
    const reported: ToolCall[] = [];
    await expect(session.step({ system: 'SYS', tools, signal: new AbortController().signal, onText: () => undefined, onToolCall: (c) => reported.push(c) })).rejects.toThrow();
    expect(reported).toEqual([{ id: 'toolu_1', name: 'click', input: { x: 3, y: 4 } }]);
    expect(server.requests).toHaveLength(1);

    // With nothing passed on, a broken stream is simply asked for again.
    const before = server.requests.length;
    const fresh = new AnthropicProvider('sk-ant-test', server.url).createSession('claude-opus-5-5', []);
    fresh.addUser('click it');
    await expect(fresh.step({ system: 'SYS', tools, signal: new AbortController().signal, onText: () => undefined })).rejects.toThrow();
    expect(server.requests.length - before).toBe(3);
  });

  it('asks for low effort with quick replies on, and stops asking a model that rejects it', async () => {
    server = await mockServer((_req, n) =>
      n === 2 ? { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'output_config.effort: This model does not support the effort parameter.' } } } : { sse: message([{ type: 'text', text: 'ok' }], 'end_turn') },
    );
    const step = (session: ChatSession, fast: boolean) => session.step({ system: 'SYS', tools, fast, signal: new AbortController().signal, onText: () => undefined });
    const quick = new AnthropicProvider('k', server.url).createSession('claude-opus-5-5', []);
    quick.addUser('hi');
    await step(quick, true);
    expect(server.requests[0]!.body.output_config).toEqual({ effort: 'low' });

    const old = new AnthropicProvider('k', server.url).createSession('claude-haiku-4-5', []);
    old.addUser('hi');
    await step(old, true);
    expect(server.requests[1]!.body.output_config).toEqual({ effort: 'low' });
    expect(server.requests[2]!.body.output_config).toBeUndefined();
    old.addUser('again');
    await step(old, true);
    expect(server.requests[3]!.body.output_config).toBeUndefined();

    // Quick replies off: the model's own default.
    const careful = new AnthropicProvider('k', server.url).createSession('claude-opus-5-5', []);
    careful.addUser('hi');
    await step(careful, false);
    expect(server.requests[4]!.body.output_config).toBeUndefined();
  });

  it('turns a bad key into a helpful message', async () => {
    server = await mockServer(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }));
    await expect(new AnthropicProvider('bad', server.url).listModels()).rejects.toThrow(/rejected the API key/);
  });

  it('explains an empty API balance', async () => {
    server = await mockServer(() => ({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } } }));
    const session = new AnthropicProvider('k', server.url).createSession('claude-opus-5-5', []);
    session.addUser('hi');
    await expect(run(session)).rejects.toThrow(/billed separately from a Claude subscription/);
  });

  it('lists models', async () => {
    server = await mockServer(() => ({ json: { data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', type: 'model', created_at: '2026-01-01T00:00:00Z', max_tokens: 128000 }], has_more: false, first_id: 'a', last_id: 'a' } }));
    expect(await new AnthropicProvider('k', server.url).listModels()).toEqual([{ provider: 'anthropic', id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]);
  });
});

describe('OpenAI', () => {
  const response = (output: any[], status = 'completed') => {
    const base = { id: 'resp_1', object: 'response', created_at: 1, model: 'm', status: 'in_progress', output: [], parallel_tool_calls: true, tools: [], error: null, incomplete_details: null };
    const events = [sse('response.created', { type: 'response.created', sequence_number: 0, response: base })];
    let seq = 1;
    output.forEach((item, output_index) => {
      events.push(sse('response.output_item.added', { type: 'response.output_item.added', sequence_number: seq++, output_index, item: item.type === 'message' ? { ...item, content: [] } : { ...item, arguments: '' } }));
      if (item.type === 'message') {
        events.push(sse('response.content_part.added', { type: 'response.content_part.added', sequence_number: seq++, output_index, item_id: item.id, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }));
        events.push(sse('response.output_text.delta', { type: 'response.output_text.delta', sequence_number: seq++, output_index, item_id: item.id, content_index: 0, delta: item.content[0].text }));
      }
      events.push(sse('response.output_item.done', { type: 'response.output_item.done', sequence_number: seq++, output_index, item }));
    });
    events.push(sse('response.completed', { type: 'response.completed', sequence_number: seq, response: { ...base, status, output } }));
    return events;
  };
  const msg = (text: string) => ({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });

  it('uses the Responses API with store:false and carries reasoning and tool calls forward', async () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' };
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'type_text', arguments: '{"text":"hi"}', status: 'completed' };
    server = await mockServer((_req, n) => (n === 1 ? { sse: response([reasoning, call]) } : { sse: response([msg('All done.')]) }));
    let tokenCalls = 0;
    const provider = new OpenAIProvider({ method: 'oauth', token: async () => `tok-${++tokenCalls}` }, server.url);
    const session = provider.createSession('gpt-x', []);
    session.addUser('type hi', image);

    const first = await run(session);
    expect(first.result).toEqual({ stop: 'tools', toolCalls: [{ id: 'call_1', name: 'type_text', input: { text: 'hi' } }] });
    // Each call is also passed on as soon as it has been written, with the same id.
    expect(first.reported).toEqual(first.result.toolCalls);
    const req1 = server.requests[0]!;
    expect(req1.url).toBe('/responses');
    expect(req1.headers.authorization).toBe('Bearer tok-1');
    expect(req1.body).toMatchObject({ model: 'gpt-x', instructions: 'SYS', store: false, stream: true, include: ['reasoning.encrypted_content'] });
    expect(req1.body.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: 'type hi' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/AAAA', detail: 'auto' }] }]);
    expect(req1.body.tools.find((t: any) => t.name === 'type_text')).toMatchObject({ type: 'function', parameters: { required: ['text'] } });

    session.addToolResults([{ id: 'call_1', name: 'type_text', text: 'Done.', image }]);
    const second = await run(session);
    expect(second.text).toBe('All done.');
    expect(second.result.stop).toBe('end');
    const req2 = server.requests[1]!;
    // A fresh token is requested for every call so refreshed OAuth tokens are picked up.
    expect(req2.headers.authorization).toBe('Bearer tok-2');
    expect(req2.body.input.slice(1)).toMatchObject([
      { type: 'reasoning', encrypted_content: 'ENC' },
      { type: 'function_call', call_id: 'call_1' },
      { type: 'function_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'Done.' }, { type: 'input_image' }] },
    ]);
  });

  it('sends only the newest screenshots, so long sessions stay quick', async () => {
    server = await mockServer(() => ({ sse: response([msg('ok')]) }));
    const session = new OpenAIProvider({ method: 'oauth', token: async () => 'tok' }, server.url).createSession('gpt-x', []);
    for (let i = 0; i < 4; i++) session.addUser(`look ${i}`, image);
    session.addToolResults([{ id: 'call_9', name: 'click', text: 'Done.', image }]);
    await run(session);
    expect((JSON.stringify(server.requests[0]!.body).match(/\/9j\/AAAA/g) ?? []).length).toBe(2);
    expect(JSON.stringify(server.requests[0]!.body.input.at(-1))).toContain('/9j/AAAA');
  });

  it('tolerates unknown stream events and a final response with no output, as the plan route sends', async () => {
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'open_url', arguments: '{"url":"https://example.com"}', status: 'completed' };
    const base = { id: 'resp_1', object: 'response', created_at: 1, model: 'm', error: null, incomplete_details: null };
    server = await mockServer(() => ({
      sse: [
        sse('codex.rate_limits', { type: 'codex.rate_limits', plan_type: 'plus' }),
        sse('response.created', { type: 'response.created', response: { ...base, status: 'in_progress', output: [] } }),
        sse('response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: 'msg_1', delta: 'Opening.' }),
        sse('response.output_item.done', { type: 'response.output_item.done', output_index: 1, item: call }),
        sse('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: msg('Opening.') }),
        sse('response.some_future_event', { type: 'response.some_future_event' }),
        sse('response.completed', { type: 'response.completed', response: { ...base, status: 'completed', output: [] } }),
      ],
    }));
    const session = new OpenAIProvider({ method: 'oauth', token: async () => 't' }, server.url).createSession('gpt-x', []);
    session.addUser('open example');
    const first = await run(session);
    expect(first.text).toBe('Opening.');
    expect(first.result).toEqual({ stop: 'tools', toolCalls: [{ id: 'call_1', name: 'open_url', input: { url: 'https://example.com' } }] });

    session.addToolResults([{ id: 'call_1', name: 'open_url', text: 'Done.' }]);
    await run(session);
    // The reply is replayed in order even though it arrived out of order and outside `output`.
    expect(server.requests[1]!.body.input.slice(1).map((i: any) => i.type)).toEqual(['message', 'function_call', 'function_call_output']);
  });

  it('explains plan-usage errors in plain words', async () => {
    server = await mockServer(() => ({ status: 429, json: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'x', type: 'x' } } }));
    const session = new OpenAIProvider({ method: 'oauth', token: async () => 't' }, server.url).createSession('gpt-x', []);
    session.addUser('hi');
    await expect(run(session)).rejects.toThrow(/usage limit/);
    expect(server.requests).toHaveLength(1); // plan usage is not retried
  });

  it('reads both model-list shapes', async () => {
    server = await mockServer(() => ({ json: { models: [{ slug: 'gpt-a', display_name: 'GPT A', visibility: 'list' }, { slug: 'hidden', visibility: 'hide' }] } }));
    expect(await new OpenAIProvider({ method: 'oauth', token: async () => 't' }, server.url).listModels()).toEqual([{ provider: 'openai', id: 'gpt-a', label: 'GPT A' }]);
    await server.close();
    server = await mockServer(() => ({ json: { data: [{ id: 'gpt-old', created: 1 }, { id: 'text-embedding-3', created: 9 }, { id: 'gpt-new', created: 5 }, { id: 'gpt-audio', created: 7 }] } }));
    expect((await new OpenAIProvider({ method: 'apiKey', token: async () => 'k' }, server.url).listModels()).map((m) => m.id)).toEqual(['gpt-new', 'gpt-old']);
  });
});

describe('Gemini', () => {
  it('streams text, preserves thought signatures and pairs function responses', async () => {
    server = await mockServer((_req, n) =>
      n === 1
        ? {
            sse: [
              sse(null, { candidates: [{ content: { role: 'model', parts: [{ text: 'On it. ' }] } }] }),
              sse(null, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'open_url', args: { url: 'https://example.com' } }, thoughtSignature: 'SIG' }] }, finishReason: 'STOP' }] }),
            ],
          }
        : { sse: [sse(null, { candidates: [{ content: { role: 'model', parts: [{ text: 'Opened.' }] }, finishReason: 'STOP' }] })] },
    );
    const session = new GoogleProvider('AIza-test', server.url).createSession('gemini-x', []);
    session.addUser('open example', image);

    const first = await run(session);
    expect(first.text).toBe('On it. ');
    expect(first.result.stop).toBe('tools');
    expect(first.result.toolCalls).toMatchObject([{ name: 'open_url', input: { url: 'https://example.com' } }]);
    // Each call is also passed on as soon as it has been written, with the same id.
    expect(first.reported).toEqual(first.result.toolCalls);

    const req1 = server.requests[0]!;
    expect(req1.url).toContain('models/gemini-x:streamGenerateContent');
    expect(req1.headers['x-goog-api-key']).toBe('AIza-test');
    expect(req1.body.systemInstruction.parts[0].text).toBe('SYS');
    expect(req1.body.contents).toEqual([{ role: 'user', parts: [{ text: 'open example' }, { inlineData: { mimeType: 'image/jpeg', data: '/9j/AAAA' } }] }]);
    expect(req1.body.tools[0].functionDeclarations.find((d: any) => d.name === 'open_url').parametersJsonSchema.required).toEqual(['url']);

    session.addToolResults([{ id: first.result.toolCalls[0]!.id, name: 'open_url', text: 'Done.', image }]);
    const second = await run(session);
    expect(second.text).toBe('Opened.');
    const contents = server.requests[1]!.body.contents;
    expect(contents[1]).toEqual({ role: 'model', parts: [{ text: 'On it. ' }, { functionCall: { name: 'open_url', args: { url: 'https://example.com' } }, thoughtSignature: 'SIG' }] });
    expect(contents[2]).toEqual({ role: 'user', parts: [{ functionResponse: { name: 'open_url', response: { output: 'Done.' } } }, { inlineData: { mimeType: 'image/jpeg', data: '/9j/AAAA' } }] });
  });

  it('sends only the newest screenshots, so long sessions stay quick', async () => {
    server = await mockServer(() => ({ sse: [sse(null, { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })] }));
    const session = new GoogleProvider('AIza-test', server.url).createSession('gemini-x', []);
    for (let i = 0; i < 5; i++) session.addUser(`look ${i}`, image);
    await run(session);
    const contents = server.requests[0]!.body.contents;
    expect((JSON.stringify(contents).match(/\/9j\/AAAA/g) ?? []).length).toBe(2);
    expect(contents[0].parts).toEqual([{ text: 'look 0' }]);
    expect(contents.at(-1).parts.length).toBe(2);
  });

  it('lists only chat-capable Gemini models', async () => {
    server = await mockServer(() => ({
      json: {
        models: [
          { name: 'models/gemini-pro-x', displayName: 'Gemini Pro X', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-embedding-1', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/imagen-4', supportedGenerationMethods: ['predict'] },
        ],
      },
    }));
    expect(await new GoogleProvider('k', server.url).listModels()).toEqual([{ provider: 'google', id: 'gemini-pro-x', label: 'Gemini Pro X' }]);
  });

  it('puts a servable, current model first so the default is not a retired one', () => {
    const ids = ['gemini-1.5-flash', 'gemini-2.0-flash', 'gemini-3.5-pro-preview', 'gemini-3.5-flash-lite', 'gemini-3.5-pro', 'gemini-3.5-flash', 'gemini-pro-latest', 'gemini-flash-latest'];
    expect(rankGeminiModels(ids.map((id) => ({ id }))).map((m) => m.id)).toEqual([
      'gemini-flash-latest', 'gemini-pro-latest', 'gemini-3.5-flash', 'gemini-3.5-pro', 'gemini-3.5-flash-lite', 'gemini-3.5-pro-preview', 'gemini-2.0-flash', 'gemini-1.5-flash',
    ]);
  });

  it("passes on Google's own reason when a model cannot be served", async () => {
    server = await mockServer(() => ({ status: 404, json: { error: { code: 404, message: 'This model is no longer available to new users.', status: 'NOT_FOUND' } } }));
    const session = new GoogleProvider('k', server.url).createSession('gemini-old', []);
    session.addUser('hi');
    await expect(run(session)).rejects.toThrow(/"gemini-old".*no longer available to new users/);
  });
});

describe('OpenAI-compatible servers (Ollama, LM Studio, OpenRouter)', () => {
  const chunk = (delta: any, finish_reason: string | null = null) => sse(null, { choices: [{ index: 0, delta, finish_reason }] });
  const done = 'data: [DONE]\n\n';

  it('sends chat completions with tools and the screenshot, and reads streamed text and tool calls', async () => {
    server = await mockServer((req, n) => {
      if (req.url.endsWith('/models')) return { json: { data: [{ id: 'qwen-vl' }, { id: 'llava' }, { id: 7 }] } };
      return n === 2
        ? {
            sse: [
              chunk({ role: 'assistant', content: 'On ' }),
              chunk({ content: 'it.' }),
              chunk({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'type_text', arguments: '{"te' } }] }),
              chunk({ tool_calls: [{ index: 0, function: { arguments: 'xt":"hi"}' } }] }),
              chunk({ tool_calls: [{ index: 1, function: { name: 'press_keys', arguments: '{"keys":"enter"}' } }] }),
              chunk({}, 'tool_calls'),
              done,
            ],
          }
        : { sse: [chunk({ content: 'All done.' }), chunk({}, 'stop'), done] };
    });
    const provider = new CompatibleProvider(server.url + '/v1', 'k-123');
    expect(await provider.listModels()).toEqual([
      { provider: 'custom', id: 'llava', label: 'llava' },
      { provider: 'custom', id: 'qwen-vl', label: 'qwen-vl' },
    ]);
    const session = provider.createSession('qwen-vl', [{ role: 'user', text: 'earlier' }]);
    session.addUser('type hi', image);

    const first = await run(session);
    expect(first.text).toBe('On it.');
    expect(first.result.stop).toBe('tools');
    expect(first.result.toolCalls).toEqual([
      { id: 'c1', name: 'type_text', input: { text: 'hi' } },
      { id: 'call_1', name: 'press_keys', input: { keys: 'enter' } },
    ]);
    expect(first.reported).toEqual(first.result.toolCalls);
    const sent = server.requests[1]!;
    expect(sent.url).toBe('/v1/chat/completions');
    expect(sent.headers.authorization).toBe('Bearer k-123');
    expect(sent.body.model).toBe('qwen-vl');
    expect(sent.body.stream).toBe(true);
    expect(sent.body.messages[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(sent.body.messages[1]).toEqual({ role: 'user', content: 'earlier' });
    expect(sent.body.messages[2].content[1].image_url.url).toBe('data:image/jpeg;base64,/9j/AAAA');
    expect(sent.body.tools.map((t: any) => t.function.name)).toEqual(tools.map((t) => t.name));

    session.addToolResults([
      { id: 'c1', name: 'type_text', text: 'Done.' },
      { id: 'call_1', name: 'press_keys', text: 'No window took it.', isError: true, image },
    ]);
    const second = await run(session);
    expect(second.text).toBe('All done.');
    expect(second.result).toEqual({ stop: 'end', toolCalls: [] });
    const history = server.requests[2]!.body.messages;
    expect(history[3].tool_calls.map((c: any) => [c.id, c.function.name, c.function.arguments])).toEqual([['c1', 'type_text', '{"text":"hi"}'], ['call_1', 'press_keys', '{"keys":"enter"}']]);
    expect(history[4]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'Done.' });
    expect(history[5]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'Error: No window took it.' });
    expect(history[6].role).toBe('user');
    expect(history[6].content[1].type).toBe('image_url');
  });

  it('needs no key for a local server, and puts back a conversation started on a guess', async () => {
    server = await mockServer(() => ({ sse: [chunk({ content: 'ok' }), chunk({}, 'stop'), done] }));
    const session = new CompatibleProvider(server.url).createSession('m', []);
    session.addUser('one');
    const undo = session.checkpoint();
    session.addUser('guess');
    await run(session);
    undo();
    await run(session);
    expect(server.requests[0]!.headers.authorization).toBeUndefined();
    expect(server.requests[1]!.body.messages.map((m: any) => m.content)).toEqual(['SYS', 'one']);
  });

  it('reports arguments that are not JSON, a refused key and a server that is not there in plain words', async () => {
    server = await mockServer((_req, n) => (n === 1 ? { sse: [chunk({ tool_calls: [{ index: 0, id: 'x', function: { name: 'click', arguments: '{oops' } }] }), chunk({}, 'tool_calls'), done] } : { status: 401, json: { error: { message: 'bad key' } } }));
    const provider = new CompatibleProvider(server.url);
    const session = provider.createSession('m', []);
    session.addUser('go');
    expect((await run(session)).result.toolCalls).toEqual([{ id: 'x', name: 'click', input: undefined }]);
    await expect(run(session)).rejects.toThrow(/did not accept the key/);
    await expect(new CompatibleProvider('http://127.0.0.1:9').listModels()).rejects.toThrow(/Could not reach 127\.0\.0\.1:9/);
  });

  it('offers only OpenRouter models that take pictures and call tools, by their names', () => {
    const or = (id: string, input: string[], params: string[], name?: string, output = ['text']) => ({ id, name, architecture: { input_modalities: input, output_modalities: output }, supported_parameters: params });
    expect(
      pickModels([
        or('qwen/qwen2.5-vl-72b-instruct', ['text', 'image'], ['tools', 'temperature'], 'Qwen: Qwen2.5 VL 72B'),
        or('meta-llama/llama-3-8b', ['text'], ['tools'], 'Meta: Llama 3 8B'),
        or('some/vision-no-tools', ['image', 'text'], ['temperature'], 'Vision without tools'),
        or('some/image-maker', ['text', 'image'], ['tools'], 'Makes images', ['image']),
        or('anthropic/claude-x', ['image', 'text', 'file'], ['tools', 'tool_choice'], 'Anthropic: Claude X'),
        { id: 5 },
      ]),
    ).toEqual([
      { provider: 'custom', id: 'anthropic/claude-x', label: 'Anthropic: Claude X' },
      { provider: 'custom', id: 'qwen/qwen2.5-vl-72b-instruct', label: 'Qwen: Qwen2.5 VL 72B' },
    ]);
    // A server that says nothing about abilities (Ollama, LM Studio) keeps its whole list, and so does one where nothing qualifies.
    expect(pickModels([{ id: 'b' }, { id: 'a', object: 'model' }]).map((m) => m.id)).toEqual(['a', 'b']);
    expect(pickModels([or('x/text-only', ['text'], ['tools'])]).map((m) => m.id)).toEqual(['x/text-only']);
    expect(isOpenRouter('https://openrouter.ai/api/v1')).toBe(true);
    for (const other of ['http://localhost:1234/v1', 'https://openrouter.ai.example.com/v1', 'not a url']) expect(isOpenRouter(other)).toBe(false);
  });

  it('checks an OpenRouter key before connecting, and refuses to connect without one', async () => {
    server = await mockServer((req) => {
      if (req.url === '/api/v1/key') return req.headers.authorization === 'Bearer sk-or-good' ? { json: { data: { label: 'x' } } } : { status: 401, json: { error: { message: 'No auth credentials found' } } };
      return { json: { data: [{ id: 'a/vl', name: 'A VL', architecture: { input_modalities: ['image', 'text'] }, supported_parameters: ['tools'] }] } };
    });
    await new CompatibleProvider(`${server.url}/api/v1`, 'sk-or-good', true).check();
    await expect(new CompatibleProvider(`${server.url}/api/v1`, 'sk-or-bad', true).check()).rejects.toThrow(/did not accept the key/);
    await expect(new CompatibleProvider(`${server.url}/api/v1`, undefined, true).check()).rejects.toThrow(/OpenRouter needs a key/);
    // A local server needs no key and is never asked about one.
    await new CompatibleProvider(`${server.url}/v1`).check();
    expect(server.requests.map((r) => r.url)).toEqual(['/api/v1/key', '/api/v1/models', '/api/v1/key', '/v1/models']);
  });

  it('says plainly when a model cannot take pictures, and once when it cannot use tools', async () => {
    server = await mockServer((req) =>
      req.body && (req.body as any).model === 'text-only'
        ? { status: 404, json: { error: { message: 'No endpoints found that support image input', code: 404 } } }
        : (req.body as any).tools
          ? { status: 404, json: { error: { message: 'No endpoints found that support tool use. Try disabling "click".' } } }
          : { sse: [chunk({ content: 'Hi' }), chunk({}, 'stop'), done] },
    );
    const blind = new CompatibleProvider(server.url).createSession('text-only', []);
    blind.addUser('what is on screen', image);
    await expect(run(blind)).rejects.toThrow(NO_IMAGES_MESSAGE);

    const session = new CompatibleProvider(server.url).createSession('no-tools', []);
    session.addUser('click OK');
    const first = await run(session);
    expect(first.text).toBe('Hi');
    expect(first.result).toEqual({ stop: 'end', toolCalls: [], note: NO_TOOLS_NOTE });
    session.addUser('again');
    expect((await run(session)).result).toEqual({ stop: 'end', toolCalls: [] });
    expect(server.requests.slice(1).map((r) => Boolean((r.body as any).tools))).toEqual([true, false, false]);
  });

  it('accepts only plain http(s) addresses', () => {
    expect(cleanServerUrl(' http://localhost:11434/v1/ ')).toBe('http://localhost:11434/v1');
    expect(cleanServerUrl('https://openrouter.ai/api/v1?x=1#y')).toBe('https://openrouter.ai/api/v1');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'localhost:11434', 'http://user:pass@host/v1', '', 5]) expect(cleanServerUrl(bad)).toBeNull();
  });
});
