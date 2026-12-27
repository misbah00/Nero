import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CronPattern } from 'croner';
import type {
  AgentEvent,
  ApprovalDecision,
  ApprovalHandler,
  ApprovalRule,
  AttachmentInput,
  BrowserSettings,
  BrowserStatus,
  CheckpointSummary,
  LLMProvider,
  McpPromptInfo,
  McpPromptResult,
  McpResourceInfo,
  McpResourceReadResult,
  McpResourceTemplateInfo,
  McpServerStatus,
  McpToolInfo,
  MemoryEntry,
  MemoryKind,
  Mode,
  ModelSelection,
  NeroConfig,
  Profile,
  ProfileScope,
  Schedule,
  SearchSettings,
  SearchStatus,
  Session,
  Skill,
  SourceInfo,
  StoredMessage,
  UndoResult,
  UserModel,
  VisionSettings,
  VisionStatus,
} from '../types.js';
import {
  browserSettingsSchema,
  loadConfig,
  persistConfigPatch,
  persistConfigSection,
  redactConfig,
  searchSettingsSchema,
  visionSettingsSchema,
  type LoadedConfig,
  LOCAL_PROVIDERS,
} from '../config/index.js';
import { createLogger, type Logger } from '../util/logger.js';
import { NeroDatabase } from '../storage/database.js';
import { SessionStore } from '../storage/sessions.js';
import { MemoryStore } from '../storage/memories.js';
import { UserModelStore } from '../storage/user-model.js';
import { SkillStore } from '../storage/skills.js';
import { ScheduleStore } from '../storage/schedules.js';
import { CheckpointStore } from '../storage/checkpoints.js';
import { ApprovalRuleStore } from '../storage/approval-rules.js';
import { CheckpointService } from '../checkpoints/checkpoint-service.js';
import { MemoryService } from '../memory/memory-service.js';
import { UserModelService } from '../memory/user-model-service.js';
import { LearningService } from '../memory/learning.js';
import { SkillsService, type ImportSkillsInput } from '../skills/skills-service.js';
import { Agent, type RunCompletion } from '../agent/agent.js';
import { ToolRegistry } from '../tools/index.js';
import { createBrowserTools, createVisionTools } from '../tools/browser-tools.js';
import { createSearchTools } from '../tools/search-tools.js';
import { McpListResourcesTool, McpReadResourceTool, McpTool } from '../tools/mcp-tools.js';
import { McpManager, type McpOAuthLoginRequest } from '../mcp/mcp-manager.js';
import { McpAuthStore, type McpOAuthLogin } from '../mcp/mcp-auth.js';
import { BrowserService } from '../browser/browser-service.js';
import { VisionService } from '../vision/vision-service.js';
import { SearchService } from '../search/search-service.js';
import { AttachmentService } from '../attachments/attachment-service.js';
import {
  createEmbeddingProvider,
  createProvider,
  listOpenAICompatibleModels,
  listOpenCodeFreeModels,
  parseModelSelection,
  formatModelSelection,
  PROVIDER_CATALOG,
  suggestedModels,
} from '../providers/index.js';
import {
  ConfiguredNotifier,
  parseScheduleFromText,
  type ParsedSchedule,
} from '../scheduler/natural-language.js';
import { nextRunFor, ScheduleRunner, type ScheduleNotifier, validateCron } from '../scheduler/runner.js';
import { resolveNeroPaths, type NeroPaths } from '../util/paths.js';
import { titleFromPrompt } from '../util/text.js';
import { newId } from '../util/ids.js';
import type { ScheduleToolApi } from '../tools/types.js';
import type { AgentUsage, GeneralSettingsPatch, ProviderSettings } from '../types.js';

export interface NeroEngineOptions {
  home?: string;
  workspace?: string;
  env?: NodeJS.ProcessEnv;
  loadEnvFiles?: boolean;
  logger?: Logger;
  loggerStderr?: boolean;
}

export interface ChatOptions {
  sessionId?: string;
  mode?: Mode;
  model?: string;
  source?: SourceInfo;
  signal?: AbortSignal;
  approve?: ApprovalHandler;
  learn?: boolean;
  isScheduled?: boolean;
  workspace?: string;
  title?: string;
  /** Files to attach to this turn (desktop, CLI run, API). */
  attachments?: AttachmentInput[];
}

export interface RunTextResult {
  sessionId: string;
  text: string;
  usage: AgentUsage;
}

export interface ProviderInfo {
  id: string;
  label: string;
  local: boolean;
  configured: boolean;
  suggestedModels: string[];
  model?: string;
}

export interface EngineStatus {
  version: string;
  home: string;
  workspace: string;
  model: string;
  mode: Mode;
  sessions: number;
  memories: number;
  skills: number;
  schedules: number;
  providers: ProviderInfo[];
  mcp: McpServerStatus[];
  browser: BrowserStatus;
  vision: VisionStatus;
  search: SearchStatus;
  paths: NeroPaths;
}

