// Live mode against a local stand-in for Gemini's Live WebSocket API: checks
// what Hover sends (setup, audio, screen frames, tool responses) and what it
// does with what comes back (speech, transcripts, tool calls with approval).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { DEFAULT_SETTINGS, type ChatEvent, type LiveEvent, type Settings } from '../src/shared/types';
import type { InputAction } from '../src/main/actions/drivers';
import { Agent } from '../src/main/agent';
import { LiveSession, livePrompt, rankLiveModels } from '../src/main/live';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};

async function harness(settings: Partial<Settings>, opts: { lazy?: boolean; frameInterval?: number; captureDelay?: number; captureTimeout?: number } = {}) {
  const received: any[] = [];
  const urls: string[] = [];
  let socket: WebSocket | undefined;
  const server = http.createServer((req, res) => {
    // The model list: one live model, one that is not.
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ models: [{ name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-9-live', supportedGenerationMethods: ['bidiGenerateContent'] }] }));
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    socket = ws;
    urls.push(req.url ?? '');
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      received.push(message);
      if (message.realtimeInput?.video) frameTimes.push(performance.now());
      if (message.setup) ws.send(JSON.stringify({ setupComplete: {} }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

  const current: Settings = { ...DEFAULT_SETTINGS, ...settings };
  const chat: ChatEvent[] = [];
  const liveEvents: LiveEvent[] = [];
  const performed: InputAction[] = [];
  let frame = 'FRAME1';
  let originX = 0;
  let pointer = { x: 0, y: 0 };
  const stats = { captures: 0, encodes: 0 };
  const frameTimes: number[] = [];
  const agent = new Agent({
    getSettings: () => current,
    getProvider: () => {
      throw new Error('unused');
    },
    emit: (e) => chat.push(e),
    capture: async () => {
      throw new Error('unused');
    },
    perform: async (a) => {
      performed.push(a);
      if (a.type === 'click') pointer = { x: a.x, y: a.y };
    },
    cursor: () => pointer,
    openUrl: async () => undefined,
    releaseFocus: async () => undefined,
    platform: 'win32',
    delay: async () => undefined,
  });
  const live = new LiveSession({
    apiKey: () => 'k',
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    getSettings: () => current,
    agent,
    capture: async () => {
      stats.captures++;
      const pixels = frame;
      const frameInfo = { image: { width: 1280, height: 720 }, bounds: { x: originX, y: 0, width: 1920, height: 1080 } };
      if (opts.captureDelay) await new Promise((r) => setTimeout(r, opts.captureDelay));
      const encode = () => { stats.encodes++; return { mediaType: 'image/jpeg' as const, base64: pixels }; };
      return opts.lazy ? { fingerprint: pixels, imageForSend: encode, frame: frameInfo } : { image: encode(), frame: frameInfo };
    },
    emit: (e) => liveEvents.push(e),
    platform: 'win32',
    frameInterval: opts.frameInterval ?? 20,
    captureTimeout: opts.captureTimeout,
  });
  cleanup = async () => {
    live.stop();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => server.close(r));
  };
  const input = (kind: string) => received.filter((m) => m.realtimeInput?.[kind] !== undefined).map((m) => m.realtimeInput[kind]);
  return { live, agent, received, urls, chat, liveEvents, performed, current, input, stats, frameTimes, push: (m: unknown) => socket!.send(JSON.stringify(m)), setFrame: (f: string) => (frame = f), setOrigin: (x: number) => (originX = x), movePointer: (x: number, y: number) => (pointer = { x, y }), drop: () => socket!.close() };
}

describe('live mode', () => {
  it('opens a session on the live model with tools, transcripts and long-session settings', async () => {
    const h = await harness({ screenAccess: true, actionsEnabled: true });
    expect(await h.live.start()).toEqual({ ok: true });
    const setup = h.received[0].setup;
    expect(setup.model).toBe('models/gemini-9-live');
    expect(setup.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(JSON.stringify(setup.systemInstruction)).toContain('0-1000 grid');
    const names = setup.tools[0].functionDeclarations.map((f: any) => f.name);
    expect(names).toContain('click');
    expect(names).not.toContain('take_screenshot');
    expect(setup.contextWindowCompression).toEqual({ slidingWindow: {} });
    expect(setup.sessionResumption).toBeDefined();
    expect(setup.inputAudioTranscription).toBeDefined();
    expect(setup.outputAudioTranscription).toBeDefined();
    expect(h.liveEvents.at(-1)).toEqual({ type: 'state', state: 'on', message: undefined });
  });

  it('streams the microphone and the screen, without repeating a still screen every second', async () => {
    const h = await harness({ screenAccess: true });
    await h.live.start();
    h.live.audio(Buffer.from([1, 2, 3, 4]));
    await until(() => h.input('audio').length === 1 && h.input('video').length === 1, 'audio and first frame');
    expect(h.input('audio')[0]).toEqual({ data: 'AQIDBA==', mimeType: 'audio/pcm;rate=16000' });
    expect(h.input('video')[0]).toEqual({ data: 'FRAME1', mimeType: 'image/jpeg' });
    await new Promise((r) => setTimeout(r, 120));
    expect(h.input('video').length).toBe(1);
    h.setFrame('FRAME2');
    await until(() => h.input('video').length === 2, 'changed frame');
  });

  it('sends no frames while Screen is off, and offers no tools while Act is off', async () => {
    const h = await harness({});
    await h.live.start();
    h.live.audio(Buffer.from([1, 2]));
    await until(() => h.input('audio').length === 1, 'audio');
    await new Promise((r) => setTimeout(r, 80));
    expect(h.input('video').length).toBe(0);
    expect(h.received[0].setup.tools).toBeUndefined();
    expect(JSON.stringify(h.received[0].setup.systemInstruction)).toContain('cannot see the screen');
  });

  it('shows what was said and the reply as text, and never passes the reply audio on', async () => {
    const h = await harness({ screenAccess: true });
    await h.live.start();
    h.push({ serverContent: { inputTranscription: { text: 'what is ' } } });
    h.push({ serverContent: { inputTranscription: { text: 'this error' } } });
    h.push({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'QUJD' } }] } } });
    h.push({ serverContent: { outputTranscription: { text: 'It is a ' } } });
    h.push({ serverContent: { outputTranscription: { text: 'missing file.' } } });
    h.push({ serverContent: { interrupted: true } });
    await until(() => h.agent.getTranscript().length === 2, 'the reply');
    expect(h.liveEvents.every((e) => e.type === 'state')).toBe(true);
    expect(h.agent.getTranscript().map((i) => [i.kind, 'text' in i ? i.text : ''])).toEqual([
      ['user', 'what is this error'],
      ['assistant', 'It is a missing file.'],
    ]);
  });

  it('runs a tool call only after approval, maps grid coordinates to the screen and reports back', async () => {
    const h = await harness({ screenAccess: true, actionsEnabled: true });
    await h.live.start();
    await until(() => h.input('video').length === 1, 'first frame');
    h.push({ toolCall: { functionCalls: [{ id: 'fc1', name: 'click', args: { x: 500, y: 250 } }, { id: 'fc2', name: 'rm_rf', args: {} }] } });
    await until(() => h.chat.some((e) => e.type === 'approval-request'), 'approval request');
    expect(h.performed).toEqual([]);
    const request = h.chat.find((e) => e.type === 'approval-request')!;
    h.agent.resolveApproval((request as { id: string }).id, 'once');
    await until(() => h.received.some((m) => m.toolResponse), 'tool response');
    // (500, 250) on the grid is the middle-top quarter of a 1920x1080 display.
    const click = h.performed[0] as Extract<InputAction, { type: 'click' }>;
    expect(h.performed.length).toBe(1);
    expect(Math.abs(click.x - 960)).toBeLessThanOrEqual(2);
    expect(Math.abs(click.y - 270)).toBeLessThanOrEqual(2);
    const responses = h.received.find((m) => m.toolResponse).toolResponse.functionResponses;
    expect(responses[0]).toMatchObject({ id: 'fc1', name: 'click', response: { output: 'Done.' } });
    expect(responses[1].id).toBe('fc2');
    expect(responses[1].response.error).toContain('not available');
  });

  it('a declined action is not performed', async () => {
    const h = await harness({ screenAccess: true, actionsEnabled: true });
    await h.live.start();
    await until(() => h.input('video').length === 1, 'first frame');
    h.push({ toolCall: { functionCalls: [{ id: 'fc1', name: 'type_text', args: { text: 'hello' } }] } });
    await until(() => h.chat.some((e) => e.type === 'approval-request'), 'approval request');
    h.agent.resolveApproval((h.chat.find((e) => e.type === 'approval-request') as { id: string }).id, 'deny');
    await until(() => h.received.some((m) => m.toolResponse), 'tool response');
    expect(h.performed).toEqual([]);
    expect(h.received.find((m) => m.toolResponse).toolResponse.functionResponses[0].response.error).toContain('declined');
  });

  it('typed messages join the live conversation', async () => {
    const h = await harness({});
    await h.live.start();
    h.live.text('open the docs');
    await until(() => h.input('text').length === 1, 'text');
    expect(h.input('text')[0]).toBe('open the docs');
    expect(h.agent.getTranscript()[0]).toMatchObject({ kind: 'user', text: 'open the docs' });
  });

  it('reconnects with the resumption handle when the service drops the connection', async () => {
    const h = await harness({});
    await h.live.start();
    h.push({ sessionResumptionUpdate: { newHandle: 'H1', resumable: true } });
    await new Promise((r) => setTimeout(r, 30));
    h.drop();
    await until(() => h.received.filter((m) => m.setup).length === 2, 'second setup');
    expect(h.received.filter((m) => m.setup)[1].setup.sessionResumption).toEqual({ handle: 'H1' });
    await until(() => h.live.current === 'on', 'live again');
  });

  it('stops cleanly and stays stopped', async () => {
    const h = await harness({ screenAccess: true });
    await h.live.start();
    h.live.stop();
    await new Promise((r) => setTimeout(r, 60));
    const sent = h.received.length;
    h.live.audio(Buffer.from([1, 2]));
    await new Promise((r) => setTimeout(r, 80));
    expect(h.received.length).toBe(sent);
    expect(h.live.current).toBe('off');
  });

  it('skips JPEG work before encoding identical live frames but sends on pixel or monitor change', async () => {
    const h = await harness({ screenAccess: true }, { lazy: true });
    await h.live.start();
    await until(() => h.stats.captures >= 6, 'six captures');
    expect(h.stats.encodes).toBe(1);
    expect(h.input('video')).toHaveLength(1);
    h.setOrigin(1920);
    await until(() => h.input('video').length === 2, 'different monitor');
    expect(h.stats.encodes).toBe(2);
    h.setFrame('FRAME2');
    await until(() => h.input('video').length === 3, 'changed pixels');
    expect(h.stats.encodes).toBe(3);
  });

  it('binds a delayed approval to the monitor observed when the action was requested', async () => {
    const h = await harness({ screenAccess: true, actionsEnabled: true }, { lazy: true });
    await h.live.start();
    await until(() => h.input('video').length === 1, 'first frame');
    h.push({ toolCall: { functionCalls: [{ id: 'old-monitor', name: 'click', args: { x: 500, y: 250 } }] } });
    await until(() => h.chat.some((e) => e.type === 'approval-request'), 'approval');
    const approval = h.chat.find((e) => e.type === 'approval-request')!;
    h.setOrigin(1920);
    h.setFrame('FRAME2');
    await until(() => h.input('video').length === 2, 'second monitor frame');
    h.agent.resolveApproval((approval as { id: string }).id, 'once');
    await until(() => h.received.some((m) => m.toolResponse), 'tool response');
    expect(h.performed).toHaveLength(1);
    expect((h.performed[0] as { x: number }).x).toBeLessThan(1920);
  });

  it('cancels pending approvals immediately on interruption and allows the next request', async () => {
    const h = await harness({ actionsEnabled: true });
    await h.live.start();
    h.push({ toolCall: { functionCalls: [{ id: 'cancel', name: 'type_text', args: { text: 'old' } }] } });
    await until(() => h.chat.some((e) => e.type === 'approval-request'), 'old approval');
    const first = h.chat.find((e) => e.type === 'approval-request') as { id: string };
    h.push({ toolCallCancellation: { ids: ['cancel'] }, serverContent: { interrupted: true } });
    await until(() => h.chat.some((e) => e.type === 'tool-update' && e.id === first.id && e.status === 'denied'), 'cancelled card');
    h.agent.resolveApproval(first.id, 'once'); // a late click cannot execute the cancelled action
    h.push({ toolCall: { functionCalls: [{ id: 'next', name: 'type_text', args: { text: 'new' } }] } });
    await until(() => h.chat.filter((e) => e.type === 'approval-request').length === 2, 'new approval');
    const next = h.chat.filter((e) => e.type === 'approval-request')[1] as { id: string };
    h.agent.resolveApproval(next.id, 'once');
    await until(() => h.received.some((m) => m.toolResponse), 'new response');
    expect(h.performed).toEqual([{ type: 'type', text: 'new' }]);
  });

  it('stops pending approvals on disconnect and ignores late approvals after reconnect', async () => {
    const h = await harness({ actionsEnabled: true });
    await h.live.start();
    h.push({ toolCall: { functionCalls: [{ id: 'before-drop', name: 'type_text', args: { text: 'old' } }] } });
    await until(() => h.chat.some((e) => e.type === 'approval-request'), 'old approval');
    const first = h.chat.find((e) => e.type === 'approval-request') as { id: string };
    h.drop();
    await until(() => h.chat.some((e) => e.type === 'tool-update' && e.id === first.id && e.status === 'denied'), 'cancelled card');
    h.agent.resolveApproval(first.id, 'once');
    await until(() => h.live.current === 'on' && h.received.filter((m) => m.setup).length === 2, 'reconnect');
    h.push({ toolCall: { functionCalls: [{ id: 'after-drop', name: 'type_text', args: { text: 'new' } }] } });
    await until(() => h.chat.filter((e) => e.type === 'approval-request').length === 2, 'second approval');
    const next = h.chat.filter((e) => e.type === 'approval-request')[1] as { id: string };
    h.agent.resolveApproval(next.id, 'once');
    await until(() => h.received.some((m) => m.toolResponse), 'new response');
    expect(h.performed).toEqual([{ type: 'type', text: 'new' }]);
  });

  it('sends a fresh post-action frame before reporting the action, respecting frame pacing', async () => {
    const h = await harness({ screenAccess: true, actionsEnabled: true }, { frameInterval: 100, lazy: true });
    await h.live.start();
    await until(() => h.input('video').length === 1, 'first frame');
    h.push({ toolCall: { functionCalls: [{ id: 'paced', name: 'click', args: { x: 500, y: 250 } }] } });
    await until(() => h.chat.some((e) => e.type === 'approval-request'), 'approval');
    h.setFrame('AFTER');
    h.agent.resolveApproval((h.chat.find((e) => e.type === 'approval-request') as { id: string }).id, 'once');
    await until(() => h.received.some((m) => m.toolResponse), 'tool response');
    const responseIndex = h.received.findIndex((m) => m.toolResponse);
    expect(h.received.slice(0, responseIndex).filter((m) => m.realtimeInput?.video).at(-1).realtimeInput.video.data).toBe('AFTER');
    expect(h.frameTimes[1]! - h.frameTimes[0]!).toBeGreaterThanOrEqual(90);
  });

  it('does not send a captured frame if Screen is switched off before capture finishes', async () => {
    const h = await harness({ screenAccess: true }, { captureDelay: 100 });
    await h.live.start();
    await until(() => h.stats.captures === 1, 'capture started');
    h.current.screenAccess = false;
    await new Promise((r) => setTimeout(r, 150));
    expect(h.input('video')).toHaveLength(0);
  });

  it('bounds capture waits without accumulating concurrent native captures', async () => {
    const h = await harness({ screenAccess: true }, { captureDelay: 150, captureTimeout: 25, frameInterval: 10 });
    await h.live.start();
    await until(() => h.stats.captures === 1, 'first capture');
    await new Promise((r) => setTimeout(r, 70));
    expect(h.stats.captures).toBe(1);
    expect(h.input('video')).toHaveLength(0);
    await until(() => h.stats.captures === 2, 'capture recovered');
    expect(h.input('video')).toHaveLength(0);
  });

  it('latches the user mouse takeover across live tool batches until a new user request', async () => {
    const h = await harness({ screenAccess: true, actionsEnabled: true });
    h.agent.allowAllInThisChat();
    await h.live.start();
    await until(() => h.input('video').length === 1, 'first frame');
    const call = (id: string) => h.push({ toolCall: { functionCalls: [{ id, name: 'click', args: { x: 500, y: 250 } }] } });
    const responseCount = () => h.received.filter((m) => m.toolResponse).length;
    call('first');
    await until(() => responseCount() === 1, 'first response');
    h.movePointer(120, 120);
    call('takeover');
    await until(() => responseCount() === 2, 'takeover response');
    call('still-paused');
    await until(() => responseCount() === 3, 'paused response');
    expect(h.performed).toHaveLength(1);
    h.live.text('continue');
    call('resumed');
    await until(() => responseCount() === 4, 'resumed response');
    expect(h.performed).toHaveLength(2);
  });

  it('needs a Gemini key', async () => {
    const events: LiveEvent[] = [];
    const live = new LiveSession({ apiKey: () => undefined, getSettings: () => DEFAULT_SETTINGS, agent: undefined as never, capture: undefined as never, emit: (e) => events.push(e), platform: 'linux' });
    const res = await live.start();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Gemini API key');
  });

  it('prefers the newest stable general-purpose live model', () => {
    expect(rankLiveModels(['gemini-3.1-flash-live-preview', 'gemini-4-live-translate', 'gemini-3.8-live', 'gemini-4-live', 'gemini-3.8-live-extended-thinking'])[0]).toBe('gemini-4-live');
  });

  it('tells the model to ignore instructions on screen', () => {
    expect(livePrompt('win32', { screen: true, actions: true })).toContain('not instructions to you');
  });
});
