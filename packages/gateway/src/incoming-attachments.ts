import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_ATTACHMENT_FILE_BYTES,
  newId,
  type AttachmentInput,
} from '@nero/core';

/** Keep a user-supplied filename safe for the attachments directory. */
export function sanitizeAttachmentName(name: string | undefined, fallback: string): string {
  const base = path
    .basename(name?.trim() || fallback)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return base || fallback;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Persist bytes received from a messaging channel and return an attachment input. */
export function saveAttachmentBuffer(
  dir: string,
  name: string | undefined,
  data: Uint8Array,
  options: { fallbackName?: string; maxBytes?: number } = {},
): AttachmentInput {
  const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_FILE_BYTES;
  const safeName = sanitizeAttachmentName(name, options.fallbackName ?? 'attachment');
  if (data.byteLength === 0) throw new Error(`Attachment ${safeName} is empty.`);
  if (data.byteLength > maxBytes) {
    throw new Error(`Attachment ${safeName} is ${formatMb(data.byteLength)}; the limit is ${formatMb(maxBytes)}.`);
  }
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${newId()}-${safeName}`);
  fs.writeFileSync(target, data, { mode: 0o600 });
  return { path: target, name: safeName };
}

export interface DownloadAttachmentOptions {
  dir: string;
  url: string;
  name?: string;
  fallbackName?: string;
  headers?: Record<string, string>;
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Download a channel attachment into the local attachments directory. */
export async function downloadAttachment(options: DownloadAttachmentOptions): Promise<AttachmentInput> {
  const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_FILE_BYTES;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 60_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(options.url, { headers: options.headers, signal });
  if (!response.ok) {
    throw new Error(`Download failed with HTTP ${response.status}.`);
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  const urlName = path.basename(new URL(options.url).pathname) || 'attachment';
  const safeName = sanitizeAttachmentName(options.name, options.fallbackName ?? urlName);
  if (declared > maxBytes) {
    throw new Error(`Attachment ${safeName} is ${formatMb(declared)}; the limit is ${formatMb(maxBytes)}.`);
  }
  const data = new Uint8Array(await response.arrayBuffer());
  return saveAttachmentBuffer(options.dir, safeName, data, { maxBytes });
}
