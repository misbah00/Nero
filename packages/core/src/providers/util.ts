import { ProviderError } from '../util/errors.js';
import type { ChatMessage, Usage } from '../types.js';

export function trimBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

export function joinUrl(base: string, path: string): string {
  return `${trimBaseUrl(base)}/${path.replace(/^\/+/, '')}`;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function parseJsonObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function estimateUsage(messages: ChatMessage[], system: string | undefined, output: string): Usage {
  const inputChars =
    (system?.length ?? 0) +
    messages.reduce((total, message) => {
      const toolCalls = message.toolCalls
        ? message.toolCalls.reduce((sum, call) => sum + call.name.length + call.arguments.length, 0)
        : 0;
      return total + message.content.length + toolCalls;
    }, 0);
  const promptTokens = Math.ceil(inputChars / 3.8);
  const completionTokens = Math.ceil(output.length / 3.8);
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
}

export interface SSEMessage {
  event?: string;
  data: string;
}

export async function* readSSE(response: Response): AsyncGenerator<SSEMessage> {
  if (!response.body) throw new ProviderError('Provider returned an empty response body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const take = (): SSEMessage | undefined => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return undefined;
    }
    const message: SSEMessage = {
      event: eventName,
      data: dataLines.join('\n'),
    };
    eventName = undefined;
    dataLines = [];
    return message;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: !done });
      if (done) buffer += decoder.decode();

      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);

        if (line === '') {
          const message = take();
          if (message) yield message;
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        }
        newline = buffer.indexOf('\n');
      }

      if (done) break;
    }

    if (buffer.trim()) {
      if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).replace(/^ /, ''));
      else if (buffer.startsWith('event:')) eventName = buffer.slice(6).trim();
    }
    const last = take();
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

export async function fetchProviderResponse(
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ProviderError(
      `${provider}: network error contacting ${url}: ${error instanceof Error ? error.message : String(error)}`,
      undefined,
      provider,
    );
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new ProviderError(`${provider}: ${describeHttpError(response.status, body)}`, response.status, provider);
  }
  return response;
}

function describeHttpError(status: number, body: string): string {
  let detail = body.trim();
  try {
    const parsed = asRecord(JSON.parse(body));
    const error = asRecord(parsed.error);
    detail =
      asString(error.message) ??
      asString(parsed.message) ??
      asString(error.detail) ??
      asString(parsed.detail) ??
      detail;
  } catch {
    // plain text body
  }
  detail = detail.slice(0, 1000);
  return `HTTP ${status}${detail ? ` — ${detail}` : ''}`;
}

export function isJsonResponse(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').includes('application/json');
}

export function clampTemperature(value: number | undefined, max = 2): number | undefined {
  if (value === undefined || Number.isNaN(value)) return undefined;
  return Math.min(Math.max(value, 0), max);
}
