import fs from 'node:fs';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Logger } from '../util/logger.js';

/**
 * Default loopback callback used by the OAuth authorization-code flow. Remote
 * servers require a stable redirect URI, so the port is fixed. On a headless
 * machine use `nero mcp login --manual` and forward this port over SSH, or pass
 * the code back with `--code`.
 */
export const MCP_OAUTH_REDIRECT_PORT = 38_471;
export const DEFAULT_MCP_OAUTH_REDIRECT_URL = `http://127.0.0.1:${MCP_OAUTH_REDIRECT_PORT}/callback`;

interface McpAuthRecord {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  state?: string;
  discoveryState?: OAuthDiscoveryState;
  updatedAt?: string;
}

interface McpAuthFile {
  version: 1;
  servers: Record<string, McpAuthRecord>;
}

export interface McpAuthProviderOptions {
  redirectUrl?: string;
  /** Generate and persist a CSRF state value (interactive login only). */
  interactive?: boolean;
  scope?: string;
  onAuthorizationUrl?: (url: URL) => void;
}

function emptyFile(): McpAuthFile {
  return { version: 1, servers: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * File-backed credential store for remote MCP OAuth servers. Tokens are kept
 * outside the SQLite database so they can be inspected, backed up or deleted
 * without touching conversation history. The file is created with mode 0600.
 */
export class McpAuthStore {
  constructor(
    private readonly file: string,
    private readonly logger?: Logger,
  ) {}

  record(server: string): McpAuthRecord | undefined {
    const record = this.load().servers[server];
    return record ? (JSON.parse(JSON.stringify(record)) as McpAuthRecord) : undefined;
  }

  hasTokens(server: string): boolean {
    return Boolean(this.record(server)?.tokens?.access_token);
  }

  /** True when a request should be made with the OAuth provider attached. */
  hasCredentials(server: string): boolean {
    const record = this.record(server);
    return Boolean(record?.tokens?.access_token || record?.clientInformation);
  }

  stateFor(server: string): string | undefined {
    return this.record(server)?.state;
  }

  clear(server: string): boolean {
    const file = this.load();
    if (!file.servers[server]) return false;
    delete file.servers[server];
    this.save(file);
    return true;
  }

  list(): string[] {
    return Object.keys(this.load().servers).sort((a, b) => a.localeCompare(b));
  }

  provider(server: string, options: McpAuthProviderOptions = {}): OAuthClientProvider {
    const redirectUrl = options.redirectUrl ?? DEFAULT_MCP_OAUTH_REDIRECT_URL;
    const redirect = new URL(redirectUrl);
    const store = this;
    const provider: OAuthClientProvider = {
      get redirectUrl(): string {
        return redirect.toString();
      },
      get clientMetadata(): OAuthClientMetadata {
        const metadata: OAuthClientMetadata = {
          client_name: 'Nero',
          redirect_uris: [redirect.toString()],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        };
        if (options.scope) metadata.scope = options.scope;
        return metadata;
      },
      clientInformation: () => store.record(server)?.clientInformation,
      saveClientInformation: (information) => store.update(server, (record) => {
        record.clientInformation = information;
      }),
      tokens: () => store.record(server)?.tokens,
      saveTokens: (tokens) => store.update(server, (record) => {
        record.tokens = tokens;
        delete record.codeVerifier;
        delete record.state;
      }),
      redirectToAuthorization: (url) => {
        options.onAuthorizationUrl?.(url);
      },
      saveCodeVerifier: (verifier) => store.update(server, (record) => {
        record.codeVerifier = verifier;
      }),
      codeVerifier: () => {
        const verifier = store.record(server)?.codeVerifier;
        if (!verifier) {
          throw new Error(`No OAuth code verifier saved for MCP server "${server}". Start the login flow again.`);
        }
        return verifier;
      },
      saveDiscoveryState: (state) => store.update(server, (record) => {
        record.discoveryState = state;
      }),
      discoveryState: () => store.record(server)?.discoveryState,
      invalidateCredentials: (scope) => store.update(server, (record) => {
        if (scope === 'all') {
          delete record.clientInformation;
          delete record.tokens;
          delete record.codeVerifier;
          delete record.discoveryState;
          delete record.state;
          return;
        }
        if (scope === 'client') delete record.clientInformation;
        if (scope === 'tokens') delete record.tokens;
        if (scope === 'verifier') delete record.codeVerifier;
        if (scope === 'discovery') delete record.discoveryState;
      }),
    };
    if (options.interactive) {
      provider.state = () => {
        const value = randomUUID();
        store.update(server, (record) => {
          record.state = value;
        });
        return value;
      };
    }
    return provider;
  }

  private update(server: string, mutate: (record: McpAuthRecord) => void): void {
    const file = this.load();
    const record = file.servers[server] ?? {};
    mutate(record);
    record.updatedAt = new Date().toISOString();
    file.servers[server] = record;
    this.save(file);
  }

  private load(): McpAuthFile {
    if (!fs.existsSync(this.file)) return emptyFile();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown;
      if (!isRecord(parsed) || !isRecord(parsed.servers)) throw new Error('unexpected structure');
      return {
        version: 1,
        servers: parsed.servers as Record<string, McpAuthRecord>,
      };
    } catch (error) {
      this.logger?.warn('Could not read MCP auth store', {
        file: this.file,
        error: error instanceof Error ? error.message : String(error),
      });
      return emptyFile();
    }
  }

  private save(file: McpAuthFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {
      // Best effort on filesystems without POSIX modes.
    }
  }
}

export interface McpOAuthLoginOptions {
  serverName: string;
  serverUrl: string | URL;
  store: McpAuthStore;
  redirectUrl?: string;
  scope?: string;
  /** Start the loopback callback server. Disable for `--manual` or `--code`. */
  interactive?: boolean;
  logger?: Logger;
}

export interface McpOAuthBeginResult {
  status: 'AUTHORIZED' | 'REDIRECT';
  authorizationUrl?: string;
}

/**
 * Drives the OAuth authorization-code flow for one MCP server. The class is
 * transport-agnostic: it talks to the authorization server directly, stores the
 * resulting credentials, and lets the manager attach them to HTTP/SSE transports.
 */
export class McpOAuthLogin {
  private readonly provider: OAuthClientProvider;
  private readonly redirectUrl: URL;
  private readonly interactive: boolean;
  private authorizationUrl?: URL;
  private server?: Server;
  private callback?: Promise<void>;
  private resolveCallback?: () => void;
  private rejectCallback?: (error: Error) => void;
  private settled = false;

  constructor(private readonly options: McpOAuthLoginOptions) {
    this.redirectUrl = new URL(options.redirectUrl ?? DEFAULT_MCP_OAUTH_REDIRECT_URL);
    this.interactive = options.interactive ?? true;
    this.provider = options.store.provider(options.serverName, {
      redirectUrl: this.redirectUrl.toString(),
      interactive: this.interactive,
      scope: options.scope,
      onAuthorizationUrl: (url) => {
        this.authorizationUrl = url;
      },
    });
  }

  /**
   * Runs discovery and either refreshes existing tokens (AUTHORIZED) or returns
   * the URL the user must visit. When interactive, the callback server is
   * already listening by the time this resolves.
   */
  async begin(): Promise<McpOAuthBeginResult> {
    if (this.interactive) await this.listen();
    try {
      const result = await auth(this.provider, {
        serverUrl: this.options.serverUrl,
        scope: this.options.scope,
      });
      if (result === 'AUTHORIZED') return { status: 'AUTHORIZED' };
      if (!this.authorizationUrl) throw new Error('The authorization server did not return an authorization URL.');
      return { status: 'REDIRECT', authorizationUrl: this.authorizationUrl.toString() };
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /** Exchange an authorization code for tokens. Safe to use in a new process. */
  async complete(code: string): Promise<void> {
    const result = await auth(this.provider, {
      serverUrl: this.options.serverUrl,
      authorizationCode: code,
      scope: this.options.scope,
    });
    if (result !== 'AUTHORIZED') {
      throw new Error('The authorization server did not return an access token.');
    }
  }

  /**
   * Waits for the browser callback, validates OAuth state, exchanges the code
   * and resolves only after the tokens have been persisted.
   */
  async waitForCallback(timeoutMs = 300_000): Promise<void> {
    if (!this.callback) throw new Error('The OAuth callback server is not running. Re-run with --manual and --code.');
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Timed out after ${Math.round(timeoutMs / 1_000)}s waiting for the OAuth callback.`));
      }, timeoutMs);
      timer.unref?.();
    });
    try {
      await Promise.race([this.callback, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      await this.close();
    }
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async listen(): Promise<void> {
    const port = Number(this.redirectUrl.port || (this.redirectUrl.protocol === 'https:' ? 443 : 80));
    const host = this.redirectUrl.hostname;
    const callbackPath = this.redirectUrl.pathname || '/callback';
    const server = createServer((request, response) => {
      void this.handleRequest(request.url ?? '/', request.method ?? 'GET', response, callbackPath);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EADDRINUSE') {
          reject(
            new Error(
              `OAuth callback port ${port} is already in use. Stop the other process or use \`nero mcp login ${this.options.serverName} --manual\`.`,
            ),
          );
        } else {
          reject(error);
        }
      });
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    this.callback = new Promise<void>((resolve, reject) => {
      this.resolveCallback = resolve;
      this.rejectCallback = reject;
    });
    this.options.logger?.debug('MCP OAuth callback listening', { server: this.options.serverName, port, host });
  }

  private async handleRequest(
    rawUrl: string,
    method: string,
    response: import('node:http').ServerResponse,
    callbackPath: string,
  ): Promise<void> {
    const url = new URL(rawUrl, this.redirectUrl);
    if (method !== 'GET' || url.pathname !== callbackPath) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }
    if (this.settled) {
      response.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('This authorization request has already been completed.');
      return;
    }

    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const expected = this.options.store.stateFor(this.options.serverName);
    if (error) {
      await this.fail(response, `Authorization failed: ${error}${url.searchParams.get('error_description') ? ` — ${url.searchParams.get('error_description')}` : ''}`);
      return;
    }
    if (!code) {
      await this.fail(response, 'The authorization server did not return a code.');
      return;
    }
    if (expected && state !== expected) {
      await this.fail(response, 'OAuth state mismatch. The callback was not initiated by this Nero login.');
      return;
    }

    this.settled = true;
    try {
      await this.complete(code);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html><body style="font-family:system-ui;padding:2rem"><h1>Nero is authorized</h1><p>You can close this tab and return to the terminal or desktop app.</p></body></html>',
      );
      this.resolveCallback?.();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(`Could not complete authorization: ${message}`);
      this.rejectCallback?.(caught instanceof Error ? caught : new Error(message));
    }
  }

  private async fail(response: import('node:http').ServerResponse, message: string): Promise<void> {
    this.settled = true;
    response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(message);
    this.rejectCallback?.(new Error(message));
  }
}
