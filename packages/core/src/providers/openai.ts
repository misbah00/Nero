import type {
  ChatMessage,
  LLMProvider,
  LLMRequest,
  ProviderDelta,
  ToolCall,
  ToolDefinition,
  Usage,
} from '../types.js';
import { newId } from '../util/ids.js';
import {
  asArray,
  asRecord,
  asString,
  clampTemperature,
  estimateUsage,
  fetchProviderResponse,
  isJsonResponse,
  parseJsonObject,
  readSSE,
  trimBaseUrl,
} from './util.js';

export interface OpenAIProviderOptions {
  id: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

interface OpenAIChunkToolCall {
  id?: string;
  name: string;
  arguments: string;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        const record = asRecord(part);
        return asString(record.text) ?? '';
      })
      .join('');
  }
  return '';
}

function mapMessages(system: string | undefined, messages: ChatMessage[]): unknown[] {
  const mapped: unknown[] = [];
  if (system?.trim()) mapped.push({ role: 'system', content: system });

  for (const message of messages) {
    if (message.role === 'user') {
      mapped.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: message.content || null,
      };
      if (message.toolCalls?.length) {
        entry.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments || '{}' },
        }));
      }
      mapped.push(entry);
    } else {
      mapped.push({
        role: 'tool',
        tool_call_id: message.toolCallId ?? '',
        content: message.content,
      });
    }
  }
  return mapped;
}

