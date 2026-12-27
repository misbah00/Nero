import type {
  AgentEvent,
  ApprovalRequest,
  ApprovalRule,
  ApprovalScope,
  AttachmentInput,
  BrowserSettings,
  BrowserStatus,
  CheckpointSummary,
  EngineStatus,
  GeneralSettingsPatch,
  MemoryEntry,
  MemoryKind,
  McpPromptInfo,
  McpPromptResult,
  McpResourceInfo,
  McpResourceReadResult,
  McpResourceTemplateInfo,
  McpServerStatus,
  Mode,
  NeroConfig,
  Profile,
  ProviderInfo,
  ProviderSettings,
  Schedule,
  SearchSettings,
  SearchStatus,
  Session,
  Skill,
  StoredMessage,
  UndoResult,
  UserModel,
  VisionSettings,
  VisionStatus,
} from '@nero/core';

export const IPC = {
  status: 'nero:status',
  config: 'nero:config',
  setModel: 'nero:model:set',
  setDefaultMode: 'nero:mode:set',
  updateGeneralSettings: 'nero:config:general',
  updateProviderSettings: 'nero:config:provider',
  updateBrowserSettings: 'nero:config:browser',
  updateVisionSettings: 'nero:config:vision',
  updateSearchSettings: 'nero:config:search',
  checkBrowser: 'nero:browser:check',
  attachmentsPick: 'nero:attachments:pick',
  listProviderModels: 'nero:provider:models',
  mcpReload: 'nero:mcp:reload',
  mcpResources: 'nero:mcp:resources',
  mcpPrompts: 'nero:mcp:prompts',
  mcpReadResource: 'nero:mcp:read-resource',
  mcpGetPrompt: 'nero:mcp:get-prompt',
  mcpLogin: 'nero:mcp:login',
  mcpLogout: 'nero:mcp:logout',
  sessionsList: 'nero:sessions:list',
  sessionsCreate: 'nero:sessions:create',
  sessionsMessages: 'nero:sessions:messages',
  sessionsDelete: 'nero:sessions:delete',
  sessionsMode: 'nero:sessions:mode',
  sessionsSetSkills: 'nero:sessions:set-skills',
  sessionsSearch: 'nero:sessions:search',
  sessionsLastRun: 'nero:sessions:last-run',
  sessionsUndo: 'nero:sessions:undo',
  chatStart: 'nero:chat:start',
  chatCancel: 'nero:chat:cancel',
  chatEvent: 'nero:chat:event',
  chatNotifyDone: 'nero:chat:notify-done',
  approvalRequest: 'nero:approval:request',
  approvalResolve: 'nero:approval:resolve',
  approvalRulesList: 'nero:approval-rules:list',
  approvalRulesClear: 'nero:approval-rules:clear',
  memoryList: 'nero:memory:list',
  memorySearch: 'nero:memory:search',
  memoryAdd: 'nero:memory:add',
  memoryDelete: 'nero:memory:delete',
  memoryTags: 'nero:memory:tags',
  memoryUpdate: 'nero:memory:update',
  userModel: 'nero:user-model',
  userModelText: 'nero:user-model:text',
  userModelFact: 'nero:user-model:fact',
  skillsList: 'nero:skills:list',
  skillsSearch: 'nero:skills:search',
  skillsGet: 'nero:skills:get',
  skillsCreate: 'nero:skills:create',
  skillsDelete: 'nero:skills:delete',
  skillsRefresh: 'nero:skills:refresh',
  skillsSetEnabled: 'nero:skills:enabled',
  skillsImport: 'nero:skills:import',
  schedulesList: 'nero:schedules:list',
  schedulesCreateText: 'nero:schedules:create-text',
  schedulesCreate: 'nero:schedules:create',
  schedulesRun: 'nero:schedules:run',
  schedulesEnable: 'nero:schedules:enable',
  schedulesDelete: 'nero:schedules:delete',
  openExternal: 'nero:app:open-external',
  revealPath: 'nero:app:reveal',
} as const;

export interface ChatStartRequest {
  requestId: string;
  prompt: string;
  sessionId?: string;
  mode?: Mode;
  model?: string;
  title?: string;
  attachments?: AttachmentInput[];
}

export interface PickedAttachment {
  path: string;
  name: string;
  size: number;
  kind: 'image' | 'text' | 'pdf' | 'docx' | 'xlsx';
}

export interface ChatEventEnvelope {
  requestId: string;
  event: AgentEvent;
}

export interface ApprovalEnvelope {
  approvalId: string;
  request: ApprovalRequest;
}

export interface SessionMessages {
  session: Session;
  messages: StoredMessage[];
}

export interface ProviderList {
  current: string;
  providers: ProviderInfo[];
}

export interface CreateSkillRequest {
  name: string;
  description: string;
  content: string;
  tags?: string[];
}

/** Import a skill from a public URL, a SKILL.md/Markdown file, or a directory tree. */
export interface SkillImportRequest {
  url?: string;
  file?: string;
  dir?: string;
  tags?: string[];
  overwrite?: boolean;
}

