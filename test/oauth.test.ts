// Runs the Sign in with ChatGPT flow against a local stand-in for OpenAI's
// auth server, with a real signed ID token, to check the protocol end to end.
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { OAuthError, OpenAIOAuth, type OAuthEndpoints } from '../src/main/auth/openai-oauth';
import { challengeFor } from '../src/main/auth/pkce';
import type { OpenAIOAuthRecord } from '../src/main/store';
import { mockServer, type MockServer } from './helpers';

let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

interface Opts {
  scope?: string;
  denied?: boolean;
  wrongState?: boolean;
  refreshError?: string;
}

async function setup(opts: Opts = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const seen: { authorize?: URLSearchParams; token: URLSearchParams[]; revoked?: URLSearchParams } = { token: [] };
  let issuer = '';
  const scope = opts.scope ?? 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
  let refreshCount = 0;

  server = await mockServer((req) => {
    if (req.url.startsWith('/.well-known')) return { json: { jwks_uri: `${issuer}/jwks`, revocation_endpoint: `${issuer}/revoke` } };
    if (req.url === '/jwks') return { json: { keys: [jwk] } };
    if (req.url === '/revoke') {
      seen.revoked = new URLSearchParams(req.body);
      return { json: {} };
    }
    return { status: 404 };
  });
  issuer = server.url;

  // The token endpoint needs async signing, so it is a separate fetch stub.
  const fetchStub: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url !== `${issuer}/token`) return fetch(input, init);
    const form = new URLSearchParams(String(init?.body));
    seen.token.push(form);
    if (form.get('grant_type') === 'refresh_token') {
      if (opts.refreshError) return Response.json({ error: opts.refreshError }, { status: 400 });
      refreshCount++;
      return Response.json({ access_token: `at-${refreshCount + 1}`, refresh_token: `rt-${refreshCount + 1}`, expires_in: 3600, scope });
    }
    const challenge = seen.authorize!.get('code_challenge');
    if (challengeFor(form.get('code_verifier') ?? '') !== challenge) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const idToken = await new SignJWT({ email: 'user@example.com', nonce: seen.authorize!.get('nonce') })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(form.get('client_id')!)
      .setSubject('user-123')
      .setExpirationTime('5m')
      .sign(privateKey);
    return Response.json({ access_token: 'at-1', refresh_token: 'rt-1', id_token: idToken, token_type: 'Bearer', expires_in: 3600, scope });
  };

  const endpoints: OAuthEndpoints = { issuer, authorize: `${issuer}/authorize`, token: `${issuer}/token`, discovery: `${issuer}/.well-known/openid-configuration` };
  const oauth = new OpenAIOAuth({
    endpoints,
    fetch: fetchStub,
    // Plays the part of the browser: "approves" and follows the redirect back to the app.
    openUrl: async (url) => {
      const q = new URL(url).searchParams;
      seen.authorize = q;
      const back = new URL(q.get('redirect_uri')!);
      back.searchParams.set('state', opts.wrongState ? 'forged' : q.get('state')!);
      if (opts.denied) back.searchParams.set('error', 'access_denied');
      else {
        back.searchParams.set('code', 'auth-code');
        back.searchParams.set('scope', scope);
        back.searchParams.set('client_id', q.get('client_id') === 'dynamic_agent_client' ? 'oaiapp_issued' : q.get('client_id')!);
      }
      const res = await fetch(back);
      if (opts.wrongState) {
        expect(res.status).toBe(400);
        oauth.cancel();
      }
    },
  });
  return { oauth, seen, issuer };
}

