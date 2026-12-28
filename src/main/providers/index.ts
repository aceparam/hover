import type { ConnectionStatus, ProviderId } from '../../shared/types';
import { OAuthError, type OpenAIOAuth, signedOut } from '../auth/openai-oauth';
import type { Store } from '../store';
import { AnthropicProvider } from './anthropic';
import { CompatibleProvider } from './compatible';
import { GoogleProvider } from './google';
import { OpenAIProvider } from './openai';
import { type Provider, UserFacingError } from './types';

const maskKey = (key: string) => (key.length > 10 ? `${key.slice(0, 5)}…${key.slice(-4)}` : '••••');

/** Builds providers from whatever credentials the user has connected. */
export class ProviderRegistry {
  private cache = new Map<ProviderId, Provider>();
  /** Test hook: providers registered here take precedence over real ones. */
  private overrides = new Map<ProviderId, Provider>();

  constructor(private store: Store, private oauth: OpenAIOAuth) {}

  override(provider: Provider): void {
    this.overrides.set(provider.id, provider);
  }

  invalidate(id?: ProviderId): void {
    if (id) this.cache.delete(id);
    else this.cache.clear();
  }

  private openaiSignedIn(): boolean {
    const record = this.store.getOpenAIOAuth();
    return Boolean(record?.refreshToken || (record?.accessToken && (record.expiresAt ?? 0) > Date.now()));
  }

  status(): ConnectionStatus[] {
    return (['anthropic', 'openai', 'google', 'custom'] as ProviderId[]).map((provider): ConnectionStatus => {
      if (this.overrides.has(provider)) return { provider, method: 'apiKey', label: 'test' };
      if (provider === 'custom') {
        const url = this.store.getSettings().customUrl;
        let label = url;
        try {
          label = new URL(url).host;
        } catch {
          /* not set */
        }
        return url ? { provider, method: 'apiKey', label } : { provider, method: null };
      }
      if (provider === 'openai' && this.openaiSignedIn()) {
        return { provider, method: 'oauth', label: this.store.getOpenAIOAuth()?.email ?? 'ChatGPT account' };
      }
      const key = this.store.getApiKey(provider);
      return key ? { provider, method: 'apiKey', label: maskKey(key) } : { provider, method: null };
    });
  }

  get(id: ProviderId): Provider {
    const override = this.overrides.get(id);
    if (override) return override;
    const cached = this.cache.get(id);
    if (cached) return cached;
    const provider = this.build(id);
    this.cache.set(id, provider);
    return provider;
  }

  private build(id: ProviderId): Provider {
    if (id === 'openai' && this.openaiSignedIn()) {
      return new OpenAIProvider({
        method: 'oauth',
        token: async () => {
          const record = this.store.getOpenAIOAuth();
          if (!record) throw new UserFacingError('Sign in with ChatGPT again from Settings.');
          try {
            const fresh = await this.oauth.fresh(record, (r) => void this.store.setOpenAIOAuth(r));
            return fresh.accessToken!;
          } catch (err) {
            if (err instanceof OAuthError && err.code === 'signed_out') {
              void this.store.setOpenAIOAuth(signedOut(record));
              this.invalidate('openai');
              throw new UserFacingError(err.message);
            }
            throw new UserFacingError('Could not refresh your ChatGPT sign-in. Check your connection and try again.');
          }
        },
      });
    }
    if (id === 'custom') {
      const url = this.store.getSettings().customUrl;
      if (!url) throw new UserFacingError('Add your server’s address in Settings first.');
      return new CompatibleProvider(url, this.store.getApiKey('custom'));
    }
    const key = this.store.getApiKey(id);
    if (!key) throw new UserFacingError('Connect this provider in Settings first.');
    if (id === 'anthropic') return new AnthropicProvider(key);
    if (id === 'google') return new GoogleProvider(key);
    return new OpenAIProvider({ method: 'apiKey', token: async () => key });
  }
}
