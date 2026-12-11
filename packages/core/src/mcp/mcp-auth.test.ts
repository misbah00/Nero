import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { McpAuthStore, McpOAuthLogin } from './mcp-auth.js';

const tempDirs: string[] = [];

function authFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nero-mcp-auth-'));
  tempDirs.push(dir);
  return path.join(dir, 'mcp-auth.json');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('McpAuthStore', () => {
  it('persists client registration, tokens and verifiers with owner-only permissions', async () => {
    const file = authFile();
    const store = new McpAuthStore(file);
    const provider = store.provider('remote');

    await provider.saveClientInformation?.({
      client_id: 'client-1',
      token_endpoint_auth_method: 'none',
    });
    await provider.saveCodeVerifier?.('verifier-1');
    expect(provider.codeVerifier?.()).toBe('verifier-1');
    await provider.saveTokens?.({ access_token: 'token-1', token_type: 'Bearer' });

    expect(store.hasTokens('remote')).toBe(true);
    expect(store.hasCredentials('remote')).toBe(true);
    expect(store.list()).toEqual(['remote']);
    expect(provider.tokens?.()).toMatchObject({ access_token: 'token-1' });
    expect(provider.clientInformation?.()).toMatchObject({ client_id: 'client-1' });
    // Exchanging the code clears the single-use verifier.
    expect(() => provider.codeVerifier?.()).toThrow(/No OAuth code verifier/);

    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      version: number;
      servers: Record<string, { tokens?: { access_token?: string }; updatedAt?: string }>;
    };
    expect(saved.version).toBe(1);
    expect(saved.servers.remote?.tokens?.access_token).toBe('token-1');
    expect(saved.servers.remote?.updatedAt).toBeTruthy();
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('creates a unique state value for interactive logins only', async () => {
    const store = new McpAuthStore(authFile());
    const passive = store.provider('remote');
    const interactive = store.provider('remote', { interactive: true });

    expect(passive.state).toBeUndefined();
    const first = interactive.state?.();
    const second = interactive.state?.();
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
    expect(store.stateFor('remote')).toBe(second);
  });

  it('invalidates credentials by scope and clears whole servers', async () => {
    const store = new McpAuthStore(authFile());
    const provider = store.provider('remote');
    await provider.saveClientInformation?.({
      client_id: 'client-1',
      token_endpoint_auth_method: 'none',
    });
    await provider.saveTokens?.({ access_token: 'token-1', token_type: 'Bearer' });
    await provider.saveDiscoveryState?.({
      authorizationServerUrl: 'https://auth.example.com',
      resourceMetadataUrl: 'https://mcp.example.com/.well-known/oauth-protected-resource',
    });

    await provider.invalidateCredentials?.('tokens');
    expect(store.hasTokens('remote')).toBe(false);
    expect(store.hasCredentials('remote')).toBe(true);

    await provider.invalidateCredentials?.('all');
    expect(store.hasCredentials('remote')).toBe(false);

    await provider.saveTokens?.({ access_token: 'token-2', token_type: 'Bearer' });
    expect(store.clear('remote')).toBe(true);
    expect(store.clear('remote')).toBe(false);
    expect(store.list()).toEqual([]);
    expect(store.record('remote')).toBeUndefined();
  });

  it('completes discovery, registration, PKCE exchange and refresh against an OAuth server', async () => {
    let base = '';
    let tokenCalls = 0;
    const registrations: Array<Record<string, unknown>> = [];
    const requests: string[] = [];

    async function body(request: IncomingMessage): Promise<string> {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString('utf8');
    }

    function json(response: ServerResponse, value: unknown): void {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    }

    const server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? '/', base);
        requests.push(`${request.method} ${url.pathname}`);
        if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
          json(response, {
            resource: `${base}/mcp`,
            authorization_servers: [base],
            scopes_supported: ['mcp.read'],
          });
          return;
        }
        if (url.pathname === '/.well-known/oauth-authorization-server') {
          json(response, {
            issuer: base,
            authorization_endpoint: `${base}/authorize`,
            token_endpoint: `${base}/token`,
            registration_endpoint: `${base}/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_methods_supported: ['none'],
            code_challenge_methods_supported: ['S256'],
          });
          return;
        }
        if (url.pathname === '/register' && request.method === 'POST') {
          const payload = JSON.parse(await body(request)) as Record<string, unknown>;
          registrations.push(payload);
          json(response, {
            client_id: 'client-1',
            redirect_uris: payload.redirect_uris,
            token_endpoint_auth_method: 'none',
          });
          return;
        }
        if (url.pathname === '/token' && request.method === 'POST') {
          tokenCalls += 1;
          const payload = new URLSearchParams(await body(request));
          if (payload.get('grant_type') === 'refresh_token') {
            expect(payload.get('refresh_token')).toBe('refresh-1');
            json(response, {
              access_token: 'access-2',
              token_type: 'Bearer',
              refresh_token: 'refresh-1',
              expires_in: 3_600,
            });
            return;
          }
          expect(payload.get('grant_type')).toBe('authorization_code');
          expect(payload.get('code')).toBe('test-code');
          expect(payload.get('client_id')).toBe('client-1');
          expect(payload.get('code_verifier')).toBeTruthy();
          json(response, {
            access_token: 'access-1',
            token_type: 'Bearer',
            refresh_token: 'refresh-1',
            expires_in: 3_600,
          });
          return;
        }
        response.writeHead(404).end();
      })();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    const store = new McpAuthStore(authFile());

    try {
      const login = new McpOAuthLogin({
        serverName: 'remote',
        serverUrl: `${base}/mcp`,
        store,
        interactive: false,
      });
      const begun = await login.begin();
      expect(begun.status).toBe('REDIRECT');
      const authorization = new URL(begun.authorizationUrl!);
      expect(authorization.origin).toBe(base);
      expect(authorization.searchParams.get('response_type')).toBe('code');
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorization.searchParams.get('client_id')).toBe('client-1');
      expect(authorization.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:38471/callback');
      expect(registrations[0]?.redirect_uris).toEqual(['http://127.0.0.1:38471/callback']);

      await login.complete('test-code');
      expect(tokenCalls).toBe(1);
      expect(store.hasTokens('remote')).toBe(true);
      expect(store.record('remote')?.tokens).toMatchObject({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
      });
      expect(store.record('remote')?.clientInformation).toMatchObject({ client_id: 'client-1' });

      const refresh = new McpOAuthLogin({
        serverName: 'remote',
        serverUrl: `${base}/mcp`,
        store,
        interactive: false,
      });
      await expect(refresh.begin()).resolves.toEqual({ status: 'AUTHORIZED' });
      expect(tokenCalls).toBe(2);
      expect(store.record('remote')?.tokens).toMatchObject({ access_token: 'access-2' });
      expect(requests).toContain('POST /register');
      expect(requests).toContain('POST /token');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('recovers from a corrupt auth file instead of crashing startup', () => {
    const file = authFile();
    writeFileSync(file, '{ not json');
    const store = new McpAuthStore(file);
    expect(store.list()).toEqual([]);
    expect(store.hasTokens('remote')).toBe(false);
  });
});
