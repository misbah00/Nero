import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import dotenv from 'dotenv';
import type { McpSettings, Mode, NeroConfig, ProviderSettings } from '../types.js';
import { ConfigError } from '../util/errors.js';
import { ensureNeroDirs, resolveNeroPaths, type NeroPaths } from '../util/paths.js';

export const DEFAULT_MODELS: Record<string, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-5',
  google: 'gemini-2.5-flash',
  openrouter: 'anthropic/claude-sonnet-4.5',
  opencode: 'big-pickle',
  '9router': 'auto',
  ollama: 'qwen2.5-coder:7b',
  lmstudio: 'local-model',
  custom: 'local-model',
};

export const LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio', 'custom']);

export function defaultConfig(): NeroConfig {
  return {
    version: 1,
    defaultModel: 'openai/gpt-4o-mini',
    mode: 'build',
    profile: 'dev',
    verbosity: 'normal',
    temperature: 0.3,
    maxTokens: 8192,
    maxSteps: 24,
    contextWindow: 128_000,
    providers: {
      openai: { baseUrl: 'https://api.openai.com/v1', model: DEFAULT_MODELS.openai },
      anthropic: { baseUrl: 'https://api.anthropic.com', model: DEFAULT_MODELS.anthropic },
      google: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: DEFAULT_MODELS.google,
      },
      openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: DEFAULT_MODELS.openrouter },
      opencode: { baseUrl: 'https://opencode.ai/inference/openai/v1', model: DEFAULT_MODELS.opencode },
      '9router': { baseUrl: 'http://localhost:20128/v1', model: DEFAULT_MODELS['9router'] },
      ollama: { baseUrl: 'http://localhost:11434/v1', model: DEFAULT_MODELS.ollama },
      lmstudio: { baseUrl: 'http://localhost:1234/v1', model: DEFAULT_MODELS.lmstudio },
    },
    browser: {
      enabled: true,
      headless: true,
      viewportWidth: 1280,
      viewportHeight: 800,
      timeoutMs: 30_000,
      maxTextChars: 12_000,
      maxSessions: 8,
    },
    vision: {
      enabled: true,
      maxTokens: 1_024,
      timeoutMs: 60_000,
    },
    search: {
      enabled: true,
      provider: 'duckduckgo',
      maxResults: 5,
      timeoutMs: 15_000,
    },
    memory: {
      enabled: true,
      autoCapture: true,
      maxInjected: 8,
      embeddingModel: 'text-embedding-3-small',
      embeddingProvider: 'openai',
    },
    userModel: {
      enabled: true,
      updateEveryTurns: 2,
    },
    skills: {
      enabled: true,
      autoCreate: true,
      autoCreateAfterTools: 5,
      maxInjected: 2,
      dirs: [],
    },
    scheduler: {
      enabled: true,
      timezone: 'UTC',
    },
    offensive: {
      enabled: false,
    },
    gateway: {
      telegram: { enabled: false, allowedChats: [] },
      discord: { enabled: false, allowedGuilds: [] },
      api: { enabled: false, port: 8787, host: '127.0.0.1' },
    },
    mcp: { enabled: true, servers: {} },
    ui: { showReasoning: true, timestamps: false },
    logLevel: 'info',
  };
}

const providerSchema = z.object({
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  enabled: z.boolean().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

const modeSchema = z.enum(['build', 'plan']);

const profileSchema = z.enum(['dev', 'offensive', 'defensive']);

export const browserSettingsSchema = z.object({
  enabled: z.boolean(),
  headless: z.boolean(),
  executablePath: z.string().min(1).optional(),
  viewportWidth: z.number().int().min(320).max(7_680),
  viewportHeight: z.number().int().min(240).max(4_320),
  timeoutMs: z.number().int().min(1_000).max(300_000),
  maxTextChars: z.number().int().min(1_000).max(100_000),
  maxSessions: z.number().int().min(1).max(64),
});

export const visionSettingsSchema = z.object({
  enabled: z.boolean(),
  provider: z.string().optional(),
  model: z.string().optional(),
  maxTokens: z.number().int().min(64).max(16_384),
  timeoutMs: z.number().int().min(1_000).max(300_000),
});

export const searchSettingsSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum(['duckduckgo', 'searxng', 'brave', 'tavily']),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  maxResults: z.number().int().min(1).max(20),
  timeoutMs: z.number().int().min(1_000).max(120_000),
});

