import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserService } from '../browser/browser-service.js';
import type { VisionService } from '../vision/vision-service.js';
import type { ToolContext } from './types.js';
import {
  browserClickTool,
  browserSnapshotTool,
  viewImageTool,
} from './browser-tools.js';
import { createLogger } from '../util/logger.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nero-browser-tool-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function context(dir: string, overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    workspace: dir,
    mode: 'build',
    sessionId: 'session-1',
    source: { channel: 'cli' },
    signal: new AbortController().signal,
    approve: async () => ({ approved: true, scope: 'once' }),
    memory: {},
    userModel: {},
    skills: {},
    schedules: {},
    screenshotDir: dir,
    logger: createLogger({ level: 'error', stderr: false }),
    ...overrides,
  } as unknown as ToolContext;
}

function fakeBrowser(overrides: Record<string, unknown> = {}): BrowserService {
  return {
    navigate: vi.fn(async () => ({ url: 'https://example.com/', title: 'Example' })),
    snapshot: vi.fn(async () => ({
      url: 'https://example.com/',
      title: 'Example',
      elements: [
        {
          ref: 'e1',
          tag: 'a',
          text: 'Docs',
          href: '/docs',
          disabled: false,
        },
        {
          ref: 'e2',
          tag: 'input',
          text: 'Search',
          placeholder: 'Search',
          value: '',
          disabled: false,
        },
      ],
      text: 'Welcome to Example',
      textTruncated: false,
    })),
    click: vi.fn(async () => ({ url: 'https://example.com/docs', title: 'Docs' })),
    closeSession: vi.fn(async () => true),
    ...overrides,
  } as unknown as BrowserService;
}

describe('browser tools', () => {
  it('formats snapshots with refs and page text', async () => {
    const dir = tempDir();
    const output = await browserSnapshotTool.execute({}, context(dir, { browser: fakeBrowser() }));
    expect(output).toContain('URL: https://example.com/');
    expect(output).toContain('Title: Example');
    expect(output).toContain('e1 <a> "Docs" href="/docs"');
    expect(output).toContain('e2 <input> "Search" placeholder="Search"');
    expect(output).toContain('Welcome to Example');
  });

  it('asks for approval in Plan mode and runs clicks freely in Build mode', async () => {
    const dir = tempDir();
    const browser = fakeBrowser();
    const deny = vi.fn(async () => ({ approved: false }));
    await expect(
      browserClickTool.execute({ target: 'e1' }, context(dir, { browser, mode: 'plan', approve: deny })),
    ).rejects.toThrow(/denied/i);
    expect(deny).toHaveBeenCalledOnce();
    expect(browser.click).not.toHaveBeenCalled();

    const buildApprove = vi.fn(async () => ({ approved: false }));
    const output = await browserClickTool.execute({ target: 'e1' }, context(dir, { browser, approve: buildApprove }));
    expect(buildApprove).not.toHaveBeenCalled();
    expect(browser.click).toHaveBeenCalledWith('session-1', 'e1');
    expect(output).toContain('https://example.com/docs');
  });
});

describe('vision tools', () => {
  it('reads images inside the workspace or screenshot directory', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'shot.png'), Buffer.from('fake-png'));
    const vision = {
      isEnabled: () => true,
      describe: vi.fn(async () => 'A table with three columns.'),
    } as unknown as VisionService;
    const output = await viewImageTool.execute(
      { path: 'shot.png', question: 'What is on the page?' },
      context(dir, { vision }),
    );
    expect(output).toContain('A table with three columns.');
    expect(vision.describe).toHaveBeenCalledWith(
      expect.objectContaining({
        mimeType: 'image/png',
        data: Buffer.from('fake-png').toString('base64'),
        prompt: 'What is on the page?',
      }),
    );
  });

  it('rejects images outside the workspace and screenshot directory', async () => {
    const dir = tempDir();
    const outside = tempDir();
    writeFileSync(path.join(outside, 'secret.png'), Buffer.from('nope'));
    const vision = { isEnabled: () => true, describe: vi.fn() } as unknown as VisionService;
    await expect(
      viewImageTool.execute({ path: path.join(outside, 'secret.png') }, context(dir, { vision })),
    ).rejects.toThrow(/outside/);
    expect(vision.describe).not.toHaveBeenCalled();
  });
});
