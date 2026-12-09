import type {
  AgentEvent,
  AgentUsage,
  ApprovalHandler,
  ChatMessage,
  LLMProvider,
  Mode,
  NeroConfig,
  Session,
  SourceInfo,
  StoredMessage,
  ToolCall,
} from '../types.js';
import type { SessionStore } from '../storage/sessions.js';
import type { MemoryService } from '../memory/memory-service.js';
import type { UserModelService } from '../memory/user-model-service.js';
import type { SkillsService } from '../skills/skills-service.js';
import type { Logger } from '../util/logger.js';
import type { ScheduleToolApi, ToolContext } from '../tools/types.js';
import type { ToolRegistry } from '../tools/index.js';
import { buildSystemPrompt } from './prompts.js';
import { readProjectInstructions } from './context.js';
import { estimateTokens, titleFromPrompt, truncate } from '../util/text.js';

export interface RunCompletion {
  sessionId: string;
  mode: Mode;
  toolCount: number;
  successful: boolean;
  userInput: string;
  assistantText: string;
}

export interface AgentDependencies {
  config: NeroConfig;
  sessionStore: SessionStore;
  tools: ToolRegistry;
  memory: MemoryService;
  userModel: UserModelService;
  skills: SkillsService;
  schedules: ScheduleToolApi;
  logger: Logger;
  onRunComplete?: (completion: RunCompletion) => void;
}

export interface AgentOptions {
  deps: AgentDependencies;
  session: Session;
  provider: LLMProvider;
  mode: Mode;
  source: SourceInfo;
  signal: AbortSignal;
  approve: ApprovalHandler;
  learn?: boolean;
  isScheduled?: boolean;
}

interface ChatTurnResult {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  stopReason: string;
  promptTokens: number;
  completionTokens: number;
}

function ensureNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const error = new Error('Request cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

function parseToolArguments(call: ToolCall): { args: unknown; error?: string } {
  const raw = call.arguments?.trim() || '{}';
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { args: {}, error: `Tool arguments for ${call.name} must be a JSON object.` };
    }
    return { args: parsed };
  } catch (error) {
    return {
      args: {},
      error: `Invalid JSON arguments for ${call.name}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function truncateMessageForModel(message: ChatMessage): ChatMessage {
  const limits: Record<ChatMessage['role'], number> = {
    user: 12_000,
    assistant: 24_000,
    tool: 14_000,
  };
  return {
    ...message,
    content: truncate(message.content, limits[message.role]),
  };
}

/**
 * Trim conversation history to a character budget and repair tool pairing so
 * that every tool_result has a matching tool_call in the sent context.
 */
export function prepareMessagesForModel(
  messages: ChatMessage[],
  config: NeroConfig,
  systemChars: number,
): ChatMessage[] {
  const budget = Math.max(20_000, config.contextWindow * 3.5 * 0.7 - systemChars);
  const selected: ChatMessage[] = [];
  let used = 0;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const original = messages[index];
    if (!original) continue;
    const message = truncateMessageForModel(original);
    if (used + message.content.length > budget && selected.length > 0) continue;
    selected.push(message);
    used += message.content.length;
  }
  selected.reverse();

  const resultIds = new Set(
    selected.filter((message) => message.role === 'tool' && message.toolCallId).map((message) => message.toolCallId as string),
  );

  const normalized: ChatMessage[] = [];
  for (const message of selected) {
    if (message.role === 'assistant') {
      const calls = (message.toolCalls ?? []).filter((call) => resultIds.has(call.id));
      if (!message.content.trim() && calls.length === 0) continue;
      normalized.push({ ...message, toolCalls: calls.length ? calls : undefined });
    } else {
      normalized.push(message);
    }
  }

  // Drop orphan tool results and leading tool messages.
  const allowedToolIds = new Set<string>();
  const repaired: ChatMessage[] = [];
  for (const message of normalized) {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      for (const call of message.toolCalls) allowedToolIds.add(call.id);
      repaired.push(message);
    } else if (message.role === 'tool') {
      if (message.toolCallId && allowedToolIds.has(message.toolCallId)) repaired.push(message);
    } else {
      repaired.push(message);
    }
  }

  while (repaired[0]?.role === 'tool' || repaired[0]?.role === 'assistant') {
    if (repaired[0]?.role === 'tool') {
      repaired.shift();
      continue;
    }
    // A leading assistant turn without visible context is dropped.
    repaired.shift();
  }

  if (repaired.length === 0) {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user');
    if (lastUser) repaired.push(truncateMessageForModel(lastUser));
  }

  return repaired;
}

export class Agent {
  private readonly deps: AgentDependencies;
  private readonly session: Session;
  private readonly provider: LLMProvider;
  private readonly mode: Mode;
  private readonly source: SourceInfo;
  private readonly signal: AbortSignal;
  private readonly approve: ApprovalHandler;
  private readonly learn: boolean;
  private readonly isScheduled: boolean;

  private usage: AgentUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, steps: 0 };
  private toolCount = 0;
  private finalText = '';
  private messages: ChatMessage[] = [];
  private system = '';

  constructor(options: AgentOptions) {
    this.deps = options.deps;
    this.session = options.session;
    this.provider = options.provider;
    this.mode = options.mode;
    this.source = options.source;
    this.signal = options.signal;
    this.approve = options.approve;
    this.learn = options.learn ?? true;
    this.isScheduled = options.isScheduled ?? false;
  }

  async *run(input: string): AsyncGenerator<AgentEvent> {
    const prompt = input.trim();
    if (!prompt) {
      yield { type: 'error', message: 'Message cannot be empty.' };
      return;
    }

    const { config, sessionStore, logger } = this.deps;
    const newSession = sessionStore.get(this.session.id);
    if (!newSession) {
      yield { type: 'error', message: `Session not found: ${this.session.id}` };
      return;
    }

    if (newSession.mode !== this.mode) {
      sessionStore.update(newSession.id, { mode: this.mode });
    }

    let title = newSession.title;
    if (!title || title === 'New conversation') {
      title = titleFromPrompt(prompt);
      sessionStore.update(newSession.id, { title });
      yield { type: 'title', title };
    }

    yield {
      type: 'session',
      sessionId: newSession.id,
      title,
      mode: this.mode,
      provider: this.provider.id,
      model: this.provider.model,
    };

    const userMessage: ChatMessage = { role: 'user', content: prompt };
    sessionStore.appendMessage(newSession.id, userMessage);

    const [memories, skills, projectInstructions] = await Promise.all([
      this.deps.memory.contextFor(prompt).catch((error: unknown) => {
        logger.debug('Memory retrieval failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return '';
      }),
      this.deps.skills.injectForPrompt(prompt).catch((error: unknown) => {
        logger.debug('Skill retrieval failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return '';
      }),
      readProjectInstructions(this.session.workspace),
    ]);

    const toolNames = this.deps.tools.list().map((tool) => tool.name);
    this.system = buildSystemPrompt({
      mode: this.mode,
      workspace: this.session.workspace,
      model: `${this.provider.id}/${this.provider.model}`,
      source: this.source,
      timezone: config.scheduler.timezone,
      userModel: this.deps.userModel.renderForPrompt(),
      memories,
      skills,
      projectInstructions,
      toolNames,
      isScheduled: this.isScheduled,
    });

    const history = sessionStore.getMessages(newSession.id, 400).map((message) => this.toChatMessage(message));
    this.messages = history;

    let successful = false;
    try {
      for (let step = 1; step <= config.maxSteps; step += 1) {
        ensureNotAborted(this.signal);
        this.usage.steps = step;
        const prepared = prepareMessagesForModel(this.messages, config, this.system.length);

        const turn = yield* this.streamTurn(prepared);
        if (this.signal.aborted) {
          const error = new Error('Request cancelled.');
          error.name = 'AbortError';
          throw error;
        }

        this.usage.promptTokens += turn.promptTokens;
        this.usage.completionTokens += turn.completionTokens;

        const assistant: ChatMessage = {
          role: 'assistant',
          content: turn.text,
          reasoning: turn.reasoning || undefined,
          toolCalls: turn.toolCalls.length ? turn.toolCalls : undefined,
        };
        if (turn.text.trim() || turn.toolCalls.length || turn.reasoning.trim()) {
          sessionStore.appendMessage(newSession.id, assistant);
        }
        this.messages.push(assistant);

        if (turn.toolCalls.length === 0) {
          this.finalText = turn.text.trim();
          successful = true;
          if (!this.finalText) {
            yield { type: 'notice', message: 'The model returned an empty response.' };
          }
          break;
        }

        for (const call of turn.toolCalls) {
          ensureNotAborted(this.signal);
          const parsed = parseToolArguments(call);
          yield {
            type: 'tool-start',
            id: call.id,
            name: call.name,
            args: parsed.error ? { _raw: call.arguments } : parsed.args,
          };

          const startedAt = Date.now();
          let content: string;
          let isError = false;

          if (parsed.error) {
            content = parsed.error;
            isError = true;
          } else {
            const context: ToolContext = {
              workspace: this.session.workspace,
              mode: this.mode,
              sessionId: newSession.id,
              source: this.source,
              signal: this.signal,
              approve: this.approve,
              memory: this.deps.memory,
              userModel: this.deps.userModel,
              skills: this.deps.skills,
              schedules: this.deps.schedules,
              logger,
            };
            const result = await this.deps.tools.execute(call.name, parsed.args, context);
            content = result.content;
            isError = result.isError;
          }

          this.toolCount += 1;
          const duration = Date.now() - startedAt;
          const toolMessage: ChatMessage = {
            role: 'tool',
            content,
            toolCallId: call.id,
            name: call.name,
          };
          sessionStore.appendMessage(newSession.id, toolMessage);
          this.messages.push(toolMessage);
          yield {
            type: 'tool-result',
            id: call.id,
            name: call.name,
            content,
            isError,
            durationMs: duration,
          };

          if (this.signal.aborted) {
            const error = new Error('Request cancelled.');
            error.name = 'AbortError';
            throw error;
          }
        }

        if (step === config.maxSteps) {
          yield {
            type: 'notice',
            message: `Stopped after ${config.maxSteps} tool steps. Ask Nero to continue if the task is incomplete.`,
          };
        }
      }

      this.usage.totalTokens = this.usage.promptTokens + this.usage.completionTokens;
      yield { type: 'usage', usage: this.usage };

      if (successful && this.learn && !this.isScheduled) {
        try {
          this.deps.onRunComplete?.({
            sessionId: newSession.id,
            mode: this.mode,
            toolCount: this.toolCount,
            successful: true,
            userInput: prompt,
            assistantText: this.finalText,
          });
        } catch (error) {
          logger.warn('Run completion hook failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      yield {
        type: 'done',
        sessionId: newSession.id,
        content: this.finalText,
        usage: this.usage,
        stopReason: successful ? 'complete' : 'step_limit',
      };
    } catch (error) {
      const aborted =
        this.signal.aborted || (error instanceof Error && (error.name === 'AbortError' || /abort|cancel/i.test(error.message)));
      const message = aborted
        ? 'Cancelled.'
        : error instanceof Error
          ? error.message
          : String(error);
      logger.error('Agent run failed', {
        sessionId: newSession.id,
        error: message,
        cancelled: aborted,
      });
      yield { type: 'error', message, sessionId: newSession.id };
    }
  }

  private toChatMessage(message: StoredMessage): ChatMessage {
    return {
      role: message.role,
      content: message.content,
      toolCalls: message.toolCalls,
      toolCallId: message.toolCallId,
      name: message.name,
    };
  }

  private async *streamTurn(messages: ChatMessage[]): AsyncGenerator<AgentEvent, ChatTurnResult> {
    let text = '';
    let reasoning = '';
    let stopReason = 'stop';
    let promptTokens = 0;
    let completionTokens = 0;
    const toolCalls: ToolCall[] = [];

    try {
      for await (const delta of this.provider.stream({
        system: this.system,
        messages,
        tools: this.deps.tools.definitions(),
        temperature: this.deps.config.temperature,
        maxTokens: this.deps.config.maxTokens,
        signal: this.signal,
      })) {
        switch (delta.type) {
          case 'text':
            text += delta.text;
            yield { type: 'text-delta', text: delta.text };
            break;
          case 'reasoning':
            reasoning += delta.text;
            yield { type: 'reasoning-delta', text: delta.text };
            break;
          case 'tool_call':
            toolCalls.push(delta.toolCall);
            break;
          case 'usage':
            promptTokens += delta.usage.promptTokens;
            completionTokens += delta.usage.completionTokens;
            break;
          case 'done':
            stopReason = delta.stopReason;
            break;
        }
      }
    } catch (error) {
      if (text.trim()) {
        // Preserve a partial response for transcript continuity.
        this.deps.sessionStore.appendMessage(this.session.id, {
          role: 'assistant',
          content: text,
          toolCalls: undefined,
          reasoning: reasoning || undefined,
        });
      }
      throw error;
    }

    return { text, reasoning, toolCalls, stopReason, promptTokens, completionTokens };
  }
}

/** Exposed for tests: rough prompt size estimate. */
export function estimatePromptTokens(system: string, messages: ChatMessage[]): number {
  return estimateTokens(system) + messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
}