/**
 * Single source of truth for Nero's version: the @nero/core package.json.
 *
 * Must work in ESM (dist/engine/engine.js), CJS bundles produced by esbuild
 * (dist-electron/main.cjs), and inside Electron's app.asar. Avoid import.meta
 * because esbuild stubs it to `{}` in CJS output, and never throw at import
 * time so the desktop shell cannot be bricked by a missing package manifest.
 */
export const NERO_VERSION: string = (() => {
  const roots = [
    process.env.NERO_VERSION_FILE,
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, '../package.json') : undefined,
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, '../../package.json') : undefined,
    path.resolve(process.cwd(), 'packages/core/package.json'),
    path.resolve(process.cwd(), 'package.json'),
  ].filter((value): value is string => Boolean(value));
  for (const candidate of roots) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: string; version?: string };
      if (pkg.version && (!pkg.name || pkg.name === '@nero/core' || pkg.name === 'nero' || pkg.name === '@nero/desktop')) {
        return pkg.version;
      }
    } catch {
      // try next candidate
    }
  }
  return '0.0.0';
})();

function normalizeApproval(value: boolean | ApprovalDecision): ApprovalDecision {
  return typeof value === 'boolean' ? { approved: value, scope: 'once' } : { ...value, scope: value.scope ?? 'once' };
}

/**
 * Nero Core Engine. Owns storage, providers, tools, memory, learning and the
 * scheduler. Every surface (CLI, desktop, gateway) is a thin adapter over this.
 */
export class NeroEngine {
  readonly paths: NeroPaths;
  readonly config: NeroConfig;
  readonly logger: Logger;
  readonly sessions: SessionStore;
  readonly memory: MemoryService;
  readonly userModel: UserModelService;
  readonly skills: SkillsService;
  readonly schedulesStore: ScheduleStore;
  readonly tools: ToolRegistry;
  readonly approvalRules: ApprovalRuleStore;
  readonly checkpoints: CheckpointService;
  readonly mcp: McpManager;
  readonly browser: BrowserService;
  readonly vision: VisionService;
  readonly search: SearchService;
  readonly attachments: AttachmentService;

  private readonly db: NeroDatabase;
  private readonly learning: LearningService;
  private readonly providerCache = new Map<string, LLMProvider>();
  private readonly background = new Set<Promise<void>>();
  private readonly learningSessions = new Set<string>();
  private readonly mcpToolNames = new Set<string>();
  private readonly browserToolNames = new Set<string>();
  private readonly searchToolNames = new Set<string>();
  private scheduleRunner?: ScheduleRunner;
  private closed = false;

  private constructor(
    config: NeroConfig,
    paths: NeroPaths,
    logger: Logger,
    db: NeroDatabase,
    sessions: SessionStore,
    memory: MemoryService,
    userModel: UserModelService,
    skills: SkillsService,
    schedules: ScheduleStore,
    tools: ToolRegistry,
    learning: LearningService,
    approvalRules: ApprovalRuleStore,
    checkpoints: CheckpointService,
    mcp: McpManager,
    browser: BrowserService,
    vision: VisionService,
    search: SearchService,
    attachments: AttachmentService,
  ) {
    this.config = config;
    this.paths = paths;
    this.logger = logger;
    this.db = db;
    this.sessions = sessions;
    this.memory = memory;
    this.userModel = userModel;
    this.skills = skills;
    this.schedulesStore = schedules;
    this.tools = tools;
    this.learning = learning;
    this.approvalRules = approvalRules;
    this.checkpoints = checkpoints;
    this.mcp = mcp;
    this.browser = browser;
    this.vision = vision;
    this.search = search;
    this.attachments = attachments;
  }

