import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig, loadConfig, persistConfigPatch, redactConfig } from './index.js';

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
      } as NodeJS.ProcessEnv,
    });

    expect(loaded.config.defaultModel).toBe('anthropic/claude-sonnet-4-5');
    expect(loaded.config.mode).toBe('plan');
    expect(loaded.config.scheduler.timezone).toBe('Europe/Berlin');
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
