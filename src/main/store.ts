import { cleanServerUrl } from './providers/compatible';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, MAX_INSTRUCTIONS, MAX_SAVED, type ProviderId, type Settings } from '../shared/types';

/** OAuth credentials from Sign in with ChatGPT. One record per registered client + account. */
export interface OpenAIOAuthRecord {
  clientId: string;
  hostId: string;
  email?: string;
  subject?: string;
  idToken?: string;
  accessToken?: string;
  refreshToken?: string;
  /** Epoch ms at which the access token expires. */
  expiresAt?: number;
  scopes?: string[];
  savedAt?: number;
}

export interface Credentials {
  apiKeys: Partial<Record<ProviderId, string>>;
  /** Present once a client has been registered; tokens are cleared on sign-out. */
  openaiOAuth?: OpenAIOAuthRecord;
}

export interface SecretBox {
  available(): Promise<boolean>;
  encrypt(plain: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

function writeAtomic(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Settings live in plain JSON. Credentials are encrypted with the OS keychain
 * (Electron safeStorage) before touching disk; when no keychain is available
 * they are kept in memory for the session only and never written.
 */
export class Store {
  private writes: Promise<void> = Promise.resolve();

  private constructor(private dir: string, private box: SecretBox, readonly persistent: boolean, private settings: Settings, private creds: Credentials) {}

  static async open(dir: string, box: SecretBox): Promise<Store> {
    let settings: Partial<Settings> = {};
    try {
      settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Partial<Settings>;
    } catch {
      /* first run */
    }
    const persistent = await box.available().catch(() => false);
    let creds: Credentials = { apiKeys: {} };
    if (persistent) {
      try {
        const parsed = JSON.parse(await box.decrypt(fs.readFileSync(path.join(dir, 'credentials.bin')))) as Credentials;
        creds = { ...parsed, apiKeys: { ...parsed.apiKeys } };
      } catch {
        /* none saved yet, or the keychain entry is gone */
      }
    }
    return new Store(dir, box, persistent, { ...DEFAULT_SETTINGS, ...settings }, creds);
  }

  /** Encrypts and writes the credentials. Writes are queued so they land in order. */
  private saveCreds(): Promise<void> {
    if (!this.persistent) return Promise.resolve();
    const snapshot = JSON.stringify(this.creds);
    this.writes = this.writes
      .then(async () => writeAtomic(path.join(this.dir, 'credentials.bin'), await this.box.encrypt(snapshot)))
      .catch(() => undefined);
    return this.writes;
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const clean: Partial<Settings> = {};
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      if (key in patch && patch[key] !== undefined) (clean as Record<string, unknown>)[key] = patch[key];
    }
    if ('actionSpeed' in clean && !['deliberate', 'balanced', 'fast'].includes(clean.actionSpeed as string)) delete clean.actionSpeed;
    if ('customUrl' in clean) clean.customUrl = clean.customUrl === '' ? '' : cleanServerUrl(clean.customUrl) ?? this.settings.customUrl;
    if ('saved' in clean) {
      const list = Array.isArray(clean.saved) ? clean.saved : [];
      clean.saved = list
        .filter((r): r is { name: string; text: string } => typeof r === 'object' && r !== null && typeof r.name === 'string' && typeof r.text === 'string' && r.name.trim() !== '' && r.text.trim() !== '')
        .slice(0, MAX_SAVED)
        .map((r) => ({ name: r.name.trim().slice(0, 60), text: r.text.trim().slice(0, 4000) }));
    }
    for (const flag of ['dryRun', 'speak', 'showClicks', 'ownPointer', 'addressedOnly'] as const) if (flag in clean && typeof clean[flag] !== 'boolean') delete clean[flag];
    if ('instructions' in clean) clean.instructions = typeof clean.instructions === 'string' ? clean.instructions.slice(0, MAX_INSTRUCTIONS) : '';
    this.settings = { ...this.settings, ...clean };
    writeAtomic(path.join(this.dir, 'settings.json'), JSON.stringify(this.settings, null, 2));
    return this.getSettings();
  }

  getApiKey(provider: ProviderId): string | undefined {
    return this.creds.apiKeys[provider];
  }

  setApiKey(provider: ProviderId, key: string | undefined): Promise<void> {
    if (key) this.creds.apiKeys[provider] = key;
    else delete this.creds.apiKeys[provider];
    return this.saveCreds();
  }

  getOpenAIOAuth(): OpenAIOAuthRecord | undefined {
    return this.creds.openaiOAuth ? { ...this.creds.openaiOAuth } : undefined;
  }

  setOpenAIOAuth(record: OpenAIOAuthRecord | undefined): Promise<void> {
    this.creds.openaiOAuth = record ? { ...record } : undefined;
    return this.saveCreds();
  }
}
