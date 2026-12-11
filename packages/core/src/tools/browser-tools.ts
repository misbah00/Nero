import fs from 'node:fs';
import path from 'node:path';
import type { BrowserService, BrowserSnapshot } from '../browser/browser-service.js';
import type { VisionService } from '../vision/vision-service.js';
import { MAX_VISION_IMAGE_BYTES } from '../vision/vision-service.js';
import { ToolError } from '../util/errors.js';
import {
  objectSchema,
  optionalBoolean,
  optionalNumber,
  optionalString,
  recordArgs,
  requiredString,
} from './args.js';
import { requireApproval, type Tool, type ToolContext } from './types.js';

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function browserOf(context: ToolContext): BrowserService {
  if (!context.browser) {
    throw new ToolError('The browser is not available. Set browser.enabled to true in ~/.nero/config.json.');
  }
  return context.browser;
}

function visionOf(context: ToolContext): VisionService {
  if (!context.vision) {
    throw new ToolError('Vision is not available. Set vision.enabled to true in ~/.nero/config.json.');
  }
  return context.vision;
}

function describePage(info: { url: string; title: string; status?: number }): string {
  const status = info.status ? `HTTP ${info.status} · ` : '';
  return `${status}${info.title || '(untitled)'}\n${info.url}`;
}

