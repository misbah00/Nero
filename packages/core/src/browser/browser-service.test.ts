import { mkdtempSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  BrowserService,
  findBrowserExecutable,
  normalizeBrowserUrl,
} from './browser-service.js';
import { createLogger } from '../util/logger.js';

const executable = findBrowserExecutable();
const describeBrowser = describe.skipIf(!executable);

let server: http.Server;
let baseUrl = '';
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nero-browser-'));
  tempDirs.push(dir);
  return dir;
}

function service(screenshotDir: string, workspace: string): BrowserService {
  return new BrowserService({
    config: {
      enabled: true,
      headless: true,
      viewportWidth: 900,
      viewportHeight: 600,
      timeoutMs: 15_000,
      maxTextChars: 5_000,
      maxSessions: 4,
    },
    workspace,
    screenshotDir,
    logger: createLogger({ level: 'error', stderr: false }),
  });
}

beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/next') {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><title>Second page</title><h1>Arrived</h1>');
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html>
      <title>Nero test page</title>
      <h1>Hello browser</h1>
      <label for="name">Name</label>
      <input id="name" name="name" placeholder="Your name">
      <a href="/next">Go next</a>
      <button type="button" disabled>Disabled action</button>
      <div style="height:2000px">Tall content</div>
      <p id="bottom">Bottom marker</p>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(() => {
  server?.close();
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('browser helpers', () => {
  it('normalizes URLs and rejects non-http schemes', () => {
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com/');
    expect(normalizeBrowserUrl('http://localhost:3000/a')).toBe('http://localhost:3000/a');
    expect(() => normalizeBrowserUrl('file:///etc/passwd')).toThrow(/http/);
    expect(() => normalizeBrowserUrl('javascript:alert(1)')).toThrow(/Invalid URL|http/);
  });

  it('reports a useful error for a missing explicit executable', () => {
    expect(() => findBrowserExecutable('/definitely/missing/chromium')).toThrow(/executablePath/);
  });
});

describeBrowser('BrowserService', () => {
  it('navigates, snapshots interactive elements, types, clicks and screenshots', async () => {
    const dir = tempDir();
    const browser = service(dir, dir);
    try {
      const page = await browser.navigate('session-1', baseUrl);
      expect(page.title).toBe('Nero test page');
      expect(page.status).toBe(200);

      const snapshot = await browser.snapshot('session-1');
      expect(snapshot.text).toContain('Hello browser');
      expect(snapshot.elements.map((element) => element.ref)).toContain('e1');
      const input = snapshot.elements.find((element) => element.tag === 'input');
      expect(input?.placeholder).toBe('Your name');
      const disabled = snapshot.elements.find((element) => element.text === 'Disabled action');
      expect(disabled?.disabled).toBe(true);

      await browser.type('session-1', input!.ref, 'Nero');
      const typed = await browser.snapshot('session-1');
      expect(typed.elements.find((element) => element.tag === 'input')?.value).toBe('Nero');

      const link = typed.elements.find((element) => element.tag === 'a');
      await browser.click('session-1', link!.ref);
      const afterClick = await browser.snapshot('session-1');
      expect(afterClick.title).toBe('Second page');
      expect(afterClick.url).toMatch(/\/next$/);

      await browser.history('session-1', 'back');
      await browser.navigate('session-1', baseUrl);
      await browser.snapshot('session-1');
      const shot = await browser.screenshot('session-1', { fullPage: true });
      expect(statSync(shot.path).size).toBeGreaterThan(100);
      expect(shot.width).toBe(900);
      expect(shot.height).toBeGreaterThan(600);
      expect(statSync(shot.path).isFile()).toBe(true);

      expect(await browser.closeSession('session-1')).toBe(true);
      expect(browser.status().sessions).toBe(0);
    } finally {
      await browser.close();
    }
  });

  it('keeps browser sessions isolated', async () => {
    const dir = tempDir();
    const browser = service(dir, dir);
    try {
      await browser.navigate('a', baseUrl);
      await browser.navigate('b', `${baseUrl}/next`);
      const a = await browser.snapshot('a');
      const b = await browser.snapshot('b');
      expect(a.title).toBe('Nero test page');
      expect(b.title).toBe('Second page');
      expect(browser.status().sessions).toBe(2);
    } finally {
      await browser.close();
    }
  });

  it('rejects screenshots outside the screenshot directory', async () => {
    const dir = tempDir();
    const browser = service(dir, dir);
    try {
      await browser.navigate('session-1', baseUrl);
      await expect(
        browser.screenshot('session-1', { path: path.join(dir, '..', 'escape.png') }),
      ).rejects.toThrow(/inside/);
    } finally {
      await browser.close();
    }
  });
});
