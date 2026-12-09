import type {
  ChatMessage,
  LLMProvider,
  LLMRequest,
  ProviderDelta,
  ToolDefinition,
  Usage,
} from '../types.js';
import {
  asArray,
  asRecord,
  asString,
  clampTemperature,
  estimateUsage,
  fetchProviderResponse,
  parseJsonObject,
  readSSE,
  trimBaseUrl,
} from './util.js';

export interface AnthropicProviderOptions {
  model: string;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: Record<string, unknown>[];
}

function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const output: AnthropicMessage[] = [];

  const push = (role: 'user' | 'assistant', blocks: Record<string, unknown>[]) => {
    if (blocks.length === 0) return;
    const last = output[output.length - 1];
    if (last?.role === role) {
      last.content.push(...blocks);
    } else {
      output.push({ role, content: blocks });
    }
  };

  for (const message of messages) {
    if (message.role === 'user') {
      if (message.content.trim()) push('user', [{ type: 'text', text: message.content }]);
      continue;
    }

    if (message.role === 'assistant') {
      const blocks: Record<string, unknown>[] = [];
      if (message.content.trim()) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseJsonObject(call.arguments),
        });
      }
      push('assistant', blocks);
      continue;
    }

    push('user', [
      {
        type: 'tool_result',
        tool_use_id: message.toolCallId ?? '',
        content: message.content,
      },
    ]);
  }

  return output;
}

function mapTools(tools: ToolDefinition[] | undefined): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));
}

function anthropicEndpoint(baseUrl: string): string {
  const base = trimBaseUrl(baseUrl);
  return /\/v1$/i.test(base) ? `${base}/messages` : `${base}/v1/messages`;
}

export class AnthropicProvider implements LLMProvider {
  readonly id = 'anthropic';
  readonly model: string;
  readonly supportsEmbeddings = false;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly extraHeaders: Record<string, string>;

  constructor(options: AnthropicProviderOptions) {
    this.model = options.model;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.extraHeaders = options.headers ?? {};
  }

  async *stream(request: LLMRequest): AsyncIterable<ProviderDelta> {
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: request.maxTokens ?? 8192,
      messages: toAnthropicMessages(request.messages),
      stream: true,
    };
    if (request.system?.trim()) body.system = request.system;
    const temperature = clampTemperature(request.temperature, 1);
    if (temperature !== undefined) body.temperature = temperature;

    const tools = mapTools(request.tools);
    if (tools) body.tools = tools;

    const response = await fetchProviderResponse('anthropic', anthropicEndpoint(this.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        ...this.extraHeaders,
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    let promptTokens = 0;
    let completionTokens = 0;
    let text = '';
    let stopReason = 'end_turn';
    let usageSeen = false;
    const toolBlocks = new Map<number, { id: string; name: string; json: string }>();

    for await (const message of readSSE(response)) {
      if (!message.data.trim()) continue;
      let json: Record<string, unknown>;
      try {
        json = asRecord(JSON.parse(message.data));
      } catch {
        continue;
      }

      const type = asString(json.type) ?? message.event;

      if (type === 'error') {
        const error = asRecord(json.error);
        throw new Error(asString(error.message) ?? 'Anthropic stream error');
      }

      if (type === 'message_start') {
        const startMessage = asRecord(json.message);
        const usage = asRecord(startMessage.usage);
        promptTokens = Number(usage.input_tokens ?? promptTokens);
        if (Object.keys(usage).length > 0) usageSeen = true;
        continue;
      }

      if (type === 'content_block_start') {
        const index = Number(json.index ?? 0);
        const block = asRecord(json.content_block);
        if (asString(block.type) === 'tool_use') {
          toolBlocks.set(index, {
            id: asString(block.id) ?? `toolu_${index}`,
            name: asString(block.name) ?? 'tool',
            json: '',
          });
        }
        continue;
      }

      if (type === 'content_block_delta') {
        const index = Number(json.index ?? 0);
        const delta = asRecord(json.delta);
        const deltaType = asString(delta.type);
        if (deltaType === 'text_delta') {
          const value = asString(delta.text) ?? '';
          if (value) {
            text += value;
            yield { type: 'text', text: value };
          }
        } else if (deltaType === 'thinking_delta') {
          const value = asString(delta.thinking) ?? '';
          if (value) yield { type: 'reasoning', text: value };
        } else if (deltaType === 'input_json_delta') {
          const existing = toolBlocks.get(index);
          if (existing) existing.json += asString(delta.partial_json) ?? '';
        }
        continue;
      }

      if (type === 'content_block_stop') {
        const index = Number(json.index ?? 0);
        const tool = toolBlocks.get(index);
        if (tool) {
          toolBlocks.delete(index);
          yield {
            type: 'tool_call',
            toolCall: {
              id: tool.id,
              name: tool.name,
              arguments: tool.json || '{}',
            },
          };
        }
        continue;
      }

      if (type === 'message_delta') {
        const delta = asRecord(json.delta);
        const reason = asString(delta.stop_reason);
        if (reason) stopReason = reason;
        const usage = asRecord(json.usage);
        if (usage.output_tokens !== undefined) {
          completionTokens = Number(usage.output_tokens);
          usageSeen = true;
        }
        continue;
      }

      if (type === 'message_stop') break;
    }

    const usage: Usage = usageSeen
      ? {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        }
      : estimateUsage(request.messages, request.system, text);

    yield { type: 'usage', usage };
    yield { type: 'done', stopReason };
  }
}
