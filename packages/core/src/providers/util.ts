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

/** HTTP statuses worth retrying: timeouts, rate limits and transient server errors. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 * Returns undefined when absent/invalid; negative results clamp to 0.
 */
export function parseRetryAfterMs(header: string | null | undefined, now = Date.now()): number | undefined {
  if (!header?.trim()) return undefined;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const dateMs = Date.parse(header.trim());
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - now);
  return undefined;
}

/** Exponential backoff with jitter: base * 2^attempt, clamped to maxMs. `attempt` is 0-based. */
export function computeBackoffMs(
  attempt: number,
  baseMs = 400,
  maxMs = 8_000,
  random: () => number = Math.random,
): number {
  const exponential = baseMs * 2 ** Math.max(0, attempt);
  const jitter = random() * baseMs;
  return Math.min(maxMs, Math.round(exponential + jitter));
}

/** True for errors that justify another attempt: retryable ProviderErrors or transient network/stream faults. */
export function isRetryableProviderError(error: unknown): boolean {
  if (error instanceof ProviderError) {
    return error.status === undefined || isRetryableStatus(error.status);
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError') return false;
    return /429|rate.?limit|overload|too many requests|temporarily unavailable|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network error|fetch failed|socket hang up|stream error/i.test(
      error.message,
    );
  }
  return false;
}

/** Sleep that rejects promptly with AbortError when the signal fires. */
export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(abortError()) : Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortError(): Error {
  const error = new Error('Request cancelled.');
  error.name = 'AbortError';
  return error;
}

export interface FetchRetryOptions {
  /** Total attempts including the first. Default 3. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Called before each retry sleep with the computed delay. */
  onRetry?: (info: { attempt: number; delayMs: number; status?: number; message: string }) => void;
  /** Injectable for tests. */
  doFetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * fetch() with bounded retries for transient failures and rate limits.
 * - Retries network errors and 408/429/5xx (honoring Retry-After, capped at maxDelayMs).
 * - Never retries other 4xx or aborts; non-replayable request bodies are not retried.
 * - Preserves abort semantics: an aborted signal throws AbortError immediately.
 */
export async function fetchWithRetry(
  provider: string,
  url: string,
  init: RequestInit,
  options: FetchRetryOptions = {},
): Promise<Response> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 3) || 1);
  const baseDelayMs = options.baseDelayMs ?? 400;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  const doFetch = options.doFetch ?? ((u, i) => fetch(u, i));
  const sleep = options.sleep ?? sleepWithSignal;
  const signal = init.signal ?? undefined;
  // Only replayable bodies may be resent; streaming/FormData bodies cannot.
  const replayable =
    init.body === undefined ||
    init.body === null ||
    typeof init.body === 'string' ||
    init.body instanceof URLSearchParams;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal?.aborted) throw abortError();
    const last = attempt === maxAttempts - 1;

    let response: Response;
    try {
      response = await doFetch(url, init);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (signal?.aborted) throw abortError();
      const message = `${provider}: network error contacting ${url}: ${error instanceof Error ? error.message : String(error)}`;
      if (last || !replayable) throw new ProviderError(message, undefined, provider);
      const delayMs = Math.min(maxDelayMs, computeBackoffMs(attempt, baseDelayMs));
      options.onRetry?.({ attempt: attempt + 1, delayMs, message });
      await sleep(delayMs, signal);
      continue;
    }

    if (response.ok) return response;

    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    if (!last && replayable && isRetryableStatus(response.status)) {
      // Drain the body so the connection can be reused by undici.
      await response.text().catch(() => '');
      const hinted = retryAfterMs !== undefined ? Math.min(maxDelayMs, retryAfterMs) : undefined;
      const delayMs = hinted ?? Math.min(maxDelayMs, computeBackoffMs(attempt, baseDelayMs));
      options.onRetry?.({
        attempt: attempt + 1,
        delayMs,
        status: response.status,
        message: `${provider}: HTTP ${response.status}`,
      });
      await sleep(delayMs, signal);
      continue;
    }

    const body = await response.text().catch(() => '');
    throw new ProviderError(
      `${provider}: ${describeHttpError(response.status, body)}`,
      response.status,
      provider,
      retryAfterMs,
    );
  }

  // Unreachable: the loop always returns or throws.
  throw new ProviderError(`${provider}: request failed`, undefined, provider);
}

export async function fetchProviderResponse(
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  return fetchWithRetry(provider, url, init);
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
