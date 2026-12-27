import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig, loadConfig, persistConfigPatch, persistMcpSettings, redactConfig } from './index.js';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nero-config-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('config', () => {
  it('provides sane defaults', () => {
    const config = defaultConfig();
    expect(config.defaultModel).toBe('openai/gpt-4o-mini');
    expect(config.mode).toBe('build');
    expect(config.memory.enabled).toBe(true);
    expect(config.skills.autoCreate).toBe(true);
    expect(config.scheduler.timezone).toBe('UTC');
    expect(config.gateway.api.port).toBe(8787);
    expect(config.browser.enabled).toBe(true);
    expect(config.browser.headless).toBe(true);
    expect(config.browser.viewportWidth).toBe(1280);
    expect(config.vision.enabled).toBe(true);
    expect(config.vision.maxTokens).toBe(1_024);
    expect(config.offensive.enabled).toBe(false);
    expect(config.profile).toBe('dev');
    expect(config.verbosity).toBe('normal');
  });

  it('reads verbosity from NERO_VERBOSITY and rejects unknown values', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const concise = loadConfig({ home, workspace, env: { NERO_VERBOSITY: 'concise' } as NodeJS.ProcessEnv });
    expect(concise.config.verbosity).toBe('concise');

    const bogus = loadConfig({ home, workspace, env: { NERO_VERBOSITY: 'loud' } as NodeJS.ProcessEnv });
    expect(bogus.config.verbosity).toBe('normal');
  });

  it('enables the offensive posture from NERO_OFFENSIVE', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: { NERO_OFFENSIVE: '1' } as NodeJS.ProcessEnv });
    expect(loaded.config.offensive.enabled).toBe(true);
    expect(loaded.config.profile).toBe('offensive');
  });

  it('derives the offensive posture from the profile', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: { NERO_PROFILE: 'offensive' } as NodeJS.ProcessEnv });
    expect(loaded.config.profile).toBe('offensive');
    expect(loaded.config.offensive.enabled).toBe(true);

    const dev = loadConfig({ home, workspace, env: { NERO_PROFILE: 'dev' } as NodeJS.ProcessEnv });
    expect(dev.config.profile).toBe('dev');
    expect(dev.config.offensive.enabled).toBe(false);

    const defensive = loadConfig({ home, workspace, env: { NERO_PROFILE: 'defensive' } as NodeJS.ProcessEnv });
    expect(defensive.config.profile).toBe('defensive');
    expect(defensive.config.offensive.enabled).toBe(false);
  });

  it('keeps legacy configs that only set offensive.enabled on the offensive profile', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: {} });
    writeFileSync(loaded.paths.configFile, JSON.stringify({ version: 1, offensive: { enabled: true } }));
    const reloaded = loadConfig({ home, workspace, env: {} });
    expect(reloaded.config.profile).toBe('offensive');
    expect(reloaded.config.offensive.enabled).toBe(true);
  });

  it('lets the profile win over a stale offensive.enabled in the file', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: {} });
    writeFileSync(
      loaded.paths.configFile,
      JSON.stringify({ version: 1, profile: 'dev', offensive: { enabled: true } }),
    );
    const reloaded = loadConfig({ home, workspace, env: {} });
    expect(reloaded.config.profile).toBe('dev');
    expect(reloaded.config.offensive.enabled).toBe(false);
  });

  it('merges env overrides and creates the default config file', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({
      home,
      workspace,
      env: {
        OPENAI_API_KEY: 'sk-test-value',
        NERO_MODEL: 'anthropic/claude-sonnet-4-5',
        NERO_MODE: 'plan',
        NERO_TIMEZONE: 'Europe/Berlin',
        TELEGRAM_BOT_TOKEN: '123:abc',
        TELEGRAM_ALLOWED_CHATS: '1,2',
        NERO_API_TOKEN: 'secret-token',
        NERO_LOG_LEVEL: 'debug',
        NERO_BROWSER_HEADLESS: 'false',
        NERO_BROWSER_EXECUTABLE: '/usr/bin/chromium',
        NERO_BROWSER_TIMEOUT_MS: '45000',
        NERO_VISION_PROVIDER: 'ollama',
        NERO_VISION_MODEL: 'llava',
      } as NodeJS.ProcessEnv,
    });

    expect(loaded.config.defaultModel).toBe('anthropic/claude-sonnet-4-5');
    expect(loaded.config.mode).toBe('plan');
    expect(loaded.config.scheduler.timezone).toBe('Europe/Berlin');
    expect(loaded.config.browser.headless).toBe(false);
    expect(loaded.config.browser.executablePath).toBe('/usr/bin/chromium');
    expect(loaded.config.browser.timeoutMs).toBe(45_000);
    expect(loaded.config.vision.provider).toBe('ollama');
    expect(loaded.config.vision.model).toBe('llava');
    expect(loaded.config.providers.openai?.apiKey).toBe('sk-test-value');
    expect(loaded.config.gateway.telegram.enabled).toBe(true);
    expect(loaded.config.gateway.telegram.allowedChats).toEqual(['1', '2']);
    expect(loaded.config.gateway.api.enabled).toBe(true);
    expect(loaded.config.logLevel).toBe('debug');
    expect(loaded.paths.configFile.startsWith(home)).toBe(true);
    expect(JSON.parse(readFileSync(loaded.paths.configFile, 'utf8'))).toMatchObject({ version: 1 });
  });

  it('persists nested patches without dropping existing keys', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: {} });
    persistConfigPatch(loaded.paths, { defaultModel: 'openai/gpt-4o', memory: { autoCapture: false } });
    persistConfigPatch(loaded.paths, { mode: 'plan' });
    const saved = JSON.parse(readFileSync(loaded.paths.configFile, 'utf8')) as Record<string, unknown>;
    expect(saved.defaultModel).toBe('openai/gpt-4o');
    expect(saved.mode).toBe('plan');
    expect((saved.memory as Record<string, unknown>).autoCapture).toBe(false);
    expect((saved.memory as Record<string, unknown>).enabled).toBe(true);
  });

  it('redacts secrets', () => {
    const config = defaultConfig();
    config.providers.openai = { apiKey: 'sk-abcdefghijklmnop' };
    config.gateway.telegram.token = '123:secret';
    config.gateway.api.token = 'api-secret';
    const redacted = redactConfig(config);
    expect(redacted.providers.openai?.apiKey).not.toContain('abcdefghijklmnop');
    expect(redacted.gateway.telegram.token).toBe('redacted');
    expect(redacted.gateway.api.token).toBe('redacted');
  });

  it('persists MCP servers and redacts their secrets', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: {} });
    expect(loaded.config.mcp).toEqual({ enabled: true, servers: {} });

    loaded.config.mcp.servers.github = {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_TOKEN: 'ghp_secret' },
    };
    loaded.config.mcp.servers.remote = {
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer secret' },
    };
    persistMcpSettings(loaded.paths, loaded.config.mcp);

    const reloaded = loadConfig({ home, workspace, env: {} });
    expect(reloaded.config.mcp.servers.github?.command).toBe('npx');
    expect(reloaded.config.mcp.servers.remote?.url).toBe('https://mcp.example.com/mcp');
    expect(reloaded.config.mcp.enabled).toBe(true);

    const redacted = redactConfig(reloaded.config);
    expect(redacted.mcp.servers.github?.env?.GITHUB_TOKEN).toBe('redacted');
    expect(redacted.mcp.servers.remote?.headers?.Authorization).toBe('redacted');

    persistMcpSettings(reloaded.paths, { enabled: true, servers: {} });
    const cleared = loadConfig({ home, workspace, env: {} });
    expect(cleared.config.mcp.servers).toEqual({});
  });

  it('rejects MCP servers without a command or url', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: {} });
    const config = JSON.parse(readFileSync(loaded.paths.configFile, 'utf8')) as Record<string, unknown>;
    config.mcp = { enabled: true, servers: { broken: { args: ['x'] } } };
    writeFileSync(loaded.paths.configFile, JSON.stringify(config), 'utf8');
    expect(() => loadConfig({ home, workspace, env: {} })).toThrow(/Invalid Nero config/);
  });

  it('rejects malformed config files', () => {
    const home = tempDir();
    const workspace = joinWorkspace();
    const loaded = loadConfig({ home, workspace, env: {} });
    writeFileSync(loaded.paths.configFile, '{"version":1,"mode":"turbo"}', 'utf8');
    expect(() => loadConfig({ home, workspace, env: {} })).toThrow(/Invalid Nero config/);
  });
});

function joinWorkspace(): string {
  const workspace = tempDir();
  return workspace;
}
