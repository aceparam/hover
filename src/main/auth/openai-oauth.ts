// Sign in with ChatGPT — the flow OpenAI documents for open-source clients
// (https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
//
// Authorization code + PKCE over a 127.0.0.1 loopback redirect, opened in the
// user's own browser. Hover never sees the user's password. The first sign-in
// registers this install as a client (`dynamic_agent_client`) and OpenAI issues
// a client ID that is reused afterwards. No client secret is involved.

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { challengeFor, randomToken } from './pkce';
import type { OpenAIOAuthRecord } from '../store';

export const OPENAI_RESOURCE = 'https://api.openai.com/v1';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const REGISTRATION_CLIENT_ID = 'dynamic_agent_client';
const CALLBACK_PATH = '/auth/callback';
const PREFERRED_PORT = 1455;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const HOST_ID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Refresh errors after which the saved tokens are unusable and the user must sign in again. */
const TERMINAL_REFRESH_ERRORS = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

export interface OAuthEndpoints {
  issuer: string;
  authorize: string;
  token: string;
  discovery: string;
}

export const OPENAI_ENDPOINTS: OAuthEndpoints = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  discovery: 'https://auth.openai.com/.well-known/openid-configuration',
};

export class OAuthError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  error?: string | { code?: string; message?: string };
  error_description?: string;
}

interface Discovery {
  jwks_uri?: string;
  revocation_endpoint?: string;
}