describe('Sign in with ChatGPT', () => {
  it('registers on first sign-in and returns verified credentials', async () => {
    const { oauth, seen } = await setup();
    const record = await oauth.signIn();

    const a = seen.authorize!;
    expect(a.get('client_id')).toBe('dynamic_agent_client');
    expect(a.get('agent_name_hint')).toBe('Hover');
    expect(a.get('response_type')).toBe('code');
    expect(a.get('code_challenge_method')).toBe('S256');
    expect(a.get('resource')).toBe('https://api.openai.com/v1');
    expect(a.get('scope')).toBe('openid profile email offline_access resource.invoke chatgpt.tokens.use.direct');
    expect(a.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    // The format OpenAI's authorize endpoint accepts; a bare UUID gets invalid_authorize_request.
    expect(a.get('ext_agent_host_id')).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    const t = seen.token[0]!;
    expect(t.get('grant_type')).toBe('authorization_code');
    expect(t.get('client_id')).toBe('oaiapp_issued'); // the issued ID, never the registration placeholder
    expect(t.get('redirect_uri')).toBe(a.get('redirect_uri'));
    expect(t.get('resource')).toBe('https://api.openai.com/v1');

    expect(record).toMatchObject({ clientId: 'oaiapp_issued', email: 'user@example.com', subject: 'user-123', accessToken: 'at-1', refreshToken: 'rt-1' });
    expect(record.hostId).toBe(a.get('ext_agent_host_id'));
    expect(record.expiresAt).toBeGreaterThan(Date.now());
  });

  it('reuses the registration when signing in again', async () => {
    const { oauth, seen } = await setup();
    const previous: OpenAIOAuthRecord = { clientId: 'oaiapp_saved', hostId: 'urn:uuid:11111111-2222-4333-8444-555555555555', email: 'user@example.com', idToken: 'old-id-token' };
    const record = await oauth.signIn(previous);
    expect(seen.authorize!.get('client_id')).toBe('oaiapp_saved');
    expect(seen.authorize!.get('ext_agent_host_id')).toBe('urn:uuid:11111111-2222-4333-8444-555555555555');
    expect(seen.authorize!.get('agent_name_hint')).toBeNull();
    expect(seen.authorize!.get('id_token_hint')).toBe('old-id-token');
    expect(seen.authorize!.get('login_hint')).toBe('user@example.com');
    expect(record.clientId).toBe('oaiapp_saved');
  });

  it('stops when the user declines', async () => {
    const { oauth, seen } = await setup({ denied: true });
    await expect(oauth.signIn()).rejects.toThrow(/declined/);
    expect(seen.token).toHaveLength(0);
  });

  it('ignores a callback that does not carry its state', async () => {
    const { oauth, seen } = await setup({ wrongState: true });
    await expect(oauth.signIn()).rejects.toThrow(/cancelled/);
    expect(seen.token).toHaveLength(0);
  });

  it('refuses a sign-in that did not grant plan usage', async () => {
    const { oauth } = await setup({ scope: 'openid profile email' });
    await expect(oauth.signIn()).rejects.toMatchObject({ code: 'plan_scope_missing' });
  });

  it('refreshes once for concurrent callers and stores the rotated token', async () => {
    const { oauth, seen } = await setup();
    const expired: OpenAIOAuthRecord = { clientId: 'oaiapp_1', hostId: 'h', accessToken: 'old', refreshToken: 'rt-1', expiresAt: Date.now() - 1 };
    const saved: OpenAIOAuthRecord[] = [];
    const [a, b] = await Promise.all([oauth.fresh(expired, (r) => saved.push(r)), oauth.fresh(expired, (r) => saved.push(r))]);
    expect(seen.token).toHaveLength(1);
    expect(seen.token[0]!.get('client_id')).toBe('oaiapp_1');
    expect(seen.token[0]!.get('scope')).toBeNull();
    expect(a.accessToken).toBe('at-2');
    expect(b.refreshToken).toBe('rt-2');
    expect(saved).toHaveLength(1);

    const valid = { ...a };
    expect(await oauth.fresh(valid, () => saved.push(valid))).toBe(valid);
    expect(seen.token).toHaveLength(1);
  });

  it('signs out locally when the refresh token is no longer usable', async () => {
    const { oauth } = await setup({ refreshError: 'refresh_token_reused' });
    const saved: OpenAIOAuthRecord[] = [];
    const expired: OpenAIOAuthRecord = { clientId: 'oaiapp_1', hostId: 'h', email: 'e', accessToken: 'old', refreshToken: 'rt', expiresAt: 0 };
    await expect(oauth.fresh(expired, (r) => saved.push(r))).rejects.toBeInstanceOf(OAuthError);
    expect(saved).toEqual([{ clientId: 'oaiapp_1', hostId: 'h', email: 'e', subject: undefined }]);
  });

  it('revokes the refresh token on sign-out', async () => {
    const { oauth, seen } = await setup();
    expect(await oauth.revoke({ clientId: 'oaiapp_1', hostId: 'h', refreshToken: 'rt-1' })).toBe(true);
    expect(Object.fromEntries(seen.revoked!)).toEqual({ token: 'rt-1', token_type_hint: 'refresh_token', client_id: 'oaiapp_1' });
  });
});
