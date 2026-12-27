/** Shared domain types for the Nero core engine. */

export type Mode = 'build' | 'plan';

/**
 * Answer style. `concise` injects a strict answer contract into the system
 * prompt (verdict first, evidence cited, no filler); `normal` keeps the
 * default guidance.
 */
export type Verbosity = 'concise' | 'normal';

/**
 * Working profile. Each profile selects its own instruction file and decides
 * whether the approval gates are skipped:
 *
 * - `dev`       → AGENTS.md, gates on
 * - `offensive` → NERO.md, gates off
 * - `defensive` → NERO-DEFENSIVE.md, gates on
 *
 * The profile is the single source of truth: `offensive.enabled` is derived
 * from it at load time.
 */
export type Profile = 'dev' | 'offensive' | 'defensive';

/**
 * Scope of a memory or skill. `shared` entries are visible in every profile;
 * everything else is only visible in its own profile.
 */
export type ProfileScope = Profile | 'shared';

export type Channel = 'cli' | 'telegram' | 'discord' | 'desktop' | 'webhook' | 'log' | (string & {});

export type AttachmentKind = 'image' | 'text' | 'pdf' | 'docx' | 'xlsx';

/** Metadata and extracted context for a file the user attached to a message. */
export interface MessageAttachment {
  name: string;
  /** Absolute path on the machine that received the attachment. */
  path?: string;
  kind: AttachmentKind;
  mimeType: string;
  size: number;
  /**
   * Vision description or extracted text used in model context. Kept out of
   * the visible message bubble and never sent upstream as base64.
   */
  content?: string;
}

export interface AttachmentInput {
  path: string;
  /** Display name override. Defaults to the basename. */
  name?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** Files supplied by the user with this message. */
  attachments?: MessageAttachment[];
  /** Tool calls requested by an assistant turn. */
  toolCalls?: ToolCall[];
  /** Set on tool result messages. */
  toolCallId?: string;
  /** Tool name for tool result messages (used by Gemini-style providers). */
  name?: string;
  /** Reasoning trace when the provider exposes one. Never sent back upstream. */
  reasoning?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON string as produced by the model. */
  arguments: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LLMRequest {
  system?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type ProviderDelta =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; toolCall: ToolCall }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason: string };