export interface OAuthDeps {
  endpoints?: OAuthEndpoints;
  openUrl: (url: string) => Promise<void> | void;
  fetch?: typeof fetch;
  /** Overridable for tests; verifies the ID token and returns its claims. */
  verifyIdToken?: (idToken: string, clientId: string, nonce: string) => Promise<{ sub?: string; email?: string }>;
}

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>Hover</title><body style="font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#eee"><div style="text-align:center"><h2>${title}</h2><p>${body}</p></div>`;

export class OpenAIOAuth {
  private endpoints: OAuthEndpoints;
  private fetchFn: typeof fetch;
  private pending: { cancel: (reason: Error) => void } | null = null;
  private refreshing: Promise<OpenAIOAuthRecord> | null = null;
  private discovery: Promise<Discovery> | null = null;

  constructor(private deps: OAuthDeps) {
    this.endpoints = deps.endpoints ?? OPENAI_ENDPOINTS;
    this.fetchFn = deps.fetch ?? fetch;
  }

  private getDiscovery(): Promise<Discovery> {
    this.discovery ??= this.fetchFn(this.endpoints.discovery)
      .then((r) => r.json() as Promise<Discovery>)
      .catch((err) => {
        this.discovery = null;
        throw err;
      });
    return this.discovery;
  }

  private async verifyIdToken(idToken: string, clientId: string, nonce: string) {
    if (this.deps.verifyIdToken) return this.deps.verifyIdToken(idToken, clientId, nonce);
    const { jwks_uri } = await this.getDiscovery();
    if (!jwks_uri) throw new OAuthError('OpenAI did not publish signing keys.');
    const { payload } = await jwtVerify(idToken, createRemoteJWKSet(new URL(jwks_uri)), {
      issuer: this.endpoints.issuer,
      audience: clientId,
    });
    if (payload.nonce !== nonce) throw new OAuthError('Sign-in response did not match this request (nonce).');
    return { sub: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined };
  }

  private async postToken(params: Record<string, string>): Promise<TokenResponse> {
    const res = await this.fetchFn(this.endpoints.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    let body: TokenResponse = {};
    try {
      body = (await res.json()) as TokenResponse;
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok || body.error) {
      const code = typeof body.error === 'string' ? body.error : body.error?.code;
      const msg = body.error_description ?? (typeof body.error === 'object' ? body.error?.message : undefined);
      throw new OAuthError(msg ?? `Token request failed (${res.status}${code ? `, ${code}` : ''}).`, code);
    }
    return body;
  }

  cancel(): void {
    this.pending?.cancel(new OAuthError('Sign-in cancelled.', 'cancelled'));
  }

  /**
   * Runs the browser sign-in. `previous` is the saved registration, if any: its
   * client ID and host ID are reused so the same install is not registered twice.
   */
  async signIn(previous?: OpenAIOAuthRecord): Promise<OpenAIOAuthRecord> {
    this.cancel();
    const state = randomToken();
    const nonce = randomToken();
    const verifier = randomToken(48);
    // OpenAI rejects the request unless the host ID is a UUID URN ("urn:uuid:…"); a bare UUID is refused.
    const hostId = previous?.hostId && HOST_ID.test(previous.hostId) ? previous.hostId : `urn:uuid:${crypto.randomUUID()}`;
    const requestClientId = previous?.clientId ?? REGISTRATION_CLIENT_ID;

    const server = http.createServer();
    let port: number;
    try {
      port = await listen(server, PREFERRED_PORT);
    } catch {
      port = await listen(server, 0);
    }
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;

    try {
      const callback = await new Promise<URLSearchParams>((resolve, reject) => {
        const timer = setTimeout(() => reject(new OAuthError('Sign-in timed out.', 'timeout')), SIGN_IN_TIMEOUT_MS);
        this.pending = { cancel: reject };
        server.on('request', (req, res) => {
          const url = new URL(req.url ?? '/', redirectUri);
          if (url.pathname !== CALLBACK_PATH) {
            res.writeHead(404).end();
            return;
          }
          // Ignore anything that does not carry our state: only the real redirect may finish the flow.
          if (url.searchParams.get('state') !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html' }).end(page('Sign-in failed', 'This response did not match the sign-in Hover started.'));
            return;
          }
          const failed = url.searchParams.get('error');
          res
            .writeHead(200, { 'Content-Type': 'text/html' })
            .end(failed ? page('Sign-in was not completed', 'You can close this tab and try again from Hover.') : page('Signed in', 'You can close this tab and return to Hover.'));
          clearTimeout(timer);
          resolve(url.searchParams);
        });

        const query = new URLSearchParams({
          client_id: requestClientId,
          ext_agent_host_id: hostId,
          response_type: 'code',
          redirect_uri: redirectUri,
          scope: SCOPES,
          resource: OPENAI_RESOURCE,
          state,
          nonce,
          code_challenge_method: 'S256',
          code_challenge: challengeFor(verifier),
        });
        if (!previous?.clientId) query.set('agent_name_hint', 'Hover');
        if (previous?.idToken) query.set('id_token_hint', previous.idToken);
        if (previous?.email) query.set('login_hint', previous.email);
        Promise.resolve(this.deps.openUrl(`${this.endpoints.authorize}?${query}`)).catch(reject);
      });

      const error = callback.get('error');
      if (error) {
        throw new OAuthError(error === 'access_denied' ? 'Sign-in was declined.' : `Sign-in failed (${error}).`, error);
      }
      const code = callback.get('code');
      if (!code) throw new OAuthError('Sign-in response had no authorization code.');

      const issuedClientId = callback.get('client_id') ?? previous?.clientId;
      if (!issuedClientId || issuedClientId === REGISTRATION_CLIENT_ID) {
        throw new OAuthError('OpenAI did not issue a client ID for this app.');
      }
      if (previous?.clientId && issuedClientId !== previous.clientId) {
        throw new OAuthError('Sign-in response was for a different app registration.');
      }

      const tokens = await this.postToken({
        grant_type: 'authorization_code',
        client_id: issuedClientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource: OPENAI_RESOURCE,
      });
      if (!tokens.access_token || !tokens.id_token) throw new OAuthError('Sign-in response was missing tokens.');

      const claims = await this.verifyIdToken(tokens.id_token, issuedClientId, nonce);
      const scopes = (tokens.scope ?? callback.get('scope') ?? '').split(/\s+/).filter(Boolean);
      if (!scopes.includes(PLAN_SCOPE)) {
        throw new OAuthError(
          'You signed in, but did not allow Hover to use your ChatGPT plan. Sign in again and allow plan usage, or add an OpenAI API key instead.',
          'plan_scope_missing',
        );
      }

      return {
        clientId: issuedClientId,
        hostId,
        email: claims.email,
        subject: claims.sub,
        idToken: tokens.id_token,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
        scopes,
        savedAt: Date.now(),
      };
    } finally {
      this.pending = null;
      server.close();
      server.closeAllConnections?.();
    }
  }

  /**
   * Returns a record whose access token is valid for at least a minute, refreshing
   * it when needed. Refreshes are serialized because refresh tokens rotate.
   * `save` is called with the updated record (or with tokens cleared when the
   * refresh token is no longer usable).
   */
  async fresh(record: OpenAIOAuthRecord, save: (r: OpenAIOAuthRecord) => void): Promise<OpenAIOAuthRecord> {
    if (record.accessToken && record.expiresAt && record.expiresAt - Date.now() > 60_000) return record;
    if (!record.refreshToken) throw new OAuthError('Your ChatGPT sign-in has expired. Sign in again.', 'signed_out');
    this.refreshing ??= (async () => {
      try {
        const tokens = await this.postToken({
          grant_type: 'refresh_token',
          client_id: record.clientId,
          refresh_token: record.refreshToken!,
          resource: OPENAI_RESOURCE,
        });
        if (!tokens.access_token) throw new OAuthError('Refresh response was missing an access token.');
        const next: OpenAIOAuthRecord = {
          ...record,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token ?? record.refreshToken,
          idToken: tokens.id_token ?? record.idToken,
          expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
          scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : record.scopes,
          savedAt: Date.now(),
        };
        save(next);
        return next;
      } catch (err) {
        if (err instanceof OAuthError && err.code && TERMINAL_REFRESH_ERRORS.has(err.code)) {
          save(signedOut(record));
          throw new OAuthError('Your ChatGPT sign-in has expired. Sign in again.', 'signed_out');
        }
        throw err;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /** Revokes the refresh token. Returns false when revocation could not be confirmed. */
  async revoke(record: OpenAIOAuthRecord): Promise<boolean> {
    if (!record.refreshToken) return true;
    try {
      const { revocation_endpoint } = await this.getDiscovery();
      if (!revocation_endpoint) return false;
      const res = await this.fetchFn(revocation_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: record.refreshToken, token_type_hint: 'refresh_token', client_id: record.clientId }).toString(),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

/** Keeps the registration (client ID, host ID, email) but drops every token. */
export function signedOut(record: OpenAIOAuthRecord): OpenAIOAuthRecord {
  return { clientId: record.clientId, hostId: record.hostId, email: record.email, subject: record.subject };
}
