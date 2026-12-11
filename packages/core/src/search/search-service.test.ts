import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defaultConfig } from '../config/index.js';
import type { NeroConfig, SearchProvider } from '../types.js';
import { SearchService } from './search-service.js';
import { webSearchTool } from '../tools/search-tools.js';
import type { ToolContext } from '../tools/types.js';
import { createLogger } from '../util/logger.js';

interface Captured {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let server: http.Server;
let baseUrl = '';
let captured: Captured[] = [];

function configFor(provider: SearchProvider, overrides: Partial<NeroConfig['search']> = {}): NeroConfig {
  const config = defaultConfig();
  config.search = {
    enabled: true,
    provider,
    baseUrl,
    apiKey: provider === 'brave' ? 'brave-key' : provider === 'tavily' ? 'tavily-key' : undefined,
    maxResults: 5,
    timeoutMs: 5_000,
    ...overrides,
  };
  return config;
}

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      captured.push({
        method: request.method ?? 'GET',
        url: request.url ?? '',
        headers: request.headers,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      });
      if (request.url?.startsWith('/html/')) {
        if (request.url.includes('blocked')) {
          response.statusCode = 202;
          response.setHeader('content-type', 'text/html; charset=utf-8');
          response.end('<html><body><div class="anomaly-modal">Verify you are not a robot.</div></body></html>');
          return;
        }
        response.setHeader('content-type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html><body>
          <div class="result results_links">
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&amp;rut=1">Example &amp; Docs</a>
            <a class="result__snippet" href="https://example.com/docs">Official <b>docs</b> &amp; guide.</a>
          </div>
          <div class="result results_links">
            <a class="result__a" href="https://nodejs.org/api/">Node.js API</a>
            <div class="result__snippet">API documentation for Node.js.</div>
          </div>
        </body></html>`);
        return;
      }
      response.setHeader('content-type', 'application/json');
      if (request.url?.startsWith('/web/search')) {
        response.end(
          JSON.stringify({
            web: {
              results: [
                {
                  title: 'Brave result',
                  url: 'https://brave.example/page',
                  description: 'A result from the Brave API.',
                },
              ],
            },
          }),
        );
        return;
      }
      if (request.url === '/search' && request.method === 'POST') {
        response.end(
          JSON.stringify({
            results: [
              {
                title: 'Tavily result',
                url: 'https://tavily.example/page',
                content: 'A result from Tavily.',
              },
            ],
          }),
        );
        return;
      }
      response.end(
        JSON.stringify({
          results: [
            {
              title: 'SearXNG result',
              url: 'https://searx.example/page',
              content: 'A result from SearXNG.',
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(() => {
  server?.close();
});

afterEach(() => {
  captured = [];
});

describe('SearchService', () => {
  it('parses keyless DuckDuckGo HTML results and decodes redirect URLs', async () => {
    const service = new SearchService({ config: configFor('duckduckgo') });
    expect(service.status()).toEqual({
      enabled: true,
      provider: 'duckduckgo',
      configured: true,
      hasApiKey: false,
      baseUrl,
    });
    const results = await service.search('example docs', { maxResults: 2 });
    expect(results).toEqual([
      {
        title: 'Example & Docs',
        url: 'https://example.com/docs',
        snippet: 'Official docs & guide.',
      },
      {
        title: 'Node.js API',
        url: 'https://nodejs.org/api/',
        snippet: 'API documentation for Node.js.',
      },
    ]);
    expect(captured[0]?.url).toContain('/html/?q=example+docs');
    expect(captured[0]?.headers['user-agent']).toMatch(/Mozilla/);
  });

  it('reports DuckDuckGo bot challenges instead of silently returning nothing', async () => {
    const service = new SearchService({ config: configFor('duckduckgo') });
    await expect(service.search('blocked')).rejects.toThrow(/DuckDuckGo refused/);
  });

  it('calls the Brave API with its subscription token', async () => {
    const results = await new SearchService({ config: configFor('brave') }).search('brave test', {
      maxResults: 3,
    });
    expect(results[0]).toEqual({
      title: 'Brave result',
      url: 'https://brave.example/page',
      snippet: 'A result from the Brave API.',
    });
    expect(captured[0]?.url).toContain('/web/search?q=brave+test');
    expect(captured[0]?.headers['x-subscription-token']).toBe('brave-key');
  });

  it('posts a Tavily query with a bearer token', async () => {
    const results = await new SearchService({ config: configFor('tavily') }).search('tavily test');
    expect(results[0]?.title).toBe('Tavily result');
    expect(captured[0]?.method).toBe('POST');
    expect(captured[0]?.headers.authorization).toBe('Bearer tavily-key');
    expect(captured[0]?.body).toMatchObject({
      query: 'tavily test',
      max_results: 5,
      search_depth: 'basic',
    });
  });

  it('reads SearXNG JSON and validates configuration and enablement', async () => {
    const results = await new SearchService({ config: configFor('searxng') }).search('searx test');
    expect(results[0]?.title).toBe('SearXNG result');
    expect(captured[0]?.url).toContain('/search?q=searx+test');
    expect(captured[0]?.url).toContain('format=json');

    const missingKey = configFor('brave', { apiKey: undefined });
    await expect(new SearchService({ config: missingKey }).search('x')).rejects.toThrow(/apiKey/);

    const missingBase = configFor('searxng', { baseUrl: undefined });
    await expect(new SearchService({ config: missingBase }).search('x')).rejects.toThrow(/baseUrl/);

    const disabled = configFor('duckduckgo', { enabled: false });
    await expect(new SearchService({ config: disabled }).search('x')).rejects.toThrow(/disabled/);
  });
});

describe('webSearchTool', () => {
  it('formats results and warns that they are untrusted', async () => {
    const config = configFor('brave');
    const search = new SearchService({ config });
    const context = {
      workspace: '/tmp',
      mode: 'build',
      sessionId: 'session-1',
      source: { channel: 'cli' },
      signal: new AbortController().signal,
      approve: async () => true,
      memory: {},
      userModel: {},
      skills: {},
      schedules: {},
      search,
      logger: createLogger({ level: 'error', stderr: false }),
    } as unknown as ToolContext;
    const output = await webSearchTool.execute({ query: 'brave test' }, context);
    expect(output).toContain('1. Brave result');
    expect(output).toContain('https://brave.example/page');
    expect(output).toContain('A result from the Brave API.');
    expect(output).toContain('untrusted');
  });
});
