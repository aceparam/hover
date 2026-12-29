/**
 * Installing Ollama for the user, when they ask for it: Hover downloads
 * Ollama's own installer from ollama.com and, on Windows, runs it only if
 * Windows confirms it is signed by Ollama.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PullProgress } from './localModels';

export interface Installer {
  url: string;
  file: string;
  /** How it ends: Hover runs the installer itself, or opens it for the user to finish. */
  kind: 'run' | 'open';
}

/** Ollama's official installer for this system, or null where Hover does not install it (Linux needs an administrator password in a terminal). */
export function installerFor(platform: NodeJS.Platform): Installer | null {
  if (platform === 'win32') return { url: 'https://ollama.com/download/OllamaSetup.exe', file: 'OllamaSetup.exe', kind: 'run' };
  if (platform === 'darwin') return { url: 'https://ollama.com/download/Ollama.dmg', file: 'Ollama.dmg', kind: 'open' };
  return null;
}

/** The organisation Windows must name as the installer's signer. */
export const SIGNER = 'Ollama Inc.';

/** Where the download may end up after redirects: Ollama publishes its installers as GitHub release files. */
export function trustedSource(address: string, extra?: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (extra && address.startsWith(`${extra}/`)) return true;
  if (url.protocol !== 'https:') return false;
  return url.hostname === 'ollama.com' || url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com');
}

/** Downloads to a file, reporting progress. Leaves nothing behind when it fails or is cancelled. */
export async function downloadFile(url: string, dest: string, onProgress: (p: PullProgress) => void, signal: AbortSignal, opts: { extraSource?: string; freeBytes?: (dir: string) => Promise<number> } = {}): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { signal, redirect: 'follow' });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error('Could not reach ollama.com. Check your connection and try again.');
  }
  if (!res.ok || !res.body) throw new Error(`The download could not start (error ${res.status}).`);
  if (!trustedSource(res.url, opts.extraSource)) throw new Error('The download was sent somewhere unexpected, so it was not used.');
  const total = Number(res.headers.get('content-length')) || 0;
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const free = await (opts.freeBytes ?? freeBytes)(path.dirname(dest));
  if (total && free < total * 2.2) {
    await res.body.cancel().catch(() => undefined);
    throw new Error(`There is not enough free disk space: the installer is ${(total / 1e9).toFixed(1)} GB and needs about twice that to install.`);
  }
  const part = `${dest}.part`;
  const out = fs.createWriteStream(part);
  let done = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      done += chunk.length;
      onProgress({ status: 'Downloading Ollama', done, total });
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    if (total && done !== total) throw new Error('The download ended early. Try again.');
    await fs.promises.rename(part, dest);
  } catch (err) {
    out.destroy();
    await fs.promises.rm(part, { force: true });
    if (signal.aborted) throw err;
    throw err instanceof Error && /ended early|disk/.test(err.message) ? err : new Error('The download was interrupted. Try again.');
  }
}

async function freeBytes(dir: string): Promise<number> {
  try {
    const s = await fs.promises.statfs(dir);
    return s.bavail * s.bsize;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * Asks Windows whether the file carries a valid signature from the expected signer.
 * The path reaches PowerShell through the environment, never as part of the command.
 */
export function signedBy(file: string, signer = SIGNER): Promise<{ ok: boolean; found: string }> {
  const script = '$s = Get-AuthenticodeSignature -LiteralPath $env:HOVER_CHECK_FILE; $o = ""; if ($s.SignerCertificate) { $o = $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) }; Write-Output ("{0}|{1}" -f $s.Status, $o)';
  return new Promise((resolve) => {
    // A module path left by a newer PowerShell stops Windows PowerShell from loading the signature check: it finds its own without one.
    // It is given its own (whatever the letter case of the inherited name).
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) if (key.toLowerCase() !== 'psmodulepath') env[key] = value;
    const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
    env.PSModulePath = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
    execFile(path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...env, HOVER_CHECK_FILE: file }, timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
      const [status = '', name = ''] = String(stdout).trim().split('|');
      if (err || !status) return resolve({ ok: false, found: `the signature could not be checked${stderr ? ` (${String(stderr).replace(/\s+/g, ' ').trim().slice(0, 160)})` : ''}` });
      resolve({ ok: status === 'Valid' && name === signer, found: status === 'Valid' ? `signed by ${name || 'an unnamed signer'}` : 'not validly signed' });
    });
  });
}

/** Runs the installer showing only its progress window, and waits for it to finish. */
export function runInstaller(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['/SP-', '/SILENT', '/NORESTART'], { stdio: 'ignore', windowsHide: false });
    child.once('error', () => reject(new Error('The installer could not be started.')));
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(code === 2 || code === 5 ? 'The installation was cancelled.' : `The installer stopped with error ${code}.`))));
  });
}

/** Where the installer puts the app that keeps Ollama running. */
export function ollamaApp(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama app.exe') : null;
}
