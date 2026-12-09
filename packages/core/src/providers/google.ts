import type {
  ChatMessage,
  LLMProvider,
  LLMRequest,
  ProviderDelta,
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
  readSSE,
  trimBaseUrl,
} from './util.js';

export interface GoogleProviderOptions {
  model: string;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
}

/** Gemini accepts a strict subset of JSON Schema. Strip the rest. */
export function sanitizeGeminiSchema(input: unknown): Record<string, unknown> {
  const schema = asRecord(input);
  const output: Record<string, unknown> = {};

  const type = asString(schema.type);
  if (type) output.type = type;

  const description = asString(schema.description);
  if (description) output.description = description;

  if (Array.isArray(schema.enum)) {
    output.enum = schema.enum.filter((value) => typeof value === 'string' || typeof value === 'number');
  }

  const format = asString(schema.format);
  if (format && ['date-time', 'enum', 'int32', 'int64'].includes(format)) output.format = format;

  if (schema.items) output.items = sanitizeGeminiSchema(schema.items);

  const properties = asRecord(schema.properties);
  if (Object.keys(properties).length > 0) {
    output.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [key, sanitizeGeminiSchema(value)]),
    );
  }

  if (Array.isArray(schema.required)) {
    output.required = schema.required.filter((value): value is string => typeof value === 'string');
  }

  if (typeof schema.nullable === 'boolean') output.nullable = schema.nullable;

  return output;
}

function mapContents(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const contents: Array<{ role: 'user' | 'model'; parts: Record<string, unknown>[] }> = [];
  const toolNames = new Map<string, string>();

  const push = (role: 'user' | 'model', parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return;
    const last = contents[contents.length - 1];
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const message of messages) {
    if (message.role === 'user') {
      if (message.content.trim()) push('user', [{ text: message.content }]);
      continue;
    }

    if (message.role === 'assistant') {
      const parts: Record<string, unknown>[] = [];
      if (message.content.trim()) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) {
        toolNames.set(call.id, call.name);
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(call.arguments) as unknown;
          args = asRecord(parsed);
        } catch {
          args = {};
        }
        parts.push({ functionCall: { name: call.name, args } });
      }
      push('model', parts);
      continue;
    }

    const name = message.name ?? toolNames.get(message.toolCallId ?? '') ?? 'tool';
    push('user', [
      {
        functionResponse: {
          name,
          response: { result: message.content },
        },
      },
    ]);
  }

  return contents.map((entry) => ({ role: entry.role, parts: entry.parts }));
}

function mapTools(tools: ToolDefinition[] | undefined): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: sanitizeGeminiSchema(tool.parameters),
      })),
    },
  ];
}

function endpoint(baseUrl: string, model: string): string {
  const base = trimBaseUrl(baseUrl);
  const cleanModel = model.replace(/^models\//, '');
  return `${base}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;
}

function mapStopReason(reason: string | undefined): string {
  switch (reason) {
    case 'STOP':
      return 'end_turn';
    case 'MAX_TOKENS':
      return 'max_tokens';
    case 'SAFETY':
      return 'safety';
    case 'RECITATION':
      return 'recitation';
    default:
      return reason?.toLowerCase() ?? 'stop';
  }
}

export class GoogleProvider implements LLMProvider {
  readonly id = 'google';
  readonly model: string;
  readonly supportsEmbeddings = false;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly extraHeaders: Record<string, string>;

  constructor(options: GoogleProviderOptions) {
    this.model = options.model;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.extraHeaders = options.headers ?? {};
  }

  async *stream(request: LLMRequest): AsyncIterable<ProviderDelta> {
    const body: Record<string, unknown> = {
      contents: mapContents(request.messages),
      generationConfig: {
        maxOutputTokens: request.maxTokens ?? 8192,
        ...(clampTemperature(request.temperature) !== undefined
          ? { temperature: clampTemperature(request.temperature) }
          : {}),
      },
    };
    if (request.system?.trim()) {
      body.systemInstruction = { parts: [{ text: request.system }] };
    }
    const tools = mapTools(request.tools);
    if (tools) body.tools = tools;

    const response = await fetchProviderResponse('google', endpoint(this.baseUrl, this.model), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
        ...this.extraHeaders,
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    let text = '';
    let usage: Usage | undefined;
    let stopReason = 'stop';

    for await (const message of readSSE(response)) {
      if (!message.data.trim()) continue;
      let payload: unknown;
      try {
        payload = JSON.parse(message.data);
      } catch {
        continue;
      }

      const chunks = Array.isArray(payload) ? payload : [payload];
      for (const rawChunk of chunks) {
        const chunk = asRecord(rawChunk);
        const error = asRecord(chunk.error);
        if (Object.keys(error).length > 0) {
          throw new Error(asString(error.message) ?? 'Gemini stream error');
        }

        const feedback = asRecord(chunk.promptFeedback);
        if (asString(feedback.blockReason)) {
          throw new Error(`Gemini blocked the request: ${asString(feedback.blockReason)}`);
        }

        const usageMetadata = asRecord(chunk.usageMetadata);
        if (Object.keys(usageMetadata).length > 0) {
          const promptTokens = Number(usageMetadata.promptTokenCount ?? 0);
          const completionTokens = Number(usageMetadata.candidatesTokenCount ?? 0);
          usage = {
            promptTokens,
            completionTokens,
            totalTokens: Number(usageMetadata.totalTokenCount ?? promptTokens + completionTokens),
          };
        }

        const candidate = asRecord(asArray(chunk.candidates)[0]);
        const content = asRecord(candidate.content);
        for (const rawPart of asArray(content.parts)) {
          const part = asRecord(rawPart);
          const partText = asString(part.text);
          if (partText) {
            if (part.thought === true) {
              yield { type: 'reasoning', text: partText };
            } else {
              text += partText;
              yield { type: 'text', text: partText };
            }
          }

          const functionCall = asRecord(part.functionCall);
          const name = asString(functionCall.name);
          if (name) {
            const args = functionCall.args;
            yield {
              type: 'tool_call',
              toolCall: {
                id: `call_${newId().slice(0, 8)}`,
                name,
                arguments: args && typeof args === 'object' ? JSON.stringify(args) : '{}',
              },
            };
          }
        }

        const finishReason = asString(candidate.finishReason);
        if (finishReason) stopReason = mapStopReason(finishReason);
      }
    }

    yield { type: 'usage', usage: usage ?? estimateUsage(request.messages, request.system, text) };
    yield { type: 'done', stopReason };
  }
}