const mcpServerSchema = z
  .object({
    enabled: z.boolean().optional(),
    transport: z.enum(['stdio', 'http', 'sse']).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().min(1).optional(),
    url: z.string().url().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    oauth: z.boolean().optional(),
    timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  })
  .refine(
    (server) => {
      const transport = server.transport ?? (server.command ? 'stdio' : server.url ? 'http' : undefined);
      if (!transport) return false;
      return transport === 'stdio' ? Boolean(server.command) : Boolean(server.url);
    },
    {
      message:
        'MCP server needs a command for stdio or a url for http/sse (set transport explicitly when both are present)',
    },
  );

const configSchema = z.object({
  version: z.literal(1),
  defaultModel: z.string().min(1),
  mode: modeSchema,
  profile: profileSchema,
  verbosity: z.enum(['concise', 'normal']),
  temperature: z.number().min(0).max(2),
  maxTokens: z.number().int().min(256).max(200_000),
  maxSteps: z.number().int().min(1).max(100),
  contextWindow: z.number().int().min(4096),
  providers: z.record(z.string(), providerSchema),
  browser: browserSettingsSchema,
  vision: visionSettingsSchema,
  search: searchSettingsSchema,
  memory: z.object({
    enabled: z.boolean(),
    autoCapture: z.boolean(),
    maxInjected: z.number().int().min(0).max(50),
    embeddingModel: z.string().min(1),
    embeddingProvider: z.string().optional(),
  }),
  userModel: z.object({
    enabled: z.boolean(),
    updateEveryTurns: z.number().int().min(1).max(100),
  }),
  skills: z.object({
    enabled: z.boolean(),
    autoCreate: z.boolean(),
    autoCreateAfterTools: z.number().int().min(0).max(100),
    maxInjected: z.number().int().min(0).max(20),
    dirs: z.array(z.string()),
  }),
  scheduler: z.object({
    enabled: z.boolean(),
    timezone: z.string().min(1),
  }),
  offensive: z.object({
    enabled: z.boolean(),
  }),
  gateway: z.object({
    telegram: z.object({
      enabled: z.boolean(),
      token: z.string().optional(),
      allowedChats: z.array(z.string()),
    }),
    discord: z.object({
      enabled: z.boolean(),
      token: z.string().optional(),
      allowedGuilds: z.array(z.string()),
      webhookUrl: z.string().optional(),
    }),
    api: z.object({
      enabled: z.boolean(),
      port: z.number().int().min(1).max(65535),
      host: z.string().min(1),
      token: z.string().optional(),
    }),
  }),
  mcp: z.object({
    enabled: z.boolean(),
    servers: z.record(z.string(), mcpServerSchema),
  }),
  ui: z.object({
    showReasoning: z.boolean(),
    timestamps: z.boolean(),
  }),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']),
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : patch) as T;
  }
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    result[key] =
      isPlainObject(result[key]) && isPlainObject(value) ? deepMerge(result[key], value) : value;
  }
  return result as T;
}

function loadEnvFile(file: string, env: NodeJS.ProcessEnv): void {
  try {
    if (!fs.existsSync(file)) return;
    const parsed = dotenv.parse(fs.readFileSync(file));
    for (const [key, value] of Object.entries(parsed)) {
      if (env[key] === undefined) env[key] = value;
    }
  } catch {
    // A malformed .env should not prevent Nero from starting.
  }
}