export interface CreateScheduleRequest {
  name: string;
  cron: string;
  prompt: string;
  timezone?: string;
  channel?: string;
  target?: string;
  mode?: Mode;
}

export interface NeroBridge {
  /** Profile passed by the main process before the first paint. */
  initialProfile: Profile;
  status(): Promise<EngineStatus>;
  config(): Promise<NeroConfig>;
  setModel(selection: string): Promise<{ provider: string; model: string }>;
  setDefaultMode(mode: Mode): Promise<Mode>;
  updateGeneralSettings(patch: GeneralSettingsPatch): Promise<void>;
  updateProviderSettings(id: string, settings: ProviderSettings): Promise<void>;
  updateBrowserSettings(patch: Partial<BrowserSettings>): Promise<BrowserStatus>;
  updateVisionSettings(patch: Partial<VisionSettings>): Promise<VisionStatus>;
  updateSearchSettings(patch: Partial<SearchSettings>): Promise<SearchStatus>;
  checkBrowser(): Promise<BrowserStatus>;
  pickAttachments(): Promise<PickedAttachment[]>;
  getPathForFile(file: File): string;
  listProviderModels(id: string, overrides?: { baseUrl?: string; apiKey?: string }): Promise<string[]>;
  reloadMcp(): Promise<McpServerStatus[]>;
  mcpResources(server?: string): Promise<{ resources: McpResourceInfo[]; templates: McpResourceTemplateInfo[] }>;
  mcpPrompts(server?: string): Promise<McpPromptInfo[]>;
  mcpReadResource(server: string, uri: string): Promise<McpResourceReadResult>;
  mcpGetPrompt(server: string, name: string, args?: Record<string, string>): Promise<McpPromptResult>;
  mcpLogin(server: string): Promise<McpServerStatus[]>;
  mcpLogout(server: string): Promise<boolean>;

  sessions: {
    list(limit?: number): Promise<Session[]>;
    create(input: { title?: string; mode?: Mode }): Promise<Session>;
    messages(sessionId: string, limit?: number): Promise<SessionMessages>;
    delete(sessionId: string): Promise<boolean>;
    setMode(sessionId: string, mode: Mode): Promise<void>;
    setSkills(sessionId: string, skillIds: string[]): Promise<void>;
    search(query: string, limit?: number): Promise<Session[]>;
    lastRun(sessionId: string): Promise<CheckpointSummary | undefined>;
    undo(sessionId: string): Promise<UndoResult | undefined>;
  };

  chat: {
    start(request: ChatStartRequest): Promise<void>;
    cancel(requestId: string): Promise<void>;
    onEvent(listener: (envelope: ChatEventEnvelope) => void): () => void;
    onApproval(listener: (envelope: ApprovalEnvelope) => void): () => void;
    resolveApproval(approvalId: string, approved: boolean, scope?: ApprovalScope): Promise<void>;
    /** Show a native notification when a background run finishes. */
    notifyDone(input: { sessionId?: string; sessionTitle?: string; content: string; isError: boolean }): Promise<void>;
  };

  approvals: {
    list(sessionId?: string, workspace?: string): Promise<ApprovalRule[]>;
    clear(input: { id?: string; scope?: 'session' | 'project'; subject?: string }): Promise<number>;
  };

  memory: {
    list(options?: { limit?: number; kind?: MemoryKind }): Promise<MemoryEntry[]>;
    search(query: string, limit?: number): Promise<MemoryEntry[]>;
    add(content: string, options?: { kind?: MemoryKind; tags?: string[] }): Promise<MemoryEntry>;
    delete(id: string): Promise<boolean>;
    getTags(): Promise<string[]>;
    update(id: string, patch: { content?: string; tags?: string[] }): Promise<MemoryEntry>;
    userModel(): Promise<UserModel>;
    userModelText(): Promise<string>;
    addUserFact(text: string): Promise<UserModel>;
  };

  skills: {
    list(): Promise<Skill[]>;
    search(query: string, limit?: number): Promise<Skill[]>;
    get(name: string): Promise<Skill | undefined>;
    create(input: CreateSkillRequest): Promise<Skill>;
    delete(name: string): Promise<boolean>;
    refresh(): Promise<{ found: number; indexed: number }>;
    setEnabled(name: string, enabled: boolean): Promise<Skill | undefined>;
    import(input: SkillImportRequest): Promise<Skill[]>;
  };

  schedules: {
    list(): Promise<Schedule[]>;
    createFromText(text: string): Promise<{ schedule: Schedule; explanation: string }>;
    create(input: CreateScheduleRequest): Promise<Schedule>;
    run(id: string): Promise<string>;
    setEnabled(id: string, enabled: boolean): Promise<Schedule | undefined>;
    delete(id: string): Promise<boolean>;
  };

  openExternal(url: string): Promise<void>;
  revealPath(target: string): Promise<void>;
}

declare global {
  interface Window {
    nero: NeroBridge;
  }
}