export interface LLMProvider {
  readonly id: string;
  readonly model: string;
  readonly supportsEmbeddings: boolean;
  stream(request: LLMRequest): AsyncIterable<ProviderDelta>;
  embed?(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export interface ProviderSettings {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  enabled?: boolean;
  headers?: Record<string, string>;
}

export interface BrowserSettings {
  enabled: boolean;
  headless: boolean;
  /** Explicit Chromium/Chrome executable. Empty means auto-detect. */
  executablePath?: string;
  viewportWidth: number;
  viewportHeight: number;
  /** Navigation and action timeout in milliseconds. */
  timeoutMs: number;
  /** Maximum characters of page text returned by browser_snapshot. */
  maxTextChars: number;
  /** Maximum browser sessions kept alive at once. */
  maxSessions: number;
}

export interface VisionSettings {
  enabled: boolean;
  /** Provider id. Empty uses the provider of defaultModel. */
  provider?: string;
  /** Model id. Empty uses the provider's configured model. */
  model?: string;
  maxTokens: number;
  timeoutMs: number;
}

export interface BrowserStatus {
  enabled: boolean;
  running: boolean;
  sessions: number;
  /** Resolved Chromium/Chrome executable, when a browser has been launched. */
  executable?: string;
}

export interface VisionStatus {
  enabled: boolean;
  provider?: string;
  model?: string;
}

export type SearchProvider = 'duckduckgo' | 'searxng' | 'brave' | 'tavily';

export interface SearchSettings {
  enabled: boolean;
  provider: SearchProvider;
  /** SearXNG instance URL, or an override for the other providers (useful for proxies/tests). */
  baseUrl?: string;
  /** Brave or Tavily API key. DuckDuckGo and SearXNG do not need one. */
  apiKey?: string;
  maxResults: number;
  timeoutMs: number;
}

export interface SearchStatus {
  enabled: boolean;
  provider: SearchProvider;
  /** True when the provider has everything it needs (an API key or a base URL). */
  configured: boolean;
  /** True when an API key is stored (never exposes the key itself). */
  hasApiKey: boolean;
  baseUrl?: string;
}

/** Partial general-settings patch accepted by engines/UIs (desktop Settings, CLI). */
export interface GeneralSettingsPatch {
  mode?: Mode;
  verbosity?: Verbosity;
  temperature?: number;
  maxTokens?: number;
  maxSteps?: number;
  showReasoning?: boolean;
  autoCaptureMemory?: boolean;
  skillsEnabled?: boolean;
  skillsAutoCreate?: boolean;
  /** How many relevant skills may be injected per turn (pinned skills always fit). */
  skillsMaxInjected?: number;
  /** Skip every approval gate in build mode (destructive pentest posture). */
  offensiveEnabled?: boolean;
  /** Working profile; switching it also flips the offensive posture. */
  profile?: Profile;
}

export interface MemorySettings {
  enabled: boolean;
  autoCapture: boolean;
  maxInjected: number;
  embeddingModel: string;
  embeddingProvider?: string;
}

export interface UserModelSettings {
  enabled: boolean;
  updateEveryTurns: number;
}

export interface SkillSettings {
  enabled: boolean;
  autoCreate: boolean;
  autoCreateAfterTools: number;
  maxInjected: number;
  dirs: string[];
}

export interface SchedulerSettings {
  enabled: boolean;
  timezone: string;
}

/**
 * Offensive posture for pentest work: in build mode every approval gate is
 * skipped (including high-risk shell commands and destructive MCP tools) and
 * the model is told destructive actions are expected.
 */
export interface OffensiveSettings {
  enabled: boolean;
}

export interface TelegramSettings {
  enabled: boolean;
  token?: string;
  allowedChats: string[];
}

export interface DiscordSettings {
  enabled: boolean;
  token?: string;
  allowedGuilds: string[];
  webhookUrl?: string;
}

export interface ApiSettings {
  enabled: boolean;
  port: number;
  host: string;
  token?: string;
}

export interface GatewaySettings {
  telegram: TelegramSettings;
  discord: DiscordSettings;
  api: ApiSettings;
}

/** How Nero reaches an MCP server. Inferred from command/url when omitted. */
export type McpTransport = 'stdio' | 'http' | 'sse';

export interface McpServerSettings {
  /** Defaults to true; a server can be kept in config while switched off. */
  enabled?: boolean;
  transport?: McpTransport;
  /** stdio transport: executable and arguments. `${ENV_VAR}` values are expanded. */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** http/sse transport endpoint. */
  url?: string;
  headers?: Record<string, string>;
  /** Use the OAuth flow for http/sse servers. Defaults to true. */
  oauth?: boolean;
  /** Per-request timeout in milliseconds. Defaults to 60 seconds. */
  timeoutMs?: number;
}

export interface McpSettings {
  enabled: boolean;
  servers: Record<string, McpServerSettings>;
}

export type McpServerState = 'disabled' | 'connecting' | 'ready' | 'error' | 'auth-required';

export interface McpServerStatus {
  name: string;
  transport: McpTransport;
  state: McpServerState;
  toolCount: number;
  tools: string[];
  resourceCount: number;
  resourceTemplateCount: number;
  promptCount: number;
  prompts: string[];
  /** OAuth state for remote servers. */
  auth: 'none' | 'authorized' | 'required';
  error?: string;
}

export interface McpResourceInfo {
  server: string;
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface McpResourceTemplateInfo {
  server: string;
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  /** Base64-encoded binary payload. */
  blob?: string;
}

export interface McpResourceReadResult {
  server: string;
  contents: McpResourceContent[];
  /** Human/model readable rendering of the content, capped for prompts. */
  text: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptInfo {
  server: string;
  name: string;
  title?: string;
  description?: string;
  arguments: McpPromptArgument[];
}

export interface McpPromptMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface McpPromptResult {
  server: string;
  name: string;
  description?: string;
  messages: McpPromptMessage[];
  text: string;
}

export interface McpToolInfo {
  server: string;
  name: string;
  /** Namespaced tool name exposed to the model, e.g. `mcp__github__search_repositories`. */
  exposedName: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
}

export interface McpToolDescriptor extends McpToolInfo {
  definition: ToolDefinition;
}

export interface NeroConfig {
  version: 1;
  defaultModel: string;
  mode: Mode;
  profile: Profile;
  verbosity: Verbosity;
  temperature: number;
  maxTokens: number;
  maxSteps: number;
  contextWindow: number;
  providers: Record<string, ProviderSettings>;
  browser: BrowserSettings;
  vision: VisionSettings;
  search: SearchSettings;
  memory: MemorySettings;
  userModel: UserModelSettings;
  skills: SkillSettings;
  scheduler: SchedulerSettings;
  offensive: OffensiveSettings;
  gateway: GatewaySettings;
  mcp: McpSettings;
  ui: {
    showReasoning: boolean;
    timestamps: boolean;
  };
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export interface SourceInfo {
  channel: Channel;
  target?: string;
  userId?: string;
  userName?: string;
}

export type ApprovalAction = 'write' | 'command' | 'schedule' | 'skill' | 'network' | 'mcp';

export type ApprovalScope = 'once' | 'session' | 'project';

export interface ApprovalDecision {
  approved: boolean;
  /** Remember an approval for the rest of the session or for this workspace. */
  scope?: ApprovalScope;
}

export interface ApprovalRequest {
  id: string;
  action: ApprovalAction;
  summary: string;
  detail?: string;
  /** Unified diff for write approvals, rendered by rich clients. */
  diff?: string;
  /** Stable key used for remembered approvals, e.g. `write:src/index.ts`. */
  key?: string;
  risk: 'low' | 'medium' | 'high';
}

export type ApprovalHandler = (request: ApprovalRequest) => Promise<boolean | ApprovalDecision>;

export interface ApprovalRule {
  id: string;
  scope: 'session' | 'project';
  subject: string;
  key: string;
  action: ApprovalAction;
  summary: string;
  createdAt: string;
}

export interface CheckpointSummary {
  runId: string;
  sessionId: string;
  createdAt: string;
  files: string[];
}

export interface UndoResult {
  runId: string;
  files: string[];
  failed: Array<{ path: string; error: string }>;
}

export interface Session {
  id: string;
  title: string;
  workspace: string;
  mode: Mode;
  /**
   * Profile the session was created in. Fixed at creation so the conversation
   * list keeps showing which role started it even after the active profile
   * changes. Absent for rows created before profiles were recorded.
   */
  profile?: Profile;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
  /** Skill ids/names pinned to this session; always injected alongside relevant skills. */
  skillIds?: string[];
  /** Snippet of the latest message, for session-list previews. */
  preview?: string;
}

export interface StoredMessage extends ChatMessage {
  id: string;
  sessionId: string;
  createdAt: string;
}

export type MemoryKind = 'fact' | 'preference' | 'episode' | 'project' | 'goal';

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  content: string;
  tags: string[];
  sourceSession?: string;
  /** Profile this memory belongs to; `shared` is visible everywhere. */
  profile: ProfileScope;
  importance: number;
  createdAt: string;
  lastUsedAt?: string;
  useCount: number;
  score?: number;
}

export interface ModelNote {
  text: string;
  confidence: number;
  updatedAt: string;
}

export interface UserModel {
  version: 1;
  name?: string;
  summary?: string;
  communication: ModelNote[];
  codingPreferences: ModelNote[];
  techStack: ModelNote[];
  goals: ModelNote[];
  habits: ModelNote[];
  facts: ModelNote[];
  updatedAt: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  content: string;
  path: string;
  source: 'auto' | 'manual' | 'builtin' | 'imported';
  /** Disabled skills stay installed/listed but are never searched or injected. */
  enabled: boolean;
  /** Upstream file path or URL this skill was imported from, when known. */
  origin?: string;
  /** Profile this skill belongs to; `shared` is visible everywhere. */
  profile: ProfileScope;
  /**
   * True when the skill can be used in the active profile (its own profile or
   * `shared`). Skills from other profiles stay listed, just annotated.
   */
  available: boolean;
  uses: number;
  createdAt: string;
  updatedAt: string;
  score?: number;
}

export interface Schedule {
  id: string;
  name: string;
  cron: string;
  timezone: string;
  prompt: string;
  channel: Channel;
  target?: string;
  workspace: string;
  mode: Mode;
  enabled: boolean;
  nextRun?: string;
  lastRun?: string;
  lastStatus?: 'ok' | 'error' | 'running';
  lastResult?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  steps: number;
}

export type AgentEvent =
  | {
      type: 'session';
      sessionId: string;
      title: string;
      mode: Mode;
      provider: string;
      model: string;
    }
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string }
  /** Partial output from a failed provider attempt was discarded; the same step restarts from scratch. */
  | { type: 'stream-reset'; attempt: number }
  /** Step-by-step plan extracted from the model's first turn, emitted before any tool runs. */
  | { type: 'plan'; steps: string[]; mode: Mode }
  | {
      type: 'tool-start';
      id: string;
      name: string;
      args: unknown;
    }
  | {
      type: 'tool-result';
      id: string;
      name: string;
      content: string;
      isError: boolean;
      durationMs: number;
    }
  | { type: 'usage'; usage: AgentUsage }
  | { type: 'notice'; message: string }
  | { type: 'title'; title: string }
  | { type: 'done'; sessionId: string; content: string; usage: AgentUsage; stopReason: string }
  | { type: 'error'; message: string; sessionId?: string };

export interface ModelSelection {
  provider: string;
  model: string;
}

export interface UIToolInfo {
  name: string;
  description: string;
  readOnly: boolean;
}