function envBool(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function csv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export interface LoadConfigOptions {
  home?: string;
  workspace?: string;
  env?: NodeJS.ProcessEnv;
  loadEnvFiles?: boolean;
  writeDefault?: boolean;
}

export interface LoadedConfig {
  config: NeroConfig;
  paths: NeroPaths;
  warnings: string[];
  /** Effective environment after optional `.env` merging (used by MCP expansions). */
  env: NodeJS.ProcessEnv;
}

export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  const workspace = path.resolve(options.workspace ?? env.NERO_WORKSPACE ?? process.cwd());

  if (options.loadEnvFiles !== false) {
    loadEnvFile(path.join(workspace, '.env'), env);
  }

  const homeInput = options.home ?? env.NERO_HOME;
  const paths = resolveNeroPaths({ home: homeInput, workspace });

  if (options.loadEnvFiles !== false) {
    loadEnvFile(path.join(paths.home, '.env'), env);
  }

  const warnings: string[] = [];
  let fileConfig: unknown = {};
  if (fs.existsSync(paths.configFile)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(paths.configFile, 'utf8'));
    } catch (error) {
      throw new ConfigError(
        `Could not parse ${paths.configFile}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } else if (options.writeDefault !== false) {
    ensureNeroDirs(paths);
    const fresh = defaultConfig();
    fs.writeFileSync(paths.configFile, `${JSON.stringify(fresh, null, 2)}\n`, { mode: 0o600 });
    warnings.push(`Created default config at ${paths.configFile}`);
  }

  const merged = deepMerge(defaultConfig(), fileConfig);

  // Configs written before `profile` existed only carry `offensive.enabled`.
  // Keep those users on the offensive profile instead of silently dropping it.
  const fileHasProfile =
    typeof fileConfig === 'object' && fileConfig !== null && 'profile' in (fileConfig as Record<string, unknown>);
  if (!fileHasProfile && merged.offensive.enabled) {
    merged.profile = 'offensive';
  }

  const envProviderUpdate = (id: string, settings: ProviderSettings) => {
    const target = merged.providers[id] ?? {};
    merged.providers[id] = { ...target, ...settings };
  };

  const keys: Array<[string, string]> = [
    ['OPENAI_API_KEY', 'openai'],
    ['ANTHROPIC_API_KEY', 'anthropic'],
    ['GOOGLE_API_KEY', 'google'],
    ['GEMINI_API_KEY', 'google'],
    ['OPENROUTER_API_KEY', 'openrouter'],
    ['OPENCODE_API_KEY', 'opencode'],
    ['NINE_ROUTER_API_KEY', '9router'],
    ['CUSTOM_API_KEY', 'custom'],
  ];
  for (const [envKey, provider] of keys) {
    if (env[envKey]) envProviderUpdate(provider, { apiKey: env[envKey] });
  }

  const baseUrls: Array<[string, string]> = [
    ['OPENAI_BASE_URL', 'openai'],
    ['ANTHROPIC_BASE_URL', 'anthropic'],
    ['GOOGLE_BASE_URL', 'google'],
    ['OPENROUTER_BASE_URL', 'openrouter'],
    ['OPENCODE_BASE_URL', 'opencode'],
    ['NINE_ROUTER_BASE_URL', '9router'],
    ['OLLAMA_BASE_URL', 'ollama'],
    ['LMSTUDIO_BASE_URL', 'lmstudio'],
    ['CUSTOM_BASE_URL', 'custom'],
  ];
  for (const [envKey, provider] of baseUrls) {
    if (env[envKey]) envProviderUpdate(provider, { baseUrl: env[envKey] });
  }

  if (env.CUSTOM_MODEL) envProviderUpdate('custom', { model: env.CUSTOM_MODEL });
  if (env.CUSTOM_API_KEY && !env.CUSTOM_BASE_URL) {
    warnings.push('CUSTOM_API_KEY is set but CUSTOM_BASE_URL is missing.');
  }

  if (env.NERO_MODEL) merged.defaultModel = env.NERO_MODEL;
  if (env.NERO_MODE && (env.NERO_MODE === 'build' || env.NERO_MODE === 'plan')) {
    merged.mode = env.NERO_MODE as Mode;
  }
  if (env.NERO_TIMEZONE) merged.scheduler.timezone = env.NERO_TIMEZONE;
  if (env.NERO_PROFILE === 'dev' || env.NERO_PROFILE === 'offensive' || env.NERO_PROFILE === 'defensive') {
    merged.profile = env.NERO_PROFILE;
  }
  if (env.NERO_OFFENSIVE !== undefined) {
    // Legacy switch: NERO_OFFENSIVE still works, but it now moves the profile.
    merged.profile = envBool(env, 'NERO_OFFENSIVE', false) ? 'offensive' : 'dev';
  }
  if (env.NERO_LOG_LEVEL) merged.logLevel = env.NERO_LOG_LEVEL as NeroConfig['logLevel'];
  if (env.NERO_VERBOSITY === 'concise' || env.NERO_VERBOSITY === 'normal') {
    merged.verbosity = env.NERO_VERBOSITY;
  }
  if (env.NERO_AUTO_SKILLS !== undefined) merged.skills.autoCreate = envBool(env, 'NERO_AUTO_SKILLS', true);
  if (env.NERO_AUTO_MEMORY !== undefined) merged.memory.autoCapture = envBool(env, 'NERO_AUTO_MEMORY', true);
  if (env.NERO_SHOW_REASONING !== undefined) merged.ui.showReasoning = envBool(env, 'NERO_SHOW_REASONING', true);
  if (env.NERO_MCP_ENABLED !== undefined) merged.mcp.enabled = envBool(env, 'NERO_MCP_ENABLED', true);
  if (env.NERO_BROWSER_ENABLED !== undefined) {
    merged.browser.enabled = envBool(env, 'NERO_BROWSER_ENABLED', true);
  }
  if (env.NERO_BROWSER_HEADLESS !== undefined) {
    merged.browser.headless = envBool(env, 'NERO_BROWSER_HEADLESS', true);
  }
  if (env.NERO_BROWSER_EXECUTABLE) merged.browser.executablePath = env.NERO_BROWSER_EXECUTABLE;
  if (env.NERO_BROWSER_TIMEOUT_MS) merged.browser.timeoutMs = Number(env.NERO_BROWSER_TIMEOUT_MS);
  if (env.NERO_VISION_ENABLED !== undefined) {
    merged.vision.enabled = envBool(env, 'NERO_VISION_ENABLED', true);
  }
  if (env.NERO_VISION_PROVIDER) merged.vision.provider = env.NERO_VISION_PROVIDER;
  if (env.NERO_VISION_MODEL) merged.vision.model = env.NERO_VISION_MODEL;
  if (env.NERO_SEARCH_ENABLED !== undefined) {
    merged.search.enabled = envBool(env, 'NERO_SEARCH_ENABLED', true);
  }
  if (env.NERO_SEARCH_PROVIDER) {
    merged.search.provider = env.NERO_SEARCH_PROVIDER as typeof merged.search.provider;
  }
  if (env.NERO_SEARCH_BASE_URL) merged.search.baseUrl = env.NERO_SEARCH_BASE_URL;
  if (env.NERO_SEARCH_API_KEY) merged.search.apiKey = env.NERO_SEARCH_API_KEY;
  if (env.BRAVE_SEARCH_API_KEY && merged.search.provider === 'brave') {
    merged.search.apiKey = env.BRAVE_SEARCH_API_KEY;
  }
  if (env.TAVILY_API_KEY && merged.search.provider === 'tavily') {
    merged.search.apiKey = env.TAVILY_API_KEY;
  }
  if (env.NERO_SEARCH_MAX_RESULTS) merged.search.maxResults = Number(env.NERO_SEARCH_MAX_RESULTS);
  if (env.NERO_SEARCH_TIMEOUT_MS) merged.search.timeoutMs = Number(env.NERO_SEARCH_TIMEOUT_MS);

  if (env.TELEGRAM_BOT_TOKEN) {
    merged.gateway.telegram.token = env.TELEGRAM_BOT_TOKEN;
    merged.gateway.telegram.enabled = envBool(env, 'TELEGRAM_ENABLED', true);
  }
  if (env.TELEGRAM_ALLOWED_CHATS !== undefined) {
    merged.gateway.telegram.allowedChats = csv(env.TELEGRAM_ALLOWED_CHATS);
  }

  if (env.DISCORD_BOT_TOKEN) {
    merged.gateway.discord.token = env.DISCORD_BOT_TOKEN;
    merged.gateway.discord.enabled = envBool(env, 'DISCORD_ENABLED', true);
  }
  if (env.DISCORD_ALLOWED_GUILDS !== undefined) {
    merged.gateway.discord.allowedGuilds = csv(env.DISCORD_ALLOWED_GUILDS);
  }
  if (env.DISCORD_WEBHOOK_URL) merged.gateway.discord.webhookUrl = env.DISCORD_WEBHOOK_URL;

  if (env.NERO_API_PORT) merged.gateway.api.port = Number(env.NERO_API_PORT);
  if (env.NERO_API_HOST) merged.gateway.api.host = env.NERO_API_HOST;
  if (env.NERO_API_TOKEN) merged.gateway.api.token = env.NERO_API_TOKEN;
  if (env.NERO_API_ENABLED !== undefined) {
    merged.gateway.api.enabled = envBool(env, 'NERO_API_ENABLED', false);
  } else if (env.NERO_API_TOKEN) {
    merged.gateway.api.enabled = true;
  }

  if (!merged.scheduler.timezone) merged.scheduler.timezone = 'UTC';
  if (!merged.defaultModel.includes('/')) {
    merged.defaultModel = `openai/${merged.defaultModel}`;
  }

  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid Nero config: ${issues}`);
  }

  const config = parsed.data as NeroConfig;

  // The profile is the single source of truth for the offensive posture.
  config.offensive.enabled = config.profile === 'offensive';

  if (!config.gateway.telegram.enabled && config.gateway.telegram.token) {
    // Token present without explicit enabled flag is treated as enabled.
    config.gateway.telegram.enabled = true;
  }
  if (!config.gateway.discord.enabled && config.gateway.discord.token) {
    config.gateway.discord.enabled = true;
  }

  ensureNeroDirs(paths);
  return { config, paths, warnings, env };
}

