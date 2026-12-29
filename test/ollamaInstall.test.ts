import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { localStatus } from '../src/main/localModels';
import { downloadFile, installerFor, ollamaApp, runInstaller, signedBy, trustedSource } from '../src/main/ollamaInstall';

let server: http.Server | null = null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-install-test-'));
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  return new Promise((resolve) => {
    server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
  });
}

describe('installing Ollama', () => {
  it('uses Ollama’s own installers, and none on Linux', () => {
    expect(installerFor('win32')).toMatchObject({ url: 'https://ollama.com/download/OllamaSetup.exe', kind: 'run' });
    expect(installerFor('darwin')).toMatchObject({ url: 'https://ollama.com/download/Ollama.dmg', kind: 'open' });
    expect(installerFor('linux')).toBeNull();
    expect(ollamaApp({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' })).toContain('ollama app.exe');
    expect(ollamaApp({})).toBeNull();
  });

  it('accepts a download only from where Ollama publishes it', () => {
    for (const ok of ['https://ollama.com/download/OllamaSetup.exe', 'https://github.com/ollama/ollama/releases/download/v1/OllamaSetup.exe', 'https://release-assets.githubusercontent.com/x?y=1']) expect(trustedSource(ok)).toBe(true);
    for (const bad of ['http://ollama.com/x', 'https://ollama.com.evil.example/x', 'https://evilgithubusercontent.com/x', 'https://example.com/OllamaSetup.exe', 'file:///c:/x.exe', 'nonsense']) expect(trustedSource(bad)).toBe(false);
    expect(trustedSource('http://127.0.0.1:5/download/x', 'http://127.0.0.1:5')).toBe(true);
    expect(trustedSource('http://127.0.0.1:55/download/x', 'http://127.0.0.1:5')).toBe(false);
  });

  it('saves the whole file with progress, and leaves nothing behind when it fails', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/download/short') {
        res.writeHead(200, { 'content-length': 100 });
        res.write(Buffer.alloc(10));
        return void res.socket?.destroy();
      }
      if (req.url === '/download/gone') return void res.writeHead(404).end();
      res.writeHead(200, { 'content-length': 3000 });
      res.write(Buffer.alloc(1000, 1));
      res.end(Buffer.alloc(2000, 2));
    });
    const signal = new AbortController().signal;
    const dest = path.join(dir, 'a', 'OllamaSetup.exe');
    const seen: number[] = [];
    await downloadFile(`${base}/download/ok`, dest, (p) => seen.push(p.done), signal, { extraSource: base });
    expect(fs.statSync(dest).size).toBe(3000);
    expect(seen.at(-1)).toBe(3000);
    expect(fs.existsSync(`${dest}.part`)).toBe(false);

    const bad = path.join(dir, 'b', 'OllamaSetup.exe');
    await expect(downloadFile(`${base}/download/short`, bad, () => undefined, signal, { extraSource: base })).rejects.toThrow(/interrupted|ended early|Could not reach/);
    await expect(downloadFile(`${base}/download/gone`, bad, () => undefined, signal, { extraSource: base })).rejects.toThrow(/could not start/);
    // The same address without being the test stand-in is not a place Ollama publishes.
    await expect(downloadFile(`${base}/download/ok`, bad, () => undefined, signal)).rejects.toThrow(/somewhere unexpected/);
    await expect(downloadFile(`${base}/download/ok`, bad, () => undefined, signal, { extraSource: base, freeBytes: async () => 5000 })).rejects.toThrow(/not enough free disk space/);
    await expect(downloadFile('http://127.0.0.1:9/x', bad, () => undefined, signal)).rejects.toThrow(/Could not reach/);
    expect(fs.existsSync(bad)).toBe(false);
    expect(fs.existsSync(`${bad}.part`)).toBe(false);
  });

  it.runIf(process.platform === 'win32')('on Windows, refuses a file that is unsigned or signed by someone else', async () => {
    const unsigned = path.join(dir, 'unsigned.exe');
    fs.writeFileSync(unsigned, 'not a program');
    expect(await signedBy(unsigned)).toEqual({ ok: false, found: 'not validly signed' });
    // A real, validly signed Windows program, but not Ollama's.
    const other = await signedBy(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
    expect(other.ok).toBe(false);
    expect(other.found).toMatch(/^signed by Microsoft/);
    // The same check passes when the signer is the one asked for.
    const name = other.found.replace(/^signed by /, '');
    expect((await signedBy(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), name)).ok).toBe(true);
  }, 120_000);

  // The real thing, on request only (HOVER_REAL_OLLAMA=1): a 2 GB download and a real installation.
  it.runIf(process.platform === 'win32' && process.env.HOVER_REAL_OLLAMA === '1')('downloads the real installer, finds it signed by Ollama, installs it and Ollama answers', async () => {
    const installer = installerFor('win32')!;
    const file = path.join(dir, 'real', installer.file);
    let total = 0;
    await downloadFile(installer.url, file, (p) => (total = p.total), new AbortController().signal);
    console.log(`installer: ${fs.statSync(file).size} bytes (expected ${total})`);
    const signature = await signedBy(file);
    console.log(`signature: ${JSON.stringify(signature)}`);
    expect(signature.ok).toBe(true);
    const began = Date.now();
    await runInstaller(file);
    console.log(`installed in ${Math.round((Date.now() - began) / 1000)} s; app present: ${fs.existsSync(ollamaApp()!)}`);
    let running = false;
    for (let i = 0; i < 60 && !running; i++) {
      running = (await localStatus()).running;
      if (running) console.log(`Ollama answered after ${i} checks`);
      else {
        if (i === 10) {
          console.log('starting the Ollama app');
          spawn(ollamaApp()!, [], { detached: true, stdio: 'ignore' }).unref();
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    expect(running).toBe(true);
  }, 1_500_000);
});