function formatSnapshot(snapshot: BrowserSnapshot): string {
  const lines: string[] = [
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title || '(untitled)'}`,
    '',
  ];
  if (snapshot.elements.length > 0) {
    lines.push('Interactive elements:');
    for (const element of snapshot.elements) {
      const attrs: string[] = [];
      if (element.role) attrs.push(`role=${element.role}`);
      if (element.type) attrs.push(`type=${element.type}`);
      if (element.name) attrs.push(`name=${element.name}`);
      if (element.placeholder) attrs.push(`placeholder=${JSON.stringify(element.placeholder)}`);
      if (element.value) attrs.push(`value=${JSON.stringify(element.value)}`);
      if (element.href) attrs.push(`href=${JSON.stringify(element.href)}`);
      if (element.disabled) attrs.push('disabled');
      lines.push(
        `  ${element.ref} <${element.tag}> ${JSON.stringify(element.text)}${attrs.length ? ` ${attrs.join(' ')}` : ''}`,
      );
    }
    lines.push('');
  }
  lines.push('Page text:');
  lines.push(snapshot.text || '(empty)');
  if (snapshot.textTruncated) {
    lines.push('', '[page text truncated; use browser_scroll or a snapshot of a specific region if needed]');
  }
  return lines.join('\n');
}

function imagePathFor(context: ToolContext, input: string): string {
  const candidates: string[] = [];
  const workspace = path.resolve(context.workspace);
  if (path.isAbsolute(input)) {
    candidates.push(path.resolve(input));
  } else {
    candidates.push(path.resolve(workspace, input));
    if (context.screenshotDir) candidates.push(path.resolve(context.screenshotDir, input));
  }
  const allowedRoots = [workspace, context.screenshotDir ? path.resolve(context.screenshotDir) : undefined].filter(
    (root): root is string => Boolean(root),
  );
  for (const candidate of candidates) {
    if (!allowedRoots.some((root) => candidate === root || candidate.startsWith(`${root}${path.sep}`))) {
      continue;
    }
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next root.
    }
  }
  throw new ToolError(
    `Image not found or outside the workspace/screenshot directory: ${input}`,
  );
}

function imageMime(file: string): string {
  const mime = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!mime) {
    throw new ToolError(`Unsupported image type: ${path.extname(file) || '(none)'}. Use PNG, JPEG, WebP or GIF.`);
  }
  return mime;
}

function imageData(file: string): { data: string; mimeType: string } {
  const stat = fs.statSync(file);
  if (stat.size > MAX_VISION_IMAGE_BYTES) {
    throw new ToolError(`Image is too large (${stat.size} bytes; max ${MAX_VISION_IMAGE_BYTES}).`);
  }
  return { data: fs.readFileSync(file).toString('base64'), mimeType: imageMime(file) };
}

export const browserNavigateTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_navigate',
    description:
      'Open an http(s) page in the session browser. Returns the final URL and title. Follow with browser_snapshot to read the page; refs from a snapshot are only valid until the page changes.',
    parameters: objectSchema(
      {
        url: { type: 'string', description: 'URL to open. https:// is added when the scheme is missing.' },
        waitUntil: {
          type: 'string',
          enum: ['domcontentloaded', 'load', 'networkidle'],
          description: 'Navigation readiness. Defaults to load.',
        },
      },
      ['url'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const url = requiredString(input, 'url', 4_000);
    const waitUntil = optionalString(input, 'waitUntil', 'load');
    if (waitUntil !== 'domcontentloaded' && waitUntil !== 'load' && waitUntil !== 'networkidle') {
      throw new ToolError('waitUntil must be domcontentloaded, load or networkidle.');
    }
    const info = await browserOf(context).navigate(context.sessionId, url, waitUntil);
    return `${describePage(info)}\n\nCall browser_snapshot to inspect the page.`;
  },
};

export const browserSnapshotTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_snapshot',
    description:
      'Read the current page: URL, title, visible text and an indexed list of interactive elements. Use the eN refs with browser_click/browser_type. Refs are refreshed on every snapshot.',
    parameters: objectSchema({}, []),
  },
  async execute(_args, context) {
    return formatSnapshot(await browserOf(context).snapshot(context.sessionId));
  },
};

export const browserClickTool: Tool = {
  readOnly: false,
  definition: {
    name: 'browser_click',
    description:
      'Click an element in the session browser. Pass an eN ref from the latest browser_snapshot, or a Playwright selector such as text=Sign in or #submit. Clicks need approval in Plan mode.',
    parameters: objectSchema(
      { target: { type: 'string', description: 'Snapshot ref (eN) or Playwright selector.' } },
      ['target'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const target = requiredString(input, 'target', 2_000);
    await requireApproval(context, {
      action: 'network',
      key: 'browser:click',
      summary: `Click ${JSON.stringify(target)} in the browser`,
      risk: 'medium',
    });
    const info = await browserOf(context).click(context.sessionId, target);
    return `${describePage(info)}\nCall browser_snapshot to see the result.`;
  },
};

export const browserTypeTool: Tool = {
  readOnly: false,
  definition: {
    name: 'browser_type',
    description:
      'Fill an input, textarea or select element in the session browser. Pass an eN ref from the latest snapshot, or a Playwright selector. Set submit=true to press Enter afterwards. Typing needs approval in Plan mode.',
    parameters: objectSchema(
      {
        target: { type: 'string', description: 'Snapshot ref (eN) or Playwright selector.' },
        text: { type: 'string', description: 'Text to enter.' },
        submit: { type: 'boolean', description: 'Press Enter after filling. Defaults to false.' },
      },
      ['target', 'text'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const target = requiredString(input, 'target', 2_000);
    const text = requiredString(input, 'text', 20_000);
    const submit = optionalBoolean(input, 'submit', false);
    await requireApproval(context, {
      action: 'network',
      key: 'browser:type',
      summary: `Type into ${JSON.stringify(target)} in the browser`,
      detail: text.length > 200 ? `${text.slice(0, 200)}…` : text,
      risk: 'medium',
    });
    const info = await browserOf(context).type(context.sessionId, target, text, submit);
    return `${describePage(info)}\nCall browser_snapshot to verify the field or result.`;
  },
};

export const browserPressTool: Tool = {
  readOnly: false,
  definition: {
    name: 'browser_press',
    description:
      'Press a keyboard key in the page, e.g. Enter, Tab, Escape, ArrowDown, Control+A. Keyboard input needs approval in Plan mode.',
    parameters: objectSchema(
      { key: { type: 'string', description: 'Playwright key name.' } },
      ['key'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const key = requiredString(input, 'key', 100);
    await requireApproval(context, {
      action: 'network',
      key: 'browser:press',
      summary: `Press ${key} in the browser`,
      risk: 'medium',
    });
    const info = await browserOf(context).press(context.sessionId, key);
    return `${describePage(info)}`;
  },
};

export const browserScrollTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_scroll',
    description: 'Scroll the current page up or down, or jump to the top/bottom. Use this before another snapshot on long pages.',
    parameters: objectSchema(
      {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'], description: 'Scroll direction.' },
        amount: { type: 'number', description: 'Pixels to scroll for up/down. Defaults to 600.' },
      },
      ['direction'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const direction = requiredString(input, 'direction', 20);
    if (direction !== 'up' && direction !== 'down' && direction !== 'top' && direction !== 'bottom') {
      throw new ToolError('direction must be up, down, top or bottom.');
    }
    const amount = Math.min(Math.max(Math.floor(optionalNumber(input, 'amount', 600) ?? 600), 50), 10_000);
    return browserOf(context).scroll(context.sessionId, direction, amount);
  },
};

export const browserWaitTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_wait',
    description: 'Wait for a selector to become visible, or wait a number of milliseconds. Useful for slow pages and animations.',
    parameters: objectSchema({
      selector: { type: 'string', description: 'Playwright selector to wait for.' },
      ms: { type: 'number', description: 'Milliseconds to wait when selector is omitted (max 30000).' },
    }),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const selector = optionalString(input, 'selector');
    const ms = optionalNumber(input, 'ms', 1_000);
    return browserOf(context).wait(context.sessionId, { selector, ms });
  },
};

export const browserHistoryTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_history',
    description: 'Go back, go forward or reload in the session browser.',
    parameters: objectSchema(
      { direction: { type: 'string', enum: ['back', 'forward', 'reload'], description: 'History action.' } },
      ['direction'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const direction = requiredString(input, 'direction', 20);
    if (direction !== 'back' && direction !== 'forward' && direction !== 'reload') {
      throw new ToolError('direction must be back, forward or reload.');
    }
    return describePage(await browserOf(context).history(context.sessionId, direction));
  },
};

const DEFAULT_SCREENSHOT_PROMPT =
  'Describe this browser screenshot for another AI agent that cannot see images. Include the page purpose, important visible text, layout, dialogs or errors, and controls whose function is not obvious. Be concise and factual.';

export const browserScreenshotTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_screenshot',
    description:
      'Capture a PNG of the current page and, when vision is enabled, receive a text description or answer to a question about it. Use this for visual verification, charts, canvas UIs and layout checks.',
    parameters: objectSchema({
      fullPage: { type: 'boolean', description: 'Capture the full scrollable page. Defaults to false.' },
      path: { type: 'string', description: 'Optional file name or path inside the Nero screenshots directory.' },
      question: { type: 'string', description: 'Optional question for the vision model about the screenshot.' },
      describe: { type: 'boolean', description: 'Ask the vision model for a description. Defaults to true.' },
    }),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const fullPage = optionalBoolean(input, 'fullPage', false);
    const file = optionalString(input, 'path');
    const question = optionalString(input, 'question');
    const describe = optionalBoolean(input, 'describe', true);
    const browser = browserOf(context);
    const shot = await browser.screenshot(context.sessionId, { path: file, fullPage });
    const lines = [
      `Screenshot saved: ${shot.path}`,
      `Size: ${shot.width}×${shot.height}px · ${Math.round(shot.bytes / 1024)} KB`,
    ];
    if (describe || question) {
      if (!context.vision?.isEnabled()) {
        lines.push('', 'Vision is not configured, so no description was generated. Use browser_snapshot for page text.');
      } else {
        try {
          const image = imageData(shot.path);
          const description = await context.vision.describe({
            ...image,
            prompt: question?.trim() || DEFAULT_SCREENSHOT_PROMPT,
            signal: context.signal,
          });
          lines.push('', question ? `Vision answer:` : 'Vision description:', description);
        } catch (error) {
          lines.push(
            '',
            `Vision description failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return lines.join('\n');
  },
};

