import { describe, expect, it, vi, afterEach } from 'vitest';
import type { LLMRequest, ProviderDelta } from '../types.js';
import { AnthropicProvider } from './anthropic.js';
import { GoogleProvider } from './google.js';
import { OpenAIProvider, listOpenCodeFreeModels, normalizeOpenAIToolArguments } from './openai.js';

function sseResponse(events: string[], contentType = 'text/event-stream'): Response {
  return new Response(events.join('\n\n'), {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

async function collect(iterable: AsyncIterable<ProviderDelta>): Promise<ProviderDelta[]> {
  const events: ProviderDelta[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

const request: LLMRequest = {
  system: 'You are a test agent.',
  messages: [{ role: 'user', content: 'Read a.ts' }],
  tools: [
    {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  ],
  temperature: 0.2,
  maxTokens: 1024,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAI provider', () => {
  it('streams text, accumulates tool calls and reports usage', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}',
        'data: {"choices":[{"delta":{"content":"world"}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
        'data: {"usage":{"prompt_tokens":11,"completion_tokens":7,"total_tokens":18}}',
        'data: [DONE]',
        '',
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({
      id: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test',
    });
    const events = await collect(provider.stream(request));

    const text = events
      .filter((event): event is Extract<ProviderDelta, { type: 'text' }> => event.type === 'text')
      .map((event) => event.text)
      .join('');
    expect(text).toBe('Hello world');
    const call = events.find((event) => event.type === 'tool_call');
    expect(call).toMatchObject({
      type: 'tool_call',
      toolCall: { id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' },
    });
    expect(events.find((event) => event.type === 'usage')?.usage).toEqual({
      promptTokens: 11,
      completionTokens: 7,
      totalTokens: 18,
    });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_calls' });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.stream).toBe(true);
    expect(Array.isArray(body.tools)).toBe(true);
  });

  it('handles non-streaming JSON responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse(
          [
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: 'Hi',
                    tool_calls: [{ id: 'call_2', function: { name: 'read_file', arguments: '{"path":"b.ts"}' } }],
                  },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
            }),
          ],
          'application/json',
        ),
      ),
    );
    const provider = new OpenAIProvider({ id: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://x', apiKey: 'k' });
    const events = await collect(provider.stream(request));
    expect(events[0]).toEqual({ type: 'text', text: 'Hi' });
    expect(events.find((event) => event.type === 'tool_call')).toMatchObject({
      toolCall: { id: 'call_2', name: 'read_file' },
    });
  });

  it('normalizes tool arguments', () => {
    expect(normalizeOpenAIToolArguments('')).toBe('{}');
    expect(normalizeOpenAIToolArguments({ path: 'a' })).toBe('{"path":"a"}');
    expect(normalizeOpenAIToolArguments('{"a":1}')).toBe('{"a":1}');
  });
});

describe('Anthropic provider', () => {
  it('maps text, thinking, tool_use and usage events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          'data: {"type":"message_start","message":{"usage":{"input_tokens":12}}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi "}}',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file"}}',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts\\"}"}}',
          'data: {"type":"content_block_stop","index":1}',
          'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}',
          'data: {"type":"message_stop"}',
          '',
        ]),
      ),
    );
    const provider = new AnthropicProvider({
      model: 'claude-sonnet-4-5',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'test',
    });
    const events = await collect(provider.stream(request));
    expect(events.find((event) => event.type === 'text')).toEqual({ type: 'text', text: 'Hi ' });
    expect(events.find((event) => event.type === 'reasoning')).toEqual({ type: 'reasoning', text: 'hmm' });
    expect(events.find((event) => event.type === 'tool_call')).toMatchObject({
      toolCall: { id: 'toolu_1', name: 'read_file', arguments: '{"path":"a.ts"}' },
    });
    expect(events.find((event) => event.type === 'usage')?.usage).toEqual({
      promptTokens: 12,
      completionTokens: 7,
      totalTokens: 19,
    });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
  });
});

describe('Google Gemini provider', () => {
  it('maps candidates, function calls and usage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse([
          'data: {"candidates":[{"content":{"parts":[{"text":"Hello"}]}}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":3,"totalTokenCount":12}}',
          'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"read_file","args":{"path":"a.ts"}}}]},"finishReason":"STOP"}]}',
          '',
        ]),
      ),
    );
    const provider = new GoogleProvider({
      model: 'gemini-2.5-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'test',
    });
    const events = await collect(provider.stream(request));
    expect(events.find((event) => event.type === 'text')).toEqual({ type: 'text', text: 'Hello' });
    expect(events.find((event) => event.type === 'tool_call')).toMatchObject({
      toolCall: { name: 'read_file', arguments: '{"path":"a.ts"}' },
    });
    expect(events.find((event) => event.type === 'usage')?.usage).toEqual({
      promptTokens: 9,
      completionTokens: 3,
      totalTokens: 12,
    });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn' });
  });
});

describe('OpenCode free model listing', () => {
  it('keeps only models priced at zero for input and output', async () => {
    const payload = {
      data: [
        { id: 'paid-model', cost: { text: { input: { price: 0.1 }, output: { price: 0.5 } } } },
        { id: 'free-model', cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
        { id: 'half-free', cost: { text: { input: { price: 0 }, output: { price: 0.2 } } } },
        { id: 'no-cost' },
      ],
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const models = await listOpenCodeFreeModels('https://opencode.ai/inference/openai/v1', 'test-key');
    expect(models).toEqual(['free-model']);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://opencode.ai/inference/openai/v1/models',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-key' }) }),
    );
  });
});