  static async create(options: NeroEngineOptions = {}): Promise<NeroEngine> {
    const loaded: LoadedConfig = loadConfig({
      home: options.home,
      workspace: options.workspace,
      env: options.env,
      loadEnvFiles: options.loadEnvFiles,
    });
    const logger =
      options.logger ??
      createLogger({
        level: loaded.config.logLevel,
        file: path.join(loaded.paths.logsDir, 'nero.log'),
        stderr: options.loggerStderr ?? process.env.NERO_LOG_STDERR === '1',
      });
    for (const warning of loaded.warnings) logger.info(warning);

    const db = new NeroDatabase(loaded.paths.databaseFile);
    const sessions = new SessionStore(db);
    const memoryStore = new MemoryStore(db);
    const userModelStore = new UserModelStore(db, loaded.paths.userModelFile);
    const skillStore = new SkillStore(db);
    const scheduleStore = new ScheduleStore(db);
    const memory = new MemoryService(memoryStore, loaded.config.memory, logger);
    const userModel = new UserModelService(userModelStore);
    const skills = new SkillsService(
      skillStore,
      loaded.config.skills,
      loaded.paths.skillsDir,
      loaded.paths.workspace,
      logger,
    );
    // Memory and skills are scoped per profile: each profile sees its own
    // entries plus the shared pool.
    memory.setProfile(loaded.config.profile);
    skills.setProfile(loaded.config.profile);
    const tools = new ToolRegistry();
    const approvalRules = new ApprovalRuleStore(db);
    const checkpoints = new CheckpointService(
      new CheckpointStore(db),
      loaded.paths.checkpointsDir,
      loaded.paths.workspace,
    );
    const learning = new LearningService({
      memory,
      userModel,
      skills,
      config: loaded.config,
      logger,
    });
    const mcp = new McpManager(loaded.config.mcp, {
      workspace: loaded.paths.workspace,
      logger,
      env: loaded.env,
      authStore: new McpAuthStore(loaded.paths.mcpAuthFile, logger),
      clientName: 'nero',
      clientVersion: NERO_VERSION,
    });
    const browser = new BrowserService({
      config: loaded.config.browser,
      workspace: loaded.paths.workspace,
      screenshotDir: loaded.paths.screenshotsDir,
      logger,
    });
    const vision = new VisionService({ config: loaded.config, logger });
    const search = new SearchService({ config: loaded.config, logger });
    const attachments = new AttachmentService({ vision, logger });

    const engine = new NeroEngine(
      loaded.config,
      loaded.paths,
      logger,
      db,
      sessions,
      memory,
      userModel,
      skills,
      scheduleStore,
      tools,
      learning,
      approvalRules,
      checkpoints,
      mcp,
      browser,
      vision,
      search,
      attachments,
    );

    engine.configureEmbeddings();
    engine.syncBrowserTools();
    engine.syncSearchTools();
    mcp.onToolsChanged = (descriptors) => engine.syncMcpTools(descriptors);
    try {
      await skills.refresh();
    } catch (error) {
      logger.warn('Skill indexing failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await mcp.start();
    } catch (error) {
      logger.warn('MCP startup failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      engine.syncMcpTools();
    }

    logger.info('Nero engine ready', {
      home: loaded.paths.home,
      workspace: loaded.paths.workspace,
      model: loaded.config.defaultModel,
    });
    return engine;
  }

  private configureEmbeddings(): void {
    try {
      const selection = parseModelSelection(this.config);
      const embedder = createEmbeddingProvider(this.config, selection);
      if (!embedder?.embed) return;
      const embed = embedder.embed.bind(embedder);
      const fn = (texts: string[], signal?: AbortSignal) => embed(texts, signal);
      this.memory.setEmbedder(fn);
      this.skills.setEmbedder(fn);
      this.logger.debug('Semantic memory enabled', { provider: embedder.id, model: embedder.model });
    } catch (error) {
      this.logger.debug('Semantic memory unavailable; keyword retrieval will be used', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  get currentModel(): string {
    return this.config.defaultModel;
  }

  getProvider(model?: string): { provider: LLMProvider; selection: ModelSelection } {
    const selection = parseModelSelection(this.config, model);
    const key = formatModelSelection(selection);
    let provider = this.providerCache.get(key);
    if (!provider) {
      provider = createProvider(this.config, selection);
      this.providerCache.set(key, provider);
    }
    return { provider, selection };
  }

  listProviders(): ProviderInfo[] {
    const ids = new Set([
      ...PROVIDER_CATALOG.map((entry) => entry.id),
      ...Object.keys(this.config.providers),
    ]);
    return [...ids].map((id) => {
      const catalog = PROVIDER_CATALOG.find((entry) => entry.id === id);
      const settings = this.config.providers[id];
      const configured = Boolean(settings?.baseUrl) && (catalog?.local || Boolean(settings?.apiKey));
      return {
        id,
        label: catalog?.label ?? id,
        local: catalog?.local ?? false,
        configured,
        suggestedModels: catalog?.models ?? (settings?.model ? [settings.model] : []),
        model: settings?.model,
      };
    });
  }

  async setDefaultModel(raw: string): Promise<ModelSelection> {
    const selection = parseModelSelection(this.config, raw);
    // Validate credentials and provider connectivity configuration before persisting.
    createProvider(this.config, selection);
    this.config.defaultModel = formatModelSelection(selection);
    persistConfigPatch(this.paths, { defaultModel: this.config.defaultModel });
    this.configureEmbeddings();
    return selection;
  }

  setDefaultMode(mode: Mode): void {
    this.config.mode = mode;
    persistConfigPatch(this.paths, { mode });
  }

  updateGeneralSettings(patch: GeneralSettingsPatch): void {
    this.config.mode = patch.mode ?? this.config.mode;
    this.config.verbosity = patch.verbosity ?? this.config.verbosity;
    this.config.temperature = patch.temperature ?? this.config.temperature;
    this.config.maxTokens = patch.maxTokens ?? this.config.maxTokens;
    this.config.maxSteps = patch.maxSteps ?? this.config.maxSteps;
    this.config.ui.showReasoning = patch.showReasoning ?? this.config.ui.showReasoning;
    this.config.memory.autoCapture = patch.autoCaptureMemory ?? this.config.memory.autoCapture;
    this.config.skills.enabled = patch.skillsEnabled ?? this.config.skills.enabled;
    this.config.skills.autoCreate = patch.skillsAutoCreate ?? this.config.skills.autoCreate;
    if (patch.profile !== undefined) {
      this.config.profile = patch.profile;
      this.config.offensive.enabled = patch.profile === 'offensive';
      this.memory.setProfile(patch.profile);
      this.skills.setProfile(patch.profile);
    }
    if (patch.offensiveEnabled !== undefined) {
      this.config.offensive.enabled = patch.offensiveEnabled;
      this.config.profile = patch.offensiveEnabled ? 'offensive' : 'dev';
      this.memory.setProfile(this.config.profile);
      this.skills.setProfile(this.config.profile);
    }
    if (patch.skillsMaxInjected !== undefined) {
      this.config.skills.maxInjected = Math.min(Math.max(Math.round(patch.skillsMaxInjected), 0), 20);
    }
    const persisted: Record<string, unknown> = {};
    if (patch.mode !== undefined) persisted.mode = this.config.mode;
    if (patch.verbosity !== undefined) persisted.verbosity = this.config.verbosity;
    if (patch.temperature !== undefined) persisted.temperature = this.config.temperature;
    if (patch.maxTokens !== undefined) persisted.maxTokens = this.config.maxTokens;
    if (patch.maxSteps !== undefined) persisted.maxSteps = this.config.maxSteps;
    if (patch.showReasoning !== undefined) persisted.ui = { showReasoning: this.config.ui.showReasoning };
    if (patch.autoCaptureMemory !== undefined) persisted.memory = { autoCapture: this.config.memory.autoCapture };
    if (patch.offensiveEnabled !== undefined || patch.profile !== undefined) {
      persisted.offensive = { enabled: this.config.offensive.enabled };
      persisted.profile = this.config.profile;
    }
    if (
      patch.skillsEnabled !== undefined ||
      patch.skillsAutoCreate !== undefined ||
      patch.skillsMaxInjected !== undefined
    ) {
      persisted.skills = {
        ...(persisted.skills as Record<string, unknown> | undefined),
        enabled: this.config.skills.enabled,
        autoCreate: this.config.skills.autoCreate,
        maxInjected: this.config.skills.maxInjected,
      };
    }
    if (Object.keys(persisted).length > 0) persistConfigPatch(this.paths, persisted);
  }

  updateProviderSettings(id: string, settings: ProviderSettings): void {
    const existing = this.config.providers[id] ?? {};
    this.config.providers[id] = { ...existing, ...settings };
    persistConfigPatch(this.paths, { providers: { [id]: this.config.providers[id] } });
    this.providerCache.delete(id);
    this.configureEmbeddings();
  }

  /** Persist browser settings and add/remove browser tools immediately. */
  updateBrowserSettings(patch: Partial<BrowserSettings>): BrowserStatus {
    let parsed: BrowserSettings;
    try {
      parsed = browserSettingsSchema.parse({ ...this.config.browser, ...patch });
    } catch (error) {
      throw new Error(
        `Invalid browser settings: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    Object.assign(this.config.browser, parsed);
    persistConfigSection(this.paths, 'browser', { ...this.config.browser });
    this.syncBrowserTools();
    if (!parsed.enabled) void this.browser.close();
    return this.browser.status();
  }

  /** Persist vision settings and add/remove the view_image tool immediately. */
  updateVisionSettings(patch: Partial<VisionSettings>): VisionStatus {
    let parsed: VisionSettings;
    try {
      parsed = visionSettingsSchema.parse({ ...this.config.vision, ...patch });
    } catch (error) {
      throw new Error(`Invalid vision settings: ${error instanceof Error ? error.message : String(error)}`);
    }
    Object.assign(this.config.vision, parsed);
    persistConfigSection(this.paths, 'vision', { ...this.config.vision });
    this.syncBrowserTools();
    return {
      enabled: parsed.enabled,
      provider: this.vision.providerInfo()?.provider,
      model: this.vision.providerInfo()?.model,
    };
  }

  /** Persist web search settings and add/remove the tool immediately. */
  updateSearchSettings(patch: Partial<SearchSettings>): SearchStatus {
    let parsed: SearchSettings;
    try {
      const next = { ...this.config.search, ...patch };
      if (patch.apiKey === undefined) next.apiKey = this.config.search.apiKey;
      parsed = searchSettingsSchema.parse(next);
    } catch (error) {
      throw new Error(`Invalid search settings: ${error instanceof Error ? error.message : String(error)}`);
    }
    Object.assign(this.config.search, parsed);
    persistConfigSection(this.paths, 'search', { ...this.config.search });
    this.syncSearchTools();
    return this.search.status();
  }

  /** Launch Chromium once to verify that the configured browser works. */
  async checkBrowser(): Promise<BrowserStatus> {
    await this.browser.probe();
    return this.browser.status();
  }

  /**
   * Fetch the live model list for a provider (e.g. 9Router combos/models from
   * GET /v1/models). Pass baseUrl/apiKey overrides to probe unsaved GUI drafts.
   * Anthropic/Google fall back to the built-in catalog.
   */
  async listProviderModels(
    id: string,
    overrides?: { baseUrl?: string; apiKey?: string },
  ): Promise<string[]> {
    const settings = this.config.providers[id];
    const baseUrl = overrides?.baseUrl?.trim() || settings?.baseUrl;
    if (!baseUrl) {
      throw new Error(`Provider "${id}" has no base URL configured.`);
    }
    if (id === 'anthropic' || id === 'google' || id === 'gemini') {
      return suggestedModels(id === 'gemini' ? 'google' : id);
    }
    const apiKey = overrides?.apiKey?.trim() || settings?.apiKey;
    if (id === 'opencode') {
      return listOpenCodeFreeModels(baseUrl, apiKey, settings?.headers ?? {});
    }
    return listOpenAICompatibleModels(baseUrl, apiKey, settings?.headers ?? {});
  }

  createSession(
    options: { title?: string; mode?: Mode; workspace?: string; id?: string; profile?: Profile } = {},
  ): Session {
    return this.sessions.create({
      title: options.title ?? 'New conversation',
      workspace: options.workspace ?? this.paths.workspace,
      mode: options.mode ?? this.config.mode,
      // Fixed at creation: the sidebar dot must keep the colour of the role
      // that started this conversation even after the active profile changes.
      profile: options.profile ?? this.config.profile,
      id: options.id,
    });
  }

  getSession(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  listSessions(options: { workspace?: string; limit?: number } = {}): Session[] {
    return this.sessions.list(options);
  }

  searchSessions(query: string, options: { workspace?: string; limit?: number } = {}): Session[] {
    return this.sessions.search(query, options);
  }

  getMessages(sessionId: string, limit = 400): StoredMessage[] {
    return this.sessions.getMessages(sessionId, limit);
  }

  setSessionMode(sessionId: string, mode: Mode): void {
    this.sessions.update(sessionId, { mode });
  }

  setSessionSkills(sessionId: string, skillIds: string[]): void {
    this.sessions.update(sessionId, { skillIds });
  }

  deleteSession(sessionId: string): void {
    void this.checkpoints.clearSession(sessionId);
    void this.browser.closeSession(sessionId);
    this.sessions.delete(sessionId);
  }

  getLastRun(sessionId: string): CheckpointSummary | undefined {
    return this.checkpoints.lastRun(sessionId);
  }

  undoLastRun(sessionId: string): Promise<UndoResult | undefined> {
    return this.checkpoints.undoLastRun(sessionId);
  }

  listApprovalRules(sessionId?: string, workspace?: string): ApprovalRule[] {
    const rules: ApprovalRule[] = [];
    if (sessionId) rules.push(...this.approvalRules.list({ scope: 'session', subject: sessionId }));
    if (workspace) rules.push(...this.approvalRules.list({ scope: 'project', subject: workspace }));
    return rules.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  clearApprovalRules(input: { id?: string; scope?: 'session' | 'project'; subject?: string }): number {
    return this.approvalRules.clear(input);
  }

  listMcpServers(): McpServerStatus[] {
    return this.mcp.statuses();
  }

  listMcpTools(): McpToolInfo[] {
    return this.mcp.tools().map(({ definition: _definition, ...info }) => info);
  }

  listMcpResources(server?: string): McpResourceInfo[] {
    return this.mcp.resources(server);
  }

  listMcpResourceTemplates(server?: string): McpResourceTemplateInfo[] {
    return this.mcp.resourceTemplates(server);
  }

  listMcpPrompts(server?: string): McpPromptInfo[] {
    return this.mcp.prompts(server);
  }

  readMcpResource(server: string, uri: string): Promise<McpResourceReadResult> {
    return this.mcp.readResource(server, uri);
  }

  getMcpPrompt(server: string, name: string, args: Record<string, string> = {}): Promise<McpPromptResult> {
    return this.mcp.getPrompt(server, name, args);
  }

  /** Begin an OAuth login for a remote MCP server. */
  createMcpLogin(serverName: string, options: McpOAuthLoginRequest = {}): McpOAuthLogin {
    return this.mcp.createOAuthLogin(serverName, options);
  }

  clearMcpAuth(serverName: string): boolean {
    return this.mcp.clearOAuth(serverName);
  }

  /** Re-read MCP settings from disk, reconnect every server and rebuild tool definitions. */
  async reloadMcp(): Promise<McpServerStatus[]> {
    const loaded = loadConfig({
      home: this.paths.home,
      workspace: this.paths.workspace,
      writeDefault: false,
    });
    this.config.mcp = loaded.config.mcp;
    const statuses = await this.mcp.reload(this.config.mcp, loaded.env);
    this.syncMcpTools();
    return statuses;
  }

  private syncMcpTools(descriptors = this.mcp.tools()): void {
    for (const name of this.mcpToolNames) this.tools.remove(name);
    this.mcpToolNames.clear();
    for (const descriptor of descriptors) {
      this.tools.set(new McpTool(descriptor, this.mcp));
      this.mcpToolNames.add(descriptor.exposedName);
    }
    if (this.mcp.statuses().some((server) => server.state === 'ready')) {
      for (const tool of [new McpListResourcesTool(this.mcp), new McpReadResourceTool(this.mcp)]) {
        this.tools.set(tool);
        this.mcpToolNames.add(tool.definition.name);
      }
    }
  }

  /** Add or remove browser/vision tools after settings change. */
  private syncBrowserTools(): void {
    for (const name of this.browserToolNames) this.tools.remove(name);
    this.browserToolNames.clear();
    const active = [
      ...(this.config.browser.enabled ? createBrowserTools() : []),
      ...(this.config.vision.enabled ? createVisionTools() : []),
    ];
    for (const tool of active) {
      this.tools.set(tool);
      this.browserToolNames.add(tool.definition.name);
    }
  }

  /** Add or remove the web_search tool after settings change. */
  private syncSearchTools(): void {
    for (const name of this.searchToolNames) this.tools.remove(name);
    this.searchToolNames.clear();
    if (!this.config.search.enabled) return;
    for (const tool of createSearchTools()) {
      this.tools.set(tool);
      this.searchToolNames.add(tool.definition.name);
    }
  }

  async *chat(input: string, options: ChatOptions = {}): AsyncGenerator<AgentEvent> {
    if (this.closed) {
      yield { type: 'error', message: 'Nero engine is closed.' };
      return;
    }

    let session = options.sessionId ? this.sessions.get(options.sessionId) : undefined;
    const workspace = options.workspace ?? session?.workspace ?? this.paths.workspace;
    const mode = options.mode ?? session?.mode ?? this.config.mode;
    if (!session) {
      session = this.createSession({
        title: options.title ?? titleFromPrompt(input),
        workspace,
        mode,
        id: options.sessionId,
      });
    } else if (session.workspace !== workspace) {
      this.sessions.update(session.id, { workspace });
      session = { ...session, workspace };
    }
    if (session.mode !== mode) {
      this.sessions.update(session.id, { mode });
    }

    let provider: LLMProvider;
    try {
      provider = this.getProvider(options.model).provider;
    } catch (error) {
      yield {
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
        sessionId: session.id,
      };
      return;
    }

    const source: SourceInfo = options.source ?? { channel: 'cli' };
    const runId = newId();
    const sessionId = session.id;
    const surfaceApprove: ApprovalHandler = options.approve ?? (async () => false);
    const approve = async (request: Parameters<ApprovalHandler>[0]): Promise<boolean> => {
      if (request.key) {
        if (this.approvalRules.match('session', sessionId, request.key)) return true;
        if (this.approvalRules.match('project', workspace, request.key)) return true;
      }
      const decision = normalizeApproval(await surfaceApprove(request));
      if (decision.approved && request.key && decision.scope && decision.scope !== 'once') {
        this.approvalRules.add({
          id: newId(),
          scope: decision.scope,
          subject: decision.scope === 'session' ? sessionId : workspace,
          key: request.key,
          action: request.action,
          summary: request.summary,
          createdAt: new Date().toISOString(),
        });
      }
      return decision.approved;
    };
    const agent = new Agent({
      deps: {
        config: this.config,
        sessionStore: this.sessions,
        tools: this.tools,
        memory: this.memory,
        userModel: this.userModel,
        skills: this.skills,
        schedules: this.scheduleToolApi(),
        logger: this.logger,
        onRunComplete: (completion) => this.handleRunComplete(completion),
        checkpoint: (absolutePath) => this.checkpoints.capture(sessionId, runId, absolutePath, workspace),
        mcpInstructions: () => this.mcp.instructions(),
        browser: this.config.browser.enabled ? this.browser : undefined,
        vision: this.config.vision.enabled ? this.vision : undefined,
        search: this.config.search.enabled ? this.search : undefined,
        attachments: this.attachments,
        screenshotDir: this.paths.screenshotsDir,
      },
      session,
      provider,
      mode,
      source,
      signal: options.signal ?? new AbortController().signal,
      approve,
      learn: options.learn ?? true,
      isScheduled: options.isScheduled ?? false,
      attachments: options.attachments,
    });

    yield* agent.run(input);
  }

  async runText(input: string, options: ChatOptions = {}): Promise<RunTextResult> {
    let text = '';
    let sessionId = options.sessionId ?? '';
    let usage: AgentUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, steps: 0 };
    for await (const event of this.chat(input, options)) {
      if (event.type === 'session') sessionId = event.sessionId;
      if (event.type === 'done') {
        text = event.content;
        sessionId = event.sessionId;
        usage = event.usage;
      }
      if (event.type === 'error') throw new Error(event.message);
    }
    return { sessionId, text, usage };
  }

  // ── Memory ──────────────────────────────────────────────────────────────

  async searchMemory(query: string, limit = 8, profile?: ProfileScope): Promise<MemoryEntry[]> {
    return this.memory.search(query, limit, profile);
  }

  async remember(
    content: string,
    options: { kind?: MemoryKind; tags?: string[]; sourceSession?: string; profile?: ProfileScope } = {},
  ): Promise<MemoryEntry> {
    return this.memory.remember({ content, ...options });
  }

  listMemories(options: { kind?: MemoryKind; limit?: number; profile?: ProfileScope } = {}): MemoryEntry[] {
    return this.memory.list(options);
  }

  /** Move a memory into another profile scope (or back to `shared`). */
  setMemoryProfile(id: string, profile: ProfileScope): MemoryEntry | undefined {
    return this.memory.setProfileScope(id, profile);
  }

  deleteMemory(id: string): boolean {
    return this.memory.delete(id);
  }

  getUserModel(): UserModel {
    return this.userModel.get();
  }

  rememberUserFact(text: string): UserModel {
    return this.userModel.rememberFact(text);
  }

  saveUserModelMarkdown(markdown: string): UserModel {
    return this.userModel.saveMarkdown(markdown);
  }

  // ── Memory ──────────────────────────────────────────────────────────────

  async getMemoryTags(): Promise<string[]> {
    return this.memory.getTags();
  }

  async updateMemory(id: string, patch: { content?: string; tags?: string[] }): Promise<MemoryEntry> {
    return this.memory.update(id, patch);
  }

  async refreshSkills(): Promise<{ found: number; indexed: number }> {
    return this.skills.refresh();
  }

  listSkills(profile?: ProfileScope): Skill[] {
    return this.skills.list(profile);
  }

  async searchSkills(query: string, limit = 5, profile?: ProfileScope): Promise<Skill[]> {
    return this.skills.search(query, limit, profile);
  }

  getSkill(nameOrId: string, profile?: ProfileScope): Skill | undefined {
    return this.skills.get(nameOrId, profile);
  }

  /** Look up a skill in any profile; `available` tells whether it applies here. */
  getSkillAny(nameOrId: string, profile?: ProfileScope): Skill | undefined {
    return this.skills.getAny(nameOrId, profile);
  }

  /** Move a skill into another profile scope (or back to `shared`). */
  async setSkillProfile(nameOrId: string, profile: ProfileScope): Promise<Skill | undefined> {
    return this.skills.setProfileScope(nameOrId, profile);
  }

  async createSkill(input: {
    name: string;
    description: string;
    content: string;
    tags?: string[];
    source?: Skill['source'];
    profile?: ProfileScope;
  }): Promise<Skill> {
    return this.skills.create(input);
  }

  async deleteSkill(nameOrId: string): Promise<boolean> {
    return this.skills.delete(nameOrId);
  }

  setSkillEnabled(nameOrId: string, enabled: boolean): Skill | undefined {
    return this.skills.setEnabled(nameOrId, enabled);
  }

  async importSkills(input: ImportSkillsInput): Promise<Skill[]> {
    const imported = await this.skills.importSkills(input);
    this.logger.info('Imported skills', { count: imported.length, source: input.url ?? input.dir ?? input.file });
    return imported;
  }

  // ── Schedules ───────────────────────────────────────────────────────────

  private scheduleToolApi(): ScheduleToolApi {
    return {
      create: async (input) => this.createSchedule(input),
      list: () => this.listSchedules(),
      remove: (id) => this.deleteSchedule(id),
    };
  }

  async createSchedule(input: {
    name: string;
    cron: string;
    prompt: string;
    timezone?: string;
    channel?: string;
    target?: string;
    workspace?: string;
    mode?: Mode;
  }): Promise<Schedule> {
    const timezone = input.timezone || this.config.scheduler.timezone;
    validateCron(input.cron, timezone);
    const schedule = this.schedulesStore.create({
      name: input.name,
      cron: input.cron,
      timezone,
      prompt: input.prompt,
      channel: input.channel || 'log',
      target: input.target,
      workspace: input.workspace ?? this.paths.workspace,
      mode: input.mode ?? 'plan',
    });
    const nextRun = nextRunFor(schedule.cron, schedule.timezone);
    const updated = this.schedulesStore.update(schedule.id, { nextRun }) ?? { ...schedule, nextRun };
    if (this.scheduleRunner) this.scheduleRunner.add(updated);
    this.logger.info('Schedule created', { id: updated.id, name: updated.name, cron: updated.cron });
    return updated;
  }

  async createScheduleFromText(
    text: string,
    options: { source?: SourceInfo; timezone?: string; workspace?: string } = {},
  ): Promise<{ schedule: Schedule; parsed: ParsedSchedule }> {
    const provider = this.getProvider().provider;
    const parsed = await parseScheduleFromText(provider, text, {
      timezone: options.timezone ?? this.config.scheduler.timezone,
      source: options.source ?? { channel: 'cli' },
      workspace: options.workspace ?? this.paths.workspace,
    });
    const schedule = await this.createSchedule({
      name: parsed.name,
      cron: parsed.cron,
      prompt: parsed.prompt,
      timezone: parsed.timezone,
      channel: parsed.channel,
      target: parsed.target,
      workspace: options.workspace ?? this.paths.workspace,
      mode: parsed.mode,
    });
    return { schedule, parsed };
  }

  listSchedules(): Schedule[] {
    return this.schedulesStore.list();
  }

  getSchedule(id: string): Schedule | undefined {
    return this.schedulesStore.get(id);
  }

  setScheduleEnabled(id: string, enabled: boolean): Schedule | undefined {
    const schedule = this.schedulesStore.get(id);
    if (!schedule) return undefined;
    const nextRun = enabled ? nextRunFor(schedule.cron, schedule.timezone) : undefined;
    const updated = this.schedulesStore.update(id, { enabled, nextRun });
    if (updated) {
      if (this.scheduleRunner) this.scheduleRunner.update(updated);
    }
    return updated;
  }

  deleteSchedule(id: string): boolean {
    if (this.scheduleRunner) return this.scheduleRunner.remove(id);
    return this.schedulesStore.delete(id);
  }

  async runScheduleNow(id: string): Promise<string> {
    const schedule = this.schedulesStore.get(id);
    if (!schedule) throw new Error(`Schedule not found: ${id}`);
    const controller = new AbortController();
    return this.executeSchedule(schedule, controller.signal);
  }

  private async executeSchedule(schedule: Schedule, signal: AbortSignal): Promise<string> {
    const result = await this.runText(schedule.prompt, {
      mode: schedule.mode,
      workspace: schedule.workspace,
      source: { channel: schedule.channel, target: schedule.target },
      signal,
      approve: async () => false,
      learn: false,
      isScheduled: true,
      title: `⏱ ${schedule.name}`,
    });
    return result.text;
  }

  startScheduler(notifier?: ScheduleNotifier): void {
    if (this.scheduleRunner) return;
    const effectiveNotifier = notifier ?? new ConfiguredNotifier(this.config, this.logger);
    this.scheduleRunner = new ScheduleRunner({
      store: this.schedulesStore,
      executor: {
        execute: (schedule, signal) => this.executeSchedule(schedule, signal),
      },
      notifier: effectiveNotifier,
      logger: this.logger,
    });
    this.scheduleRunner.start();
    // Sync next run times for schedules that were created while the runner was offline.
    for (const schedule of this.schedulesStore.list()) {
      if (schedule.enabled) {
        this.schedulesStore.update(schedule.id, {
          nextRun: nextRunFor(schedule.cron, schedule.timezone),
        });
      }
    }
  }

  stopScheduler(): void {
    this.scheduleRunner?.stop();
    this.scheduleRunner = undefined;
  }

  // ── Learning ────────────────────────────────────────────────────────────

  private handleRunComplete(completion: RunCompletion): void {
    const memoryLearning = this.config.memory.enabled && this.config.memory.autoCapture;
    const userLearning = this.config.userModel.enabled;
    const skillLearning = this.config.skills.enabled && this.config.skills.autoCreate;
    if (!memoryLearning && !userLearning && !skillLearning) return;
    const messages = this.sessions.getMessages(completion.sessionId, 80);
    const userTurns = messages.filter((message) => message.role === 'user').length;
    const explicitCue = /\b(remember|preference|i prefer|my name|i use|we use|always|never|goal)\b/i.test(
      completion.userInput,
    );
    const skillThreshold = this.config.skills.autoCreateAfterTools;
    const complexTask = skillLearning && skillThreshold > 0 && completion.toolCount >= skillThreshold;
    const dueForUpdate =
      userLearning &&
      this.config.userModel.updateEveryTurns > 0 &&
      userTurns % this.config.userModel.updateEveryTurns === 0;
    const memoryCue = memoryLearning && explicitCue;

    if (!dueForUpdate && !memoryCue && !complexTask) return;
    if (this.learningSessions.has(completion.sessionId)) return;

    this.learningSessions.add(completion.sessionId);
    const task = (async () => {
      try {
        const provider = this.getProvider().provider;
        await this.learning.learn({
          sessionId: completion.sessionId,
          messages,
          provider,
          toolCount: completion.toolCount,
          successful: completion.successful,
        });
      } catch (error) {
        this.logger.debug('Learning pass failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.learningSessions.delete(completion.sessionId);
      }
    })();
    this.background.add(task);
    void task.finally(() => this.background.delete(task));
  }

  async flush(): Promise<void> {
    while (this.background.size > 0) {
      await Promise.allSettled([...this.background]);
    }
  }

  // ── Status / lifecycle ─────────────────────────────────────────────────

  getStatus(): EngineStatus {
    const visionInfo = this.vision.providerInfo();
    return {
      version: NERO_VERSION,
      home: this.paths.home,
      workspace: this.paths.workspace,
      model: this.config.defaultModel,
      mode: this.config.mode,
      sessions: this.sessions.list({ limit: 200 }).length,
      memories: this.memory.count(),
      skills: this.skills.list().length,
      schedules: this.schedulesStore.list().length,
      providers: this.listProviders(),
      mcp: this.mcp.statuses(),
      browser: this.browser.status(),
      vision: {
        enabled: this.config.vision.enabled,
        provider: visionInfo?.provider,
        model: visionInfo?.model,
      },
      search: this.search.status(),
      paths: this.paths,
    };
  }

  getRedactedConfig(): NeroConfig {
    return redactConfig(this.config);
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopScheduler();
    await this.flush();
    await this.mcp.close();
    await this.browser.close();
    this.db.close();
  }
}
