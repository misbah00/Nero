import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NeroEngine, createLogger } from '@nero/core';
import { ApiServer } from './server.js';

const tempDirs: string[] = [];

function tempDir(prefix = 'nero-api-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sse(chunks: unknown[]): Response {
  const body = [
    ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
    'data: [DONE]\n\n',
  ].join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function postJson(port: number, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/chat',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          try {
            resolve({
              status: response.statusCode ?? 0,
              json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

describe('HTTP API chat attachments', () => {
  it('accepts path attachments with an empty message and rejects empty turns', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-api-ws-');
    const attachment = path.join(workspace, 'notes.txt');
    fs.writeFileSync(attachment, 'the magic word is BLUEBERRY');
    const bodies: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input.includes('/embeddings')) {
          return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1] }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return sse([
          { choices: [{ index: 0, delta: { content: 'Attachment received.' } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        ]);
      }),
    );

    const engine = await NeroEngine.create({
      home,
      workspace,
      env: {
        OPENAI_API_KEY: 'test-key',
        OPENAI_BASE_URL: 'http://mock.local/v1',
        NERO_AUTO_MEMORY: 'false',
        NERO_AUTO_SKILLS: 'false',
      },
      loadEnvFiles: false,
      loggerStderr: false,
    });
    const port = await freePort();
    engine.config.gateway.api.host = '127.0.0.1';
    engine.config.gateway.api.port = port;
    engine.config.gateway.api.token = undefined;
    const api = new ApiServer({ engine, logger: createLogger({ level: 'error', stderr: false }) });

    try {
      await api.start();
      const ok = await postJson(port, { attachments: [{ path: attachment }] });
      expect(ok.status).toBe(200);
      expect(ok.json.text).toBe('Attachment received.');

      const messages = (bodies.at(-1)?.messages ?? []) as Array<{ role: string; content: string }>;
      const userTurn = messages.filter((message) => message.role === 'user').at(-1);
      expect(userTurn?.content).toContain('Please analyze the attached file(s).');
      expect(userTurn?.content).toContain('BLUEBERRY');

      const bad = await postJson(port, {});
      expect(bad.status).toBe(400);
    } finally {
      await api.stop();
      await engine.flush().catch(() => undefined);
      await engine.dispose();
    }
  });
});
