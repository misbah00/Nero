import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import type { BrowserSettings, BrowserStatus } from '../types.js';
import { ToolError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';

const MAX_ELEMENTS = 80;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const COMMON_EXECUTABLES = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

export interface BrowserServiceOptions {
  config: BrowserSettings;
  workspace: string;
  screenshotDir: string;
  logger: Logger;
}

export interface BrowserPageInfo {
  url: string;
  title: string;
  status?: number;
}

export interface BrowserElementInfo {
  ref: string;
  tag: string;
  role?: string;
  text: string;
  href?: string;
  type?: string;
  name?: string;
  placeholder?: string;
  value?: string;
  disabled?: boolean;
}

export interface BrowserSnapshot {
  url: string;
  title: string;
  elements: BrowserElementInfo[];
  text: string;
  textTruncated: boolean;
}

export interface BrowserScreenshot {
  path: string;
  bytes: number;
  width: number;
  height: number;
}

interface SessionState {
  context: BrowserContext;
  page: Page;
  lastUsed: number;
}

function exists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Resolve an explicit or auto-detected Chromium/Chrome executable. */
export function findBrowserExecutable(explicit?: string): string | undefined {
  const configured = explicit?.trim();
  if (configured) {
    const resolved = path.resolve(configured);
    if (!exists(resolved)) {
      throw new ToolError(
        `Browser executable not found at ${resolved}. Fix browser.executablePath in ~/.nero/config.json.`,
      );
    }
    return resolved;
  }
  for (const candidate of [
    process.env.NERO_BROWSER_EXECUTABLE,
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    ...COMMON_EXECUTABLES,
  ]) {
    if (candidate && exists(candidate)) return candidate;
  }
  return undefined;
}

export function normalizeBrowserUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new ToolError('A URL is required.');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ToolError(`Invalid URL: ${input}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolError(`Only http:// and https:// URLs are supported, got ${url.protocol}`);
  }
  return url.toString();
}

function pngDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (
    buffer.length < 24 ||
    buffer[0] !== 0x89 ||
    buffer.toString('ascii', 1, 4) !== 'PNG'
  ) {
    return undefined;
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'page';
}

/**
 * Lazily launches a headless Chromium and keeps one page per Nero session.
 * Sessions get their own browser context so cookies and storage stay isolated.
 */
export class BrowserService {
  private browser?: Browser;
  private executable?: string;
  private readonly sessions = new Map<string, SessionState>();
  private closing = false;

  constructor(private readonly options: BrowserServiceOptions) {}

  status(): BrowserStatus {
    return {
      enabled: this.options.config.enabled,
      running: Boolean(this.browser?.isConnected()),
      sessions: this.sessions.size,
      executable: this.executable,
    };
  }

  /** Launch (or reuse) Chromium to verify the configured executable works. */
  async probe(): Promise<BrowserStatus> {
    if (!this.options.config.enabled) {
      throw new ToolError('The browser is disabled. Set browser.enabled to true in ~/.nero/config.json.');
    }
    await this.ensureBrowser();
    return this.status();
  }

