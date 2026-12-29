import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanModelName, LOCAL_SUGGESTIONS, localStatus, modelAbilities, PullTally, pullModel, suggestFor } from '../src/main/localModels';
import { CompatibleProvider } from '../src/main/providers/compatible';

let server: http.Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

function serve(handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<string> {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => handler(req, body, res));
    });
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
  });
}

describe('setting up a model on this computer', () => {
  it('accepts model names and nothing that could be a path, a flag or an address', () => {
    for (const ok of ['qwen3-vl:4b', 'llama3.2', 'hf.co/someone/model-GGUF:Q4_K_M', ' Gemma3:4b ']) expect(cleanModelName(ok)).toBe(ok.trim().toLowerCase());
    for (const bad of ['', '-rf', '../x', 'a b', 'http://x/y', 'a//b', 'a:b:c', 'x'.repeat(121), 5, null, 'name;rm']) expect(cleanModelName(bad)).toBeNull();
  });

  it('suggests a model that fits the memory, smallest when there is little', () => {
    expect(suggestFor(4)).toBe(LOCAL_SUGGESTIONS[0]!.name);
    expect(suggestFor(16)).toBe('qwen3-vl:4b');
    expect(suggestFor(64)).toBe(LOCAL_SUGGESTIONS.at(-1)!.name);
    for (const s of LOCAL_SUGGESTIONS) expect(cleanModelName(s.name)).toBe(s.name);
  });

  it('adds the parts of a download into one figure and passes on an error', () => {
    const t = new PullTally();
    expect(t.line('{"status":"pulling manifest"}')).toEqual({ status: 'pulling manifest', done: 0, total: 0 });
    t.line('{"status":"pulling aaa","digest":"sha256:aaa","total":1000,"completed":250}');
    expect(t.line('{"status":"pulling bbb","digest":"sha256:bbb","total":1000}')).toEqual({ status: 'Downloading', done: 250, total: 2000 });
    expect(t.line('{"status":"pulling aaa","digest":"sha256:aaa","total":1000,"completed":5000}')!.done).toBe(1000);
    expect(t.line('not json')).toBeNull();
    expect(() => t.line('{"error":"pull model manifest: file does not exist"}')).toThrow(/does not exist/);
  });

  it('reports whether Ollama is running and what it has', async () => {
    const base = await serve((req, _b, res) => res.end(req.url === '/api/tags' ? JSON.stringify({ models: [{ name: 'qwen3-vl:4b', size: 3300000000 }, { nope: 1 }] }) : '{}'));
    expect(await localStatus(base)).toEqual({ running: true, installed: [{ name: 'qwen3-vl:4b', bytes: 3300000000 }] });
    expect(await localStatus('http://127.0.0.1:9')).toEqual({ running: false, installed: [] });
  });

  it('downloads with progress, and fails plainly on an error, a cut-off download or a cancel', async () => {
    let asked = '';
    const base = await serve((req, body, res) => {
      const model = (JSON.parse(body) as { model: string }).model;
      asked = `${req.method} ${req.url} ${model}`;
      if (model === 'missing') return void res.writeHead(200).end('{"error":"pull model manifest: file does not exist"}\n');
      res.writeHead(200);
      res.write('{"status":"pulling manifest"}\n{"status":"pulling aaa","digest":"sha256:aaa","total":100,"comp');
      if (model === 'slow') return;
      res.write('leted":40}\n');
      if (model === 'cut') return void res.end();
      res.end('{"status":"pulling aaa","digest":"sha256:aaa","total":100,"completed":100}\n{"status":"success"}');
    });
    const seen: string[] = [];
    await pullModel('qwen3-vl:2b', (p) => seen.push(`${p.status} ${p.done}/${p.total}`), new AbortController().signal, base);
    expect(asked).toBe('POST /api/pull qwen3-vl:2b');
    expect(seen).toEqual(['pulling manifest 0/0', 'Downloading 40/100', 'Downloading 100/100', 'success 100/100']);
    await expect(pullModel('missing', () => undefined, new AbortController().signal, base)).rejects.toThrow(/does not exist/);
    await expect(pullModel('cut', () => undefined, new AbortController().signal, base)).rejects.toThrow(/ended before/);
    const abort = new AbortController();
    const slow = pullModel('slow', () => abort.abort(), abort.signal, base);
    await expect(slow).rejects.toThrow();
    await expect(pullModel('x', () => undefined, new AbortController().signal, 'http://127.0.0.1:9')).rejects.toThrow(/Could not reach Ollama/);
  });

  it('reads what a model can do', async () => {
    const base = await serve((_r, _b, res) => res.end(JSON.stringify({ capabilities: ['completion', 'vision', 7] })));
    expect(await modelAbilities('m', base)).toEqual(['completion', 'vision']);
    expect(await modelAbilities('m', 'http://127.0.0.1:9')).toEqual([]);
  });

  it('asks again without tools when the model cannot use them, and does not offer them after that', async () => {
    const bodies: { tools?: unknown }[] = [];
    const base = await serve((_r, body, res) => {
      const parsed = JSON.parse(body) as { tools?: unknown };
      bodies.push(parsed);
      if (parsed.tools) return void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'registry.ollama.ai/library/gemma3:4b does not support tools' } }));
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    const session = new CompatibleProvider(`${base}/v1`).createSession('gemma3:4b', []);
    const tools = [{ name: 'click', group: 'action' as const, description: 'd', parameters: { type: 'object' as const, properties: {}, required: [], additionalProperties: false as const } }];
    let text = '';
    for (let i = 0; i < 2; i++) {
      session.addUser('hello');
      await session.step({ system: 's', tools, signal: new AbortController().signal, onText: (d) => (text += d) });
    }
    expect(text).toBe('HiHi');
    expect(bodies.map((b) => Boolean(b.tools))).toEqual([true, false, false]);
  });
});