/** Persist a partial config without ever writing env-derived secrets. */
export function persistConfigPatch(paths: NeroPaths, patch: unknown): void {
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(paths.configFile)) {
    try {
      existing = JSON.parse(fs.readFileSync(paths.configFile, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  const next = deepMerge(existing, patch);
  fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
  fs.writeFileSync(paths.configFile, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Replace one top-level config section instead of merging it. Used when a UI
 * clears optional values (for example browser.executablePath), because the
 * deep merge deliberately ignores `undefined` patches.
 */
export function persistConfigSection(paths: NeroPaths, section: string, value: unknown): void {
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(paths.configFile)) {
    try {
      existing = JSON.parse(fs.readFileSync(paths.configFile, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  existing[section] = value;
  fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
  fs.writeFileSync(paths.configFile, `${JSON.stringify(existing, null, 2)}\n`, { mode: 0o600 });
}

/** Persist MCP settings, replacing the server map so removals are durable. */
export function persistMcpSettings(paths: NeroPaths, settings: McpSettings): void {
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(paths.configFile)) {
    try {
      existing = JSON.parse(fs.readFileSync(paths.configFile, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  const next = deepMerge(existing, { mcp: { enabled: settings.enabled } });
  next.mcp = { enabled: settings.enabled, servers: settings.servers };
  fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
  fs.writeFileSync(paths.configFile, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

export function providerApiKey(config: NeroConfig, providerId: string): string | undefined {
  return config.providers[providerId]?.apiKey;
}

export function providerBaseUrl(config: NeroConfig, providerId: string): string | undefined {
  return config.providers[providerId]?.baseUrl;
}

/** Redacted config view for UIs and the HTTP API. */
export function redactConfig(config: NeroConfig): NeroConfig {
  const clone: NeroConfig = JSON.parse(JSON.stringify(config));
  for (const settings of Object.values(clone.providers)) {
    if (settings.apiKey) settings.apiKey = `${settings.apiKey.slice(0, 4)}…redacted`;
  }
  if (clone.gateway.telegram.token) clone.gateway.telegram.token = 'redacted';
  if (clone.gateway.discord.token) clone.gateway.discord.token = 'redacted';
  if (clone.gateway.api.token) clone.gateway.api.token = 'redacted';
  if (clone.search.apiKey) clone.search.apiKey = 'redacted';
  for (const server of Object.values(clone.mcp.servers)) {
    for (const key of Object.keys(server.env ?? {})) server.env![key] = 'redacted';
    for (const key of Object.keys(server.headers ?? {})) server.headers![key] = 'redacted';
  }
  return clone;
}

export function isProviderConfigured(config: NeroConfig, providerId: string): boolean {
  const settings = config.providers[providerId];
  if (!settings?.baseUrl) return false;
  if (LOCAL_PROVIDERS.has(providerId)) return true;
  return Boolean(settings.apiKey);
}