  async page(sessionId: string): Promise<Page> {
    if (!this.options.config.enabled) {
      throw new ToolError('The browser is disabled. Set browser.enabled to true in ~/.nero/config.json.');
    }
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing.page;
    }
    if (this.sessions.size >= this.options.config.maxSessions) {
      const oldest = [...this.sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (oldest) await this.closeSession(oldest[0]);
    }
    const browser = await this.ensureBrowser();
    const context = await browser.newContext({
      viewport: {
        width: this.options.config.viewportWidth,
        height: this.options.config.viewportHeight,
      },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(this.options.config.timeoutMs);
    page.setDefaultNavigationTimeout(this.options.config.timeoutMs);
    const state: SessionState = { context, page, lastUsed: Date.now() };
    this.sessions.set(sessionId, state);
    context.on('close', () => {
      if (this.sessions.get(sessionId) === state) this.sessions.delete(sessionId);
    });
    return page;
  }

  async navigate(
    sessionId: string,
    input: string,
    waitUntil: 'domcontentloaded' | 'load' | 'networkidle' = 'load',
  ): Promise<BrowserPageInfo> {
    const page = await this.page(sessionId);
    const url = normalizeBrowserUrl(input);
    let response;
    try {
      response = await page.goto(url, { waitUntil, timeout: this.options.config.timeoutMs });
    } catch (error) {
      throw new ToolError(
        `Could not open ${url}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await page.waitForTimeout(150);
    return {
      url: page.url(),
      title: await page.title(),
      status: response?.status(),
    };
  }

  async snapshot(sessionId: string): Promise<BrowserSnapshot> {
    const page = await this.page(sessionId);
    const maxTextChars = this.options.config.maxTextChars;
    return page.evaluate(
      ({ maxElements, maxTextChars }) => {
        document.querySelectorAll('[data-nero-ref]').forEach((element) => {
          element.removeAttribute('data-nero-ref');
        });
        const selector =
          'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="radio"],[contenteditable="true"]';
        const visible = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((element) => {
          const style = window.getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        const elements = visible.slice(0, maxElements).map((element, index) => {
          const ref = `e${index + 1}`;
          element.setAttribute('data-nero-ref', ref);
          const tag = element.tagName.toLowerCase();
          const label =
            element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
              ? element.value
              : '') ||
            element.getAttribute('placeholder') ||
            element.innerText ||
            '';
          const input = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
          return {
            ref,
            tag,
            role: element.getAttribute('role') ?? undefined,
            text: label.replace(/\s+/g, ' ').trim().slice(0, 160),
            href: element.getAttribute('href') ?? undefined,
            type: element.getAttribute('type') ?? undefined,
            name: element.getAttribute('name') ?? undefined,
            placeholder: element.getAttribute('placeholder') ?? undefined,
            value:
              element instanceof HTMLInputElement ||
              element instanceof HTMLTextAreaElement ||
              element instanceof HTMLSelectElement
                ? input.value.slice(0, 120)
                : undefined,
            disabled:
              element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true',
          };
        });
        const body = document.body?.innerText ?? '';
        const text = body.replace(/\n{3,}/g, '\n\n').trim();
        return {
          url: location.href,
          title: document.title,
          elements,
          text: text.slice(0, maxTextChars),
          textTruncated: text.length > maxTextChars,
        };
      },
      { maxElements: MAX_ELEMENTS, maxTextChars },
    );
  }

  async click(sessionId: string, target: string): Promise<BrowserPageInfo> {
    const page = await this.page(sessionId);
    const locator = this.locator(page, target);
    try {
      await locator.waitFor({ state: 'visible', timeout: this.options.config.timeoutMs });
      await locator.click({ timeout: this.options.config.timeoutMs });
      await this.settle(page);
    } catch (error) {
      throw new ToolError(
        `Could not click ${JSON.stringify(target)}: ${error instanceof Error ? error.message : String(error)}. Run browser_snapshot again to refresh refs.`,
      );
    }
    return { url: page.url(), title: await page.title() };
  }

  async type(sessionId: string, target: string, text: string, submit = false): Promise<BrowserPageInfo> {
    const page = await this.page(sessionId);
    const locator = this.locator(page, target);
    try {
      await locator.waitFor({ state: 'visible', timeout: this.options.config.timeoutMs });
      const tag = await locator.evaluate((element) => element.tagName.toLowerCase());
      if (tag === 'select') {
        await locator.selectOption(text);
      } else {
        await locator.fill(text);
      }
      if (submit) await locator.press('Enter');
      await this.settle(page);
    } catch (error) {
      throw new ToolError(
        `Could not type into ${JSON.stringify(target)}: ${error instanceof Error ? error.message : String(error)}. Run browser_snapshot again to refresh refs.`,
      );
    }
    return { url: page.url(), title: await page.title() };
  }

  async press(sessionId: string, key: string): Promise<BrowserPageInfo> {
    const page = await this.page(sessionId);
    await page.keyboard.press(key);
    await this.settle(page);
    return { url: page.url(), title: await page.title() };
  }

  async scroll(sessionId: string, direction: 'up' | 'down' | 'top' | 'bottom', amount = 600): Promise<string> {
    const page = await this.page(sessionId);
    if (direction === 'top' || direction === 'bottom') {
      await page.evaluate((toBottom) => window.scrollTo(0, toBottom ? document.body.scrollHeight : 0), direction === 'bottom');
    } else {
      await page.mouse.wheel(0, direction === 'down' ? amount : -amount);
    }
    await page.waitForTimeout(200);
    const position = await page.evaluate(() => ({
      y: window.scrollY,
      height: document.body.scrollHeight,
      viewport: window.innerHeight,
    }));
    return `Scroll position ${Math.round(position.y)} of ${Math.max(0, position.height - position.viewport)} px.`;
  }

  async wait(sessionId: string, options: { selector?: string; ms?: number }): Promise<string> {
    const page = await this.page(sessionId);
    if (options.selector) {
      try {
        await page.locator(options.selector).first().waitFor({
          state: 'visible',
          timeout: this.options.config.timeoutMs,
        });
        return `Element appeared: ${options.selector}`;
      } catch (error) {
        throw new ToolError(
          `Timed out waiting for ${options.selector}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const ms = Math.min(Math.max(options.ms ?? 1_000, 0), 30_000);
    await page.waitForTimeout(ms);
    return `Waited ${ms} ms.`;
  }

  async history(sessionId: string, direction: 'back' | 'forward' | 'reload'): Promise<BrowserPageInfo> {
    const page = await this.page(sessionId);
    if (direction === 'back') await page.goBack({ waitUntil: 'domcontentloaded' });
    else if (direction === 'forward') await page.goForward({ waitUntil: 'domcontentloaded' });
    else await page.reload({ waitUntil: 'domcontentloaded' });
    await this.settle(page);
    return { url: page.url(), title: await page.title() };
  }

  async screenshot(
    sessionId: string,
    options: { path?: string; fullPage?: boolean } = {},
  ): Promise<BrowserScreenshot> {
    const page = await this.page(sessionId);
    const directory = this.options.screenshotDir;
    let file: string;
    if (options.path?.trim()) {
      const requested = path.isAbsolute(options.path)
        ? path.resolve(options.path)
        : path.resolve(directory, options.path);
      if (!requested.startsWith(path.resolve(directory) + path.sep) && requested !== path.resolve(directory)) {
        throw new ToolError(`Screenshots must be saved inside ${directory}.`);
      }
      file = requested;
    } else {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      file = path.join(directory, `${stamp}-${slug(page.url())}.png`);
    }
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file, fullPage: options.fullPage ?? false });
    const buffer = await fs.promises.readFile(file);
    if (buffer.length > MAX_IMAGE_BYTES) {
      await fs.promises.rm(file, { force: true });
      throw new ToolError(`Screenshot is too large (${buffer.length} bytes); try a smaller viewport.`);
    }
    const size = pngDimensions(buffer);
    return {
      path: file,
      bytes: buffer.length,
      width: size?.width ?? this.options.config.viewportWidth,
      height: size?.height ?? this.options.config.viewportHeight,
    };
  }

  async closeSession(sessionId: string): Promise<boolean> {
    const state = this.sessions.get(sessionId);
    if (!state) return false;
    this.sessions.delete(sessionId);
    await state.context.close().catch(() => undefined);
    return true;
  }

  async close(): Promise<void> {
    this.closing = true;
    const states = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(states.map((state) => state.context.close().catch(() => undefined)));
    const browser = this.browser;
    this.browser = undefined;
    if (browser) await browser.close().catch(() => undefined);
    this.closing = false;
  }

  private locator(page: Page, target: string): Locator {
    const value = target.trim();
    if (!value) throw new ToolError('A ref (from browser_snapshot) or a Playwright selector is required.');
    if (/^e\d+$/.test(value)) {
      return page.locator(`[data-nero-ref="${value}"]`).first();
    }
    return page.locator(value).first();
  }

  private async settle(page: Page): Promise<void> {
    await page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(150);
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (this.closing) throw new ToolError('The browser is shutting down.');
    const configured = this.options.config.executablePath;
    const executable = findBrowserExecutable(configured);
    this.executable = executable;
    const args = ['--disable-dev-shm-usage'];
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      args.push('--no-sandbox');
    }
    try {
      this.browser = await chromium.launch({
        headless: this.options.config.headless,
        executablePath: executable,
        args,
      });
    } catch (error) {
      this.browser = undefined;
      throw new ToolError(
        `Could not launch Chromium: ${error instanceof Error ? error.message : String(error)}. ` +
          'Install a browser with `sudo apt install chromium` or `npx playwright-core install chromium`, or set browser.executablePath in ~/.nero/config.json.',
      );
    }
    this.browser.on('disconnected', () => {
      if (this.browser?.isConnected()) return;
      this.browser = undefined;
      this.sessions.clear();
    });
    this.options.logger.debug('Browser launched', {
      executable: executable ?? '(playwright default)',
      headless: this.options.config.headless,
    });
    return this.browser;
  }
}
