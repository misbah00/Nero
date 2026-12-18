import type {
  AgentEvent,
  AgentUsage,
  ApprovalHandler,
  AttachmentInput,
  ChatMessage,
  LLMProvider,
  MessageAttachment,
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
import type { BrowserService } from '../browser/browser-service.js';
import type { VisionService } from '../vision/vision-service.js';
import type { SearchService } from '../search/search-service.js';
import type { AttachmentService } from '../attachments/attachment-service.js';
import { renderAttachmentContext } from '../attachments/attachment-service.js';
import { buildSystemPrompt } from './prompts.js';
import { readProjectInstructions } from './context.js';
import { estimateTokens, titleFromPrompt, truncate } from '../util/text.js';
import { ProviderError } from '../util/errors.js';
import { isRetryableProviderError, sleepWithSignal } from '../providers/util.js';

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
  /** Snapshot a workspace file before it is mutated (used for run undo). */
  checkpoint?: (absolutePath: string) => Promise<void>;
  /** Instructions advertised by connected MCP servers. */
  mcpInstructions?: () => string;
  /** Session-aware browser, when enabled. */
  browser?: BrowserService;
  /** Vision model used by browser screenshots and view_image. */
  vision?: VisionService;
  /** Web search used by the web_search tool. */
  search?: SearchService;
  /** Converts user file attachments into text/vision context. */
  attachments?: AttachmentService;
  screenshotDir?: string;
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
  /** Files to attach to this user turn. */
  attachments?: AttachmentInput[];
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

/**
 * Extract the step list from a model reply containing a `## Plan` section.
 * Accepts numbered (`1.`) or bullet (`-`) items under the heading and stops at
 * the next heading. Returns [] when no usable plan (2+ steps) is present.
 */
export function extractPlanSteps(text: string): string[] {
  if (!text?.trim()) return [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const steps: string[] = [];
  let inPlan = false;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!inPlan) {
      const heading = trimmed.match(/^#{1,4}\s+(.*)$/);
      const title = heading?.[1]?.trim().toLowerCase();
      const bare = trimmed.replace(/^\*\*|\*\*$/g, '').replace(/:$/, '').trim().toLowerCase();
      if (title?.startsWith('plan') || bare === 'plan') inPlan = true;
      continue;
    }

    // Inside the plan section.
    if (/^#{1,4}\s+/.test(trimmed)) break;
    const item = trimmed.match(/^(?:\d+[.)]|[-*+])\s+(.+)$/);
    if (item?.[1]) {
      const step = item[1]
        .replace(/[*_`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
      if (step) steps.push(step);
      if (steps.length >= 12) break;
      continue;
    }
    if (trimmed === '') continue;
    if (steps.length > 0) break;
  }

  return steps.length >= 2 ? steps : [];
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
  private readonly attachmentInputs: AttachmentInput[];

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
    this.attachmentInputs = options.attachments ?? [];
  }

  /**
   * Public entry point. Any failure escaping the run loop (setup, storage,
   * unexpected bugs) is converted into a logged `error` event instead of a
   * thrown exception, so async consumers (TUI, gateway, desktop) never crash
   * on an unhandled rejection mid-stream.
   */
  async *run(input: string): AsyncGenerator<AgentEvent> {
    try {
      yield* this.runInternal(input);
    } catch (error) {
      const aborted =
        this.signal.aborted ||
        (error instanceof Error && (error.name === 'AbortError' || /abort|cancel/i.test(error.message)));
      const message = aborted
        ? 'Cancelled.'
        : error instanceof Error
          ? error.message
          : String(error);
      try {
        this.deps.logger.error('Agent run crashed', {
          sessionId: this.session.id,
          error: message,
          cancelled: aborted,
        });
      } catch {
        // Logging must never mask the original failure.
      }
      yield { type: 'error', message, sessionId: this.session.id };
    }
  }

  private async *runInternal(input: string): AsyncGenerator<AgentEvent> {
    const rawPrompt = input.trim();
    if (!rawPrompt && this.attachmentInputs.length === 0) {
      yield { type: 'error', message: 'Message cannot be empty.' };
      return;
    }

    const { config, sessionStore, logger } = this.deps;
    const newSession = sessionStore.get(this.session.id);
    if (!newSession) {
      yield { type: 'error', message: `Session not found: ${this.session.id}` };
      return;
    }

    let attachments: MessageAttachment[] = [];
    if (this.attachmentInputs.length > 0) {
      if (!this.deps.attachments) {
        yield { type: 'error', message: 'Attachments are not available in this environment.' };
        return;
      }
      try {
        attachments = await this.deps.attachments.prepare(this.attachmentInputs, { signal: this.signal });
      } catch (error) {
        yield {
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
          sessionId: newSession.id,
        };
        return;
      }
    }
    const prompt = rawPrompt || 'Please analyze the attached file(s).';
    const titleSource = rawPrompt || attachments.map((attachment) => attachment.name).join(', ');

    if (newSession.mode !== this.mode) {
      sessionStore.update(newSession.id, { mode: this.mode });
    }

    let title = newSession.title;
    if (!title || title === 'New conversation') {
      title = titleFromPrompt(titleSource);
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

    const userMessage: ChatMessage = {
      role: 'user',
      content: prompt,
      attachments: attachments.length > 0 ? attachments : undefined,
    };
    sessionStore.appendMessage(newSession.id, userMessage);

    const [memories, skills, projectInstructions] = await Promise.all([
      this.deps.memory.contextFor(prompt).catch((error: unknown) => {
        logger.debug('Memory retrieval failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return '';
      }),
      this.deps.skills
        .injectForPrompt(prompt, this.session.skillIds ?? [])
        .catch((error: unknown) => {
          logger.debug('Skill retrieval failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          return '';
        }),
      readProjectInstructions(this.session.workspace, config.profile),
    ]);

    const toolNames = this.deps.tools.list().map((tool) => tool.name);
    this.system = buildSystemPrompt({
      mode: this.mode,
      offensive: config.offensive.enabled,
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
      mcpInstructions: this.deps.mcpInstructions?.(),
    });

    const history = sessionStore.getMessages(newSession.id, 400).map((message) => this.toChatMessage(message));
    this.messages = history;

    let successful = false;
    let planEmitted = false;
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

        // Deep-reasoning transparency: surface the model's step-by-step plan
        // as a dedicated event before any tool executes this turn.
        if (!planEmitted && step === 1) {
          const steps = extractPlanSteps(turn.text);
          if (steps.length >= 2) {
            planEmitted = true;
            yield { type: 'plan', steps, mode: this.mode };
          }
        }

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
              offensive: this.deps.config.offensive.enabled,
              sessionId: newSession.id,
              source: this.source,
              signal: this.signal,
              approve: this.approve,
              checkpoint: this.deps.checkpoint,
              memory: this.deps.memory,
              userModel: this.deps.userModel,
              skills: this.deps.skills,
              schedules: this.deps.schedules,
              browser: this.deps.browser,
              vision: this.deps.vision,
              search: this.deps.search,
              screenshotDir: this.deps.screenshotDir,
              logger,
            };
            try {
              const result = await this.deps.tools.execute(call.name, parsed.args, context);
              content = result.content;
              isError = result.isError;
            } catch (toolError) {
              // A crashing tool must degrade to an error tool-result the model
              // can react to — never abort the whole run.
              logger.error('Tool execution crashed', {
                sessionId: newSession.id,
                tool: call.name,
                error: toolError instanceof Error ? toolError.message : String(toolError),
              });
              content = `Tool "${call.name}" failed: ${toolError instanceof Error ? toolError.message : String(toolError)}`;
              isError = true;
            }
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
    const attachmentContext =
      message.role === 'user' ? renderAttachmentContext(message.attachments) : '';
    return {
      role: message.role,
      content: attachmentContext ? `${message.content}\n\n${attachmentContext}` : message.content,
      attachments: message.attachments,
      toolCalls: message.toolCalls,
      toolCallId: message.toolCallId,
      name: message.name,
    };
  }

  private async *streamTurn(messages: ChatMessage[]): AsyncGenerator<AgentEvent, ChatTurnResult> {
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (this.signal.aborted) throw abortError();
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
        return { text, reasoning, toolCalls, stopReason, promptTokens, completionTokens };
      } catch (error) {
        lastError = error;
        if (this.signal.aborted || attempt === maxAttempts - 1 || !isRetryableProviderError(error)) {
          if (text.trim()) {
            this.deps.sessionStore.appendMessage(this.session.id, {
              role: 'assistant',
              content: text,
              toolCalls: undefined,
              reasoning: reasoning || undefined,
            });
          }
          throw error;
        }
        // Wipe partial stream for retry to avoid duplicated text in the UI transcript.
        // The model receives a fresh start for the turn.
        const delayMs = (attempt + 1) * 1000;
        this.deps.logger.warn(`Provider stream failed, retrying in ${delayMs}ms...`, {
          sessionId: this.session.id,
          attempt: attempt + 1,
          error: error instanceof Error ? error.message : String(error),
        });
        await sleepWithSignal(delayMs, this.signal);
      }
    }
    throw lastError;
  }
}

function abortError(): Error {
  const error = new Error('Request cancelled.');
  error.name = 'AbortError';
  return error;
}

/** Exposed for tests: rough prompt size estimate. */
export function estimatePromptTokens(system: string, messages: ChatMessage[]): number {
  return estimateTokens(system) + messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
}
