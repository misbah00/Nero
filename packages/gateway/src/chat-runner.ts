import type { AgentEvent, ApprovalHandler, AttachmentInput, Mode, NeroEngine, SourceInfo } from '@nero/core';
import { tailLines, truncate } from '@nero/core';

export interface CollectChatOptions {
  engine: NeroEngine;
  sessionId: string;
  prompt: string;
  mode: Mode;
  model?: string;
  source: SourceInfo;
  signal?: AbortSignal;
  approve: ApprovalHandler;
  attachments?: AttachmentInput[];
  onEvent?: (event: AgentEvent) => void;
}

export interface CollectedReply {
  text: string;
  error?: string;
  cancelled: boolean;
  toolNames: string[];
  usage?: { totalTokens: number; steps: number };
}

/**
 * Runs one chat turn and returns a renderable reply. Tool activity is reduced
 * to a compact list so messaging UIs do not get flooded.
 */
export async function collectChat(options: CollectChatOptions): Promise<CollectedReply> {
  let text = '';
  let textAtTool = '';
  let error: string | undefined;
  let cancelled = false;
  let usage: CollectedReply['usage'];
  const toolNames: string[] = [];

  try {
    for await (const event of options.engine.chat(options.prompt, {
      sessionId: options.sessionId,
      mode: options.mode,
      model: options.model,
      source: options.source,
      signal: options.signal,
      approve: options.approve,
      attachments: options.attachments,
    })) {
      options.onEvent?.(event);
      switch (event.type) {
        case 'text-delta':
          text += event.text;
          break;
        case 'tool-start':
          textAtTool = text;
          if (toolNames[toolNames.length - 1] !== event.name) toolNames.push(event.name);
          break;
        case 'stream-reset':
          // The provider attempt restarts from scratch after partial deltas;
          // drop them so the retried reply is not concatenated twice.
          text = textAtTool;
          break;
        case 'notice':
          text += `${text ? '\n\n' : ''}_${event.message}_`;
          break;
        case 'usage':
          usage = { totalTokens: event.usage.totalTokens, steps: event.usage.steps };
          break;
        case 'done':
          text = event.content || text;
          usage = { totalTokens: event.usage.totalTokens, steps: event.usage.steps };
          break;
        case 'error':
          error = event.message;
          cancelled = /cancel/i.test(event.message);
          break;
        default:
          break;
      }
    }
  } catch (caught) {
    if (options.signal?.aborted) {
      cancelled = true;
    } else {
      error = caught instanceof Error ? caught.message : String(caught);
    }
  }

  if (cancelled && !error) error = 'Cancelled.';
  return { text: text.trim(), error, cancelled, toolNames, usage };
}

export function formatReply(reply: CollectedReply, options: { includeTools?: boolean } = {}): string {
  const parts: string[] = [];
  if (reply.text) parts.push(reply.text);
  if (reply.error) parts.push(`⚠️ ${reply.error}`);
  if (options.includeTools && reply.toolNames.length) {
    const tools = reply.toolNames.slice(-8);
    parts.push(`_tools: ${tools.join(' → ')}${reply.usage ? ` · ${reply.usage.steps} step(s)` : ''}_`);
  }
  return parts.join('\n\n').trim() || '(no response)';
}

/** Short, single-line preview used while a run is streaming. */
export function livePreview(text: string, toolNames: string[]): string {
  const tail = text.trim() ? tailLines(text.trim(), 10) : '';
  const tools = toolNames.length ? `\n\n_tools: ${toolNames.slice(-5).join(' → ')}_` : '';
  return truncate(`${tail || 'working…'}${tools}`, 3500);
}
