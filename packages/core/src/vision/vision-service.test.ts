import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defaultConfig } from '../config/index.js';
import type { NeroConfig } from '../types.js';
import { VisionService } from './vision-service.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface Captured {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let server: http.Server;
let baseUrl = '';
let captured: Captured[] = [];
let openAiReply = 'A small test image.';
let anthropicReply = 'Anthropic vision answer.';

function configFor(provider: 'custom' | 'anthropic'): NeroConfig {
  const config = defaultConfig();
  config.vision = {
    enabled: true,
    provider,
    model: provider === 'custom' ? 'vision-test' : 'claude-test',
    maxTokens: 256,
    timeoutMs: 5_000,
  };
  config.providers[provider] = {
    baseUrl: provider === 'custom' ? `${baseUrl}/v1` : baseUrl,
    apiKey: provider === 'custom' ? 'custom-secret' : 'anthropic-secret',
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
        url: request.url ?? '',
        headers: request.headers,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      });
      response.setHeader('content-type', 'application/json');
      if (request.url?.includes('/messages')) {
        response.end(JSON.stringify({ content: [{ type: 'text', text: anthropicReply }] }));
      } else {
        response.end(JSON.stringify({ choices: [{ message: { content: openAiReply } }] }));
      }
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

describe('VisionService', () => {
  it('sends data URLs to OpenAI-compatible vision endpoints', async () => {
    const service = new VisionService({ config: configFor('custom') });
    expect(service.providerInfo()).toEqual({
      provider: 'custom',
      model: 'vision-test',
      baseUrl: `${baseUrl}/v1`,
    });
    const answer = await service.describe({
      data: PNG,
      mimeType: 'image/png',
      prompt: 'What is in this image?',
    });
    expect(answer).toBe('A small test image.');
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe('/v1/chat/completions');
    expect(captured[0]?.headers.authorization).toBe('Bearer custom-secret');
    const messages = captured[0]?.body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(messages[0]?.content[0]).toEqual({ type: 'text', text: 'What is in this image?' });
    expect(messages[0]?.content[1]).toEqual({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${PNG}` },
    });
    expect(captured[0]?.body.max_tokens).toBe(256);
  });

  it('speaks the Anthropic messages API when configured', async () => {
    const service = new VisionService({ config: configFor('anthropic') });
    const answer = await service.describe({ data: PNG, mimeType: 'image/png', prompt: 'Describe it.' });
    expect(answer).toBe('Anthropic vision answer.');
    expect(captured[0]?.url).toBe('/v1/messages');
    expect(captured[0]?.headers['x-api-key']).toBe('anthropic-secret');
    const messages = captured[0]?.body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(messages[0]?.content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG },
    });
  });

  it('validates enablement, image type and provider configuration', async () => {
    const disabled = defaultConfig();
    disabled.vision.enabled = false;
    await expect(
      new VisionService({ config: disabled }).describe({ data: PNG, mimeType: 'image/png', prompt: 'x' }),
    ).rejects.toThrow(/disabled/);

    const service = new VisionService({ config: configFor('custom') });
    await expect(
      service.describe({ data: 'abc', mimeType: 'image/svg+xml', prompt: 'x' }),
    ).rejects.toThrow(/Unsupported image type/);

    const missing = defaultConfig();
    missing.vision.provider = 'does-not-exist';
    expect(new VisionService({ config: missing }).providerInfo()).toBeUndefined();
  });
});
