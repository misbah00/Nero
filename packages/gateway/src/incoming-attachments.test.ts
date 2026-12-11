import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  downloadAttachment,
  sanitizeAttachmentName,
  saveAttachmentBuffer,
} from './incoming-attachments.js';

let server: http.Server;
let baseUrl = '';
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nero-gateway-attachments-'));
  tempDirs.push(dir);
  return dir;
}

beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/ok') {
      const body = 'downloaded attachment body';
      response.setHeader('content-type', 'text/plain');
      response.setHeader('content-length', String(Buffer.byteLength(body)));
      response.end(body);
      return;
    }
    if (request.url === '/big') {
      const body = 'x'.repeat(64);
      response.setHeader('content-length', String(body.length));
      response.end(body);
      return;
    }
    response.statusCode = 404;
    response.end('missing');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(() => {
  server?.close();
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('sanitizeAttachmentName', () => {
  it('strips directories and unsafe characters', () => {
    expect(sanitizeAttachmentName('../../etc/passwd', 'fallback')).toBe('passwd');
    expect(sanitizeAttachmentName('my report (final).pdf', 'fallback')).toBe('my_report_final_.pdf');
    expect(sanitizeAttachmentName('   ', 'fallback.txt')).toBe('fallback.txt');
    expect(sanitizeAttachmentName(undefined, 'photo.jpg')).toBe('photo.jpg');
  });
});

describe('saveAttachmentBuffer', () => {
  it('writes a private file and preserves the display name', () => {
    const dir = path.join(tempDir(), 'nested');
    const input = saveAttachmentBuffer(dir, 'notes.txt', Buffer.from('hello'));
    expect(input.name).toBe('notes.txt');
    expect(path.dirname(input.path)).toBe(dir);
    expect(path.basename(input.path)).toMatch(/-notes\.txt$/);
    expect(fs.readFileSync(input.path, 'utf8')).toBe('hello');
    expect(fs.statSync(input.path).mode & 0o777).toBe(0o600);
  });

  it('rejects empty and oversized payloads', () => {
    const dir = tempDir();
    expect(() => saveAttachmentBuffer(dir, 'empty.txt', Buffer.alloc(0))).toThrow(/empty/);
    expect(() =>
      saveAttachmentBuffer(dir, 'big.txt', Buffer.alloc(30), { maxBytes: 10 }),
    ).toThrow(/limit/);
  });
});

describe('downloadAttachment', () => {
  it('downloads a file into the attachments directory', async () => {
    const dir = tempDir();
    const input = await downloadAttachment({
      dir,
      url: `${baseUrl}/ok`,
      name: 'report.txt',
    });
    expect(input.name).toBe('report.txt');
    expect(fs.readFileSync(input.path, 'utf8')).toBe('downloaded attachment body');
  });

  it('falls back to the URL basename and blocks large downloads', async () => {
    const dir = tempDir();
    const input = await downloadAttachment({ dir, url: `${baseUrl}/ok` });
    expect(input.name).toBe('ok');

    await expect(
      downloadAttachment({ dir, url: `${baseUrl}/big`, name: 'big.txt', maxBytes: 10 }),
    ).rejects.toThrow(/limit/);
    await expect(
      downloadAttachment({ dir, url: `${baseUrl}/missing`, name: 'missing.txt' }),
    ).rejects.toThrow(/HTTP 404/);
  });
});
