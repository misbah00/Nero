import type { AgentUsage, ChatMessage, LLMProvider, ToolCall, Usage } from '../types.js';
import { estimateUsage } from './util.js';

export interface CollectedResponse {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage: Usage;
  stopReason: string;
}

export async function collectStream(
  provider: LLMProvider,
  request: {
    system?: string;
    messages: ChatMessage[];
    tools?: Parameters<LLMProvider['stream']>[0]['tools'];
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
  },
): Promise<CollectedResponse> {
  let text = '';
  let reasoning = '';
  let stopReason = 'stop';
  let usage: Usage | undefined;
  const toolCalls: ToolCall[] = [];

  for await (const delta of provider.stream(request)) {
    switch (delta.type) {
      case 'text':
        text += delta.text;
        break;
      case 'reasoning':
        reasoning += delta.text;
        break;
      case 'tool_call':
        toolCalls.push(delta.toolCall);
        break;
      case 'usage':
        usage = delta.usage;
        break;
      case 'done':
        stopReason = delta.stopReason;
        break;
    }
  }

  return {
    text,
    reasoning,
    toolCalls,
    usage: usage ?? estimateUsage(request.messages, request.system, text),
    stopReason,
  };
}

export async function completeText(
  provider: LLMProvider,
  options: {
    system?: string;
    messages: ChatMessage[];
    maxTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
  },
): Promise<string> {
  const result = await collectStream(provider, options);
  return result.text.trim();
}

export function toAgentUsage(usage: Usage, steps: number): AgentUsage {
  return { ...usage, steps };
}