export const browserCloseTool: Tool = {
  readOnly: true,
  definition: {
    name: 'browser_close',
    description: 'Close the browser page for this session. Cookies and page state are discarded.',
    parameters: objectSchema({}, []),
  },
  async execute(_args, context) {
    const closed = await browserOf(context).closeSession(context.sessionId);
    return closed ? 'Browser page closed.' : 'No browser page was open.';
  },
};

export const viewImageTool: Tool = {
  readOnly: true,
  definition: {
    name: 'view_image',
    description:
      'Ask the configured vision model about an image file in the workspace or Nero screenshots directory. Use this for screenshots, diagrams and UI mockups. Returns a text description.',
    parameters: objectSchema(
      {
        path: { type: 'string', description: 'Image path, relative to the workspace or absolute inside it.' },
        question: { type: 'string', description: 'What to ask about the image. Defaults to a general description.' },
      },
      ['path'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const requested = requiredString(input, 'path', 4_000);
    const question = optionalString(input, 'question');
    const file = imagePathFor(context, requested);
    const image = imageData(file);
    const vision = visionOf(context);
    const description = await vision.describe({
      ...image,
      prompt: question?.trim() || 'Describe this image in detail for another AI agent. Include all visible text, UI elements, layout and anything unusual.',
      signal: context.signal,
    });
    return `Image: ${file}\n\n${description}`;
  },
};

export function createBrowserTools(): Tool[] {
  return [
    browserNavigateTool,
    browserSnapshotTool,
    browserClickTool,
    browserTypeTool,
    browserPressTool,
    browserScrollTool,
    browserWaitTool,
    browserHistoryTool,
    browserScreenshotTool,
    browserCloseTool,
  ];
}

export function createVisionTools(): Tool[] {
  return [viewImageTool];
}