function mapTools(tools: ToolDefinition[] | undefined): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export class OpenAIProvider implements LLMProvider {
  readonly id: string;
  readonly model: string;
  readonly supportsEmbeddings: boolean;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly headers: Record<string, string>;
  private readonly isReasoningModel: boolean;

  constructor(options: OpenAIProviderOptions) {
    this.id = options.id;
    this.model = options.model;
    this.baseUrl = trimBaseUrl(options.baseUrl);
    this.apiKey = options.apiKey;
    this.isReasoningModel = /^(o[1-9]|gpt-5)/i.test(this.model);
    this.supportsEmbeddings = !['openrouter'].includes(this.id);
    this.headers = {
      ...(this.id === 'openrouter' ? { 'HTTP-Referer': 'https://github.com/nero-ai/nero', 'X-Title': 'Nero' } : {}),
      ...(options.headers ?? {}),
    };
  }

  private requestHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      ...this.headers,
    };
  }

  async *stream(request: LLMRequest): AsyncIterable<ProviderDelta> {
    const maxTokens = request.maxTokens;
    const body: Record<string, unknown> = {
      model: this.model,
      messages: mapMessages(request.system, request.messages),
      stream: true,
    };

    if (this.isReasoningModel) {
      if (maxTokens) body.max_completion_tokens = maxTokens;
    } else {
      if (maxTokens) body.max_tokens = maxTokens;
      const temperature = clampTemperature(request.temperature);
      if (temperature !== undefined) body.temperature = temperature;
    }

    const tools = mapTools(request.tools);
    if (tools) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    if (this.id === 'openai' || this.id === 'openrouter') {
      body.stream_options = { include_usage: true };
    }

    const response = await fetchProviderResponse(
      this.id,
      `${this.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: this.requestHeaders(),
        body: JSON.stringify(body),
        signal: request.signal,
      },
    );

    if (isJsonResponse(response)) {
      yield* this.parseJsonResponse(response, request);
      return;
    }

    const toolCalls = new Map<number, OpenAIChunkToolCall>();
    let text = '';
    let stopReason = 'stop';
    let usage: Usage | undefined;

    for await (const message of readSSE(response)) {
      if (message.data === '[DONE]') break;
      if (!message.data.trim()) continue;

      let json: Record<string, unknown>;
      try {
        json = asRecord(JSON.parse(message.data));
      } catch {
        continue;
      }

      const error = asRecord(json.error);
      if (Object.keys(error).length > 0) {
        throw new Error(asString(error.message) ?? 'Provider stream error');
      }

      const usageRecord = asRecord(json.usage);
      if (Object.keys(usageRecord).length > 0) {
        const promptTokens = Number(usageRecord.prompt_tokens ?? 0);
        const completionTokens = Number(usageRecord.completion_tokens ?? 0);
        usage = {
          promptTokens,
          completionTokens,
          totalTokens: Number(usageRecord.total_tokens ?? promptTokens + completionTokens),
        };
      }

      const choice = asRecord(asArray(json.choices)[0]);
      if (!choice || Object.keys(choice).length === 0) continue;
      const delta = asRecord(choice.delta);

      const content = contentToText(delta.content);
      if (content) {
        text += content;
        yield { type: 'text', text: content };
      }

      const reasoning =
        asString(delta.reasoning_content) ??
        asString(delta.reasoning) ??
        asString(asRecord(delta.reasoning).text);
      if (reasoning) yield { type: 'reasoning', text: reasoning };

      for (const rawToolCall of asArray(delta.tool_calls)) {
        const record = asRecord(rawToolCall);
        const index = typeof record.index === 'number' ? record.index : toolCalls.size;
        const fn = asRecord(record.function);
        const existing = toolCalls.get(index) ?? { name: '', arguments: '' };
        const id = asString(record.id);
        if (id) existing.id = id;
        const name = asString(fn.name);
        if (name) existing.name += name;
        const args = typeof fn.arguments === 'string' ? fn.arguments : fn.arguments ? JSON.stringify(fn.arguments) : '';
        if (args) existing.arguments += args;
        toolCalls.set(index, existing);
      }

      const finish = asString(choice.finish_reason);
      if (finish) stopReason = finish;
    }

    for (const call of [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call)) {
      if (!call.name) continue;
      yield {
        type: 'tool_call',
        toolCall: {
          id: call.id ?? `call_${newId().slice(0, 8)}`,
          name: call.name,
          arguments: call.arguments || '{}',
        },
      };
    }

    yield { type: 'usage', usage: usage ?? estimateUsage(request.messages, request.system, text) };
    yield { type: 'done', stopReason };
  }

  private async *parseJsonResponse(response: Response, request: LLMRequest): AsyncGenerator<ProviderDelta> {
    const json = asRecord(await response.json());
    const choice = asRecord(asArray(json.choices)[0]);
    const message = asRecord(choice.message);
    const content = contentToText(message.content);

    if (content) yield { type: 'text', text: content };

    let text = content;
    for (const rawToolCall of asArray(message.tool_calls)) {
      const record = asRecord(rawToolCall);
      const fn = asRecord(record.function);
      const name = asString(fn.name);
      if (!name) continue;
      const args =
        typeof fn.arguments === 'string'
          ? fn.arguments
          : fn.arguments
            ? JSON.stringify(fn.arguments)
            : '{}';
      text += args;
      yield {
        type: 'tool_call',
        toolCall: {
          id: asString(record.id) ?? `call_${newId().slice(0, 8)}`,
          name,
          arguments: args,
        },
      };
    }

    const usageRecord = asRecord(json.usage);
    const usage =
      Object.keys(usageRecord).length > 0
        ? {
            promptTokens: Number(usageRecord.prompt_tokens ?? 0),
            completionTokens: Number(usageRecord.completion_tokens ?? 0),
            totalTokens: Number(
              usageRecord.total_tokens ??
                Number(usageRecord.prompt_tokens ?? 0) + Number(usageRecord.completion_tokens ?? 0),
            ),
          }
        : estimateUsage(request.messages, request.system, text);

    yield { type: 'usage', usage };
    yield { type: 'done', stopReason: asString(choice.finish_reason) ?? 'stop' };
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (!this.supportsEmbeddings) throw new Error(`${this.id} does not expose embeddings through Nero.`);
    const response = await fetchProviderResponse(this.id, `${this.baseUrl}/embeddings`, {
      method: 'POST',
      headers: this.requestHeaders(),
      body: JSON.stringify({ model: this.model, input: texts }),
      signal,
    });
    const json = asRecord(await response.json());
    const data = asArray(json.data)
      .map((entry) => {
        const record = asRecord(entry);
        return {
          index: Number(record.index ?? 0),
          embedding: asArray(record.embedding).map((value) => Number(value)),
        };
      })
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.embedding);
    if (data.length !== texts.length) {
      throw new Error(`Embedding endpoint returned ${data.length} vectors for ${texts.length} inputs.`);
    }
    return data;
  }
}

export async function listOpenAICompatibleModels(
  baseUrl: string,
  apiKey: string | undefined,
  headers: Record<string, string> = {},
): Promise<string[]> {
  const response = await fetchProviderResponse('openai-compatible', `${trimBaseUrl(baseUrl)}/models`, {
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...headers,
    },
  });
  const json = asRecord(await response.json());
  return asArray(json.data)
    .map((entry) => asString(asRecord(entry).id))
    .filter((id): id is string => Boolean(id))
    .sort();
}

/**
 * OpenCode's /models payload carries per-model pricing. Keep only entries whose
 * input and output text price are both 0, so the UI never offers a paid model
 * on an account without balance.
 */
export async function listOpenCodeFreeModels(
  baseUrl: string,
  apiKey: string | undefined,
  headers: Record<string, string> = {},
): Promise<string[]> {
  const response = await fetchProviderResponse('opencode', `${trimBaseUrl(baseUrl)}/models`, {
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...headers,
    },
  });
  const json = asRecord(await response.json());
  return asArray(json.data)
    .filter((entry) => {
      const cost = asRecord(asRecord(asRecord(entry).cost).text);
      const input = asRecord(cost.input).price;
      const output = asRecord(cost.output).price;
      return input === 0 && output === 0;
    })
    .map((entry) => asString(asRecord(entry).id))
    .filter((id): id is string => Boolean(id))
    .sort();
}

/** Exposed for adapters/tests that need to normalize local tool-call payloads. */
export function normalizeOpenAIToolArguments(raw: unknown): string {
  if (typeof raw === 'string') return raw || '{}';
  if (raw && typeof raw === 'object') return JSON.stringify(raw);
  return '{}';
}
