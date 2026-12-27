import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NERO_VERSION, NeroEngine } from '../engine/engine.js';

const tempDirs: string[] = [];

function tempDir(prefix = 'nero-engine-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('NeroEngine', () => {
  it('boots storage, memory, skills, user model and schedules', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({ home, workspace, env: {}, loadEnvFiles: false, loggerStderr: false });

    try {
      const status = engine.getStatus();
      expect(status.home).toBe(path.resolve(home));
      expect(status.workspace).toBe(path.resolve(workspace));
      expect(status.version).toBe(NERO_VERSION);
      expect(status.browser.enabled).toBe(true);
      expect(status.browser.running).toBe(false);
      expect(status.vision.enabled).toBe(true);
      expect(engine.tools.has('browser_navigate')).toBe(true);
      expect(engine.tools.has('view_image')).toBe(true);

      const session = engine.createSession({ title: 'Smoke', mode: 'plan' });
      expect(engine.getSession(session.id)?.mode).toBe('plan');
      engine.sessions.appendMessage(session.id, { role: 'user', content: 'hello' });
      expect(engine.getMessages(session.id)).toHaveLength(1);
      expect(engine.listSessions()).toHaveLength(1);

      const memory = await engine.remember('The user prefers TypeScript and pnpm workspaces', {
        kind: 'preference',
        tags: ['typescript', 'pnpm'],
      });
      expect(memory.kind).toBe('preference');
      const found = await engine.searchMemory('TypeScript', 5);
      expect(found.map((entry) => entry.content)).toContain('The user prefers TypeScript and pnpm workspaces');
      expect(engine.memory.count()).toBe(1);

      engine.rememberUserFact('Uses Arch Linux and Neovim');
      expect(engine.getUserModel().facts.some((note) => note.text.includes('Arch Linux'))).toBe(true);
      const userModelFile = path.join(home, 'USER.md');
      expect(readFileSync(userModelFile, 'utf8')).toContain('Arch Linux');

      const skill = await engine.createSkill({
        name: 'Release checklist',
        description: 'Use when preparing a release.',
        content: '## When to use\n\nRelease.\n\n## Steps\n\n1. Run tests.\n',
        tags: ['release'],
      });
      expect(existsSync(skill.path)).toBe(true);
      await engine.refreshSkills();
      expect(engine.listSkills().map((entry) => entry.name)).toContain('Release checklist');
      expect((await engine.searchSkills('release'))[0]?.name).toBe('Release checklist');

      const schedule = await engine.createSchedule({
        name: 'Daily report',
        cron: '0 8 * * *',
        prompt: 'Summarise the workspace.',
        timezone: 'UTC',
        channel: 'log',
      });
      expect(schedule.id).toMatch(/^job_/);
      expect(schedule.nextRun).toBeTruthy();
      expect(engine.listSchedules()).toHaveLength(1);
      expect(engine.setScheduleEnabled(schedule.id, false)?.enabled).toBe(false);
      expect(engine.deleteSchedule(schedule.id)).toBe(true);

      const redacted = engine.getRedactedConfig();
      expect(redacted.defaultModel).toBe('openai/gpt-4o-mini');
      expect(redacted.providers.ollama?.baseUrl).toBe('http://localhost:11434/v1');

      expect(engine.updateBrowserSettings({ enabled: false }).enabled).toBe(false);
      expect(engine.tools.has('browser_navigate')).toBe(false);
      expect(engine.updateBrowserSettings({ enabled: true }).enabled).toBe(true);
      expect(engine.tools.has('browser_navigate')).toBe(true);
      expect(engine.updateVisionSettings({ enabled: false }).enabled).toBe(false);
      expect(engine.tools.has('view_image')).toBe(false);
      expect(engine.updateVisionSettings({ enabled: true }).enabled).toBe(true);
      expect(engine.tools.has('view_image')).toBe(true);

      engine.updateBrowserSettings({ executablePath: '/usr/bin/chromium' });
      engine.updateVisionSettings({ provider: 'ollama', model: 'llava' });
      const configFile = path.join(home, 'config.json');
      let persisted = JSON.parse(readFileSync(configFile, 'utf8')) as {
        browser: Record<string, unknown>;
        vision: Record<string, unknown>;
      };
      expect(persisted.browser.executablePath).toBe('/usr/bin/chromium');
      expect(persisted.vision.provider).toBe('ollama');
      engine.updateBrowserSettings({ executablePath: undefined });
      engine.updateVisionSettings({ provider: undefined, model: undefined });
      persisted = JSON.parse(readFileSync(configFile, 'utf8')) as {
        browser: Record<string, unknown>;
        vision: Record<string, unknown>;
      };
      expect(persisted.browser).not.toHaveProperty('executablePath');
      expect(persisted.vision).not.toHaveProperty('provider');
      expect(persisted.vision).not.toHaveProperty('model');
    } finally {
      await engine.dispose();
    }

    expect(existsSync(path.join(home, 'nero.db'))).toBe(true);
  });

  it('imports, toggles and pins skills, and edits memories', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({ home, workspace, env: {}, loadEnvFiles: false, loggerStderr: false });

    try {
      const source = path.join(workspace, 'external-skill.md');
      writeFileSync(
        source,
        '---\nname: Imported deploy\ndescription: Deploy things safely\ntags: [deploy]\n---\n\n## Steps\n\n1. Ship it.\n',
      );
      const [imported] = await engine.importSkills({ file: source });
      expect(imported?.name).toBe('Imported deploy');
      expect(imported?.source).toBe('imported');
      expect(imported?.origin).toBe(source);
      expect(imported?.enabled).toBe(true);
      expect(existsSync(imported!.path)).toBe(true);
      expect(readFileSync(imported!.path, 'utf8')).toContain('Ship it.');

      const bundle = path.join(workspace, 'skill-bundle');
      mkdirSync(path.join(bundle, 'nested'), { recursive: true });
      writeFileSync(
        path.join(bundle, 'nested', 'SKILL.md'),
        '---\nname: Nested skill\ndescription: From a directory\ntags: [nested]\n---\n\nUse the nested guide.\n',
      );
      const fromDir = await engine.importSkills({ dir: bundle, tags: ['bundle'] });
      expect(fromDir.map((skill) => skill.name)).toContain('Nested skill');
      expect(fromDir[0]?.tags).toEqual(expect.arrayContaining(['nested', 'bundle']));

      const disabled = engine.setSkillEnabled(imported!.id, false);
      expect(disabled?.enabled).toBe(false);
      expect((await engine.searchSkills('deploy')).map((skill) => skill.name)).not.toContain('Imported deploy');
      engine.setSkillEnabled(imported!.id, true);
      expect((await engine.searchSkills('deploy')).map((skill) => skill.name)).toContain('Imported deploy');

      const injected = await engine.skills.injectForPrompt('unrelated topic', [imported!.id]);
      expect(injected).toContain('Imported deploy (pinned)');
      expect(injected).toContain('Ship it.');

      engine.updateGeneralSettings({ skillsMaxInjected: 0 });
      const pinnedOnly = await engine.skills.injectForPrompt('unrelated topic', [imported!.id]);
      expect(pinnedOnly).toContain('Imported deploy (pinned)');
      expect(pinnedOnly).not.toContain('Nested skill');
      engine.updateGeneralSettings({ skillsMaxInjected: 2 });

      const session = engine.createSession({ title: 'Pinned session' });
      engine.setSessionSkills(session.id, [imported!.id]);
      expect(engine.getSession(session.id)?.skillIds).toEqual([imported!.id]);
      engine.sessions.appendMessage(session.id, { role: 'user', content: 'hello preview text' });
      expect(engine.listSessions()[0]?.preview).toContain('hello preview text');

      engine.sessions.appendMessage(session.id, { role: 'assistant', content: 'deployment checklist is ready' });
      const searched = engine.searchSessions('deployment');
      expect(searched.map((entry) => entry.id)).toContain(session.id);
      expect(searched[0]?.preview).toContain('deployment checklist');
      expect(engine.searchSessions('Pinned session').map((entry) => entry.id)).toContain(session.id);
      expect(engine.searchSessions('nothing-matches-this-query')).toHaveLength(0);

      const memory = await engine.remember('Prefers pnpm', { tags: ['workflow'] });
      expect(await engine.getMemoryTags()).toContain('workflow');
      const updated = await engine.updateMemory(memory.id, {
        content: 'Prefers pnpm and Vitest',
        tags: ['workflow', 'testing'],
      });
      expect(updated.content).toContain('Vitest');
      expect(updated.tags).toContain('testing');
    } finally {
      await engine.dispose();
    }
  });

  it('registers and removes web_search with the search setting', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({
      home,
      workspace,
      env: {},
      loadEnvFiles: false,
      loggerStderr: false,
    });

    try {
      expect(engine.tools.has('web_search')).toBe(true);
      expect(engine.getStatus().search).toMatchObject({
        enabled: true,
        provider: 'duckduckgo',
        configured: true,
        hasApiKey: false,
      });

      const disabled = engine.updateSearchSettings({ enabled: false });
      expect(disabled.enabled).toBe(false);
      expect(engine.tools.has('web_search')).toBe(false);
      expect(engine.getRedactedConfig().search.enabled).toBe(false);

      const brave = engine.updateSearchSettings({
        enabled: true,
        provider: 'brave',
        apiKey: 'top-secret',
      });
      expect(brave).toMatchObject({ enabled: true, provider: 'brave', hasApiKey: true });
      expect(engine.tools.has('web_search')).toBe(true);
      expect(engine.getRedactedConfig().search.apiKey).toBe('redacted');

      const cleared = engine.updateSearchSettings({ provider: 'duckduckgo', apiKey: '' });
      expect(cleared.hasApiKey).toBe(false);
      expect(cleared.configured).toBe(true);
    } finally {
      await engine.dispose();
    }
  });

  it('keeps the profile and the offensive posture in sync', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({
      home,
      workspace,
      env: {},
      loadEnvFiles: false,
      loggerStderr: false,
    });

    try {
      expect(engine.config.profile).toBe('dev');
      expect(engine.config.offensive.enabled).toBe(false);

      engine.updateGeneralSettings({ profile: 'offensive' });
      expect(engine.config.profile).toBe('offensive');
      expect(engine.config.offensive.enabled).toBe(true);
      expect(JSON.parse(readFileSync(engine.paths.configFile, 'utf8'))).toMatchObject({
        profile: 'offensive',
        offensive: { enabled: true },
      });

      engine.updateGeneralSettings({ profile: 'dev' });
      expect(engine.config.profile).toBe('dev');
      expect(engine.config.offensive.enabled).toBe(false);

      // The legacy switch still works and moves the profile with it.
      engine.updateGeneralSettings({ offensiveEnabled: true });
      expect(engine.config.profile).toBe('offensive');
      expect(engine.config.offensive.enabled).toBe(true);

      engine.updateGeneralSettings({ offensiveEnabled: false });
      expect(engine.config.profile).toBe('dev');
      expect(engine.config.offensive.enabled).toBe(false);

      // Defensive keeps the gates on, like dev.
      engine.updateGeneralSettings({ profile: 'defensive' });
      expect(engine.config.profile).toBe('defensive');
      expect(engine.config.offensive.enabled).toBe(false);
      expect(JSON.parse(readFileSync(engine.paths.configFile, 'utf8'))).toMatchObject({
        profile: 'defensive',
        offensive: { enabled: false },
      });

      // Answer style is persisted alongside the other general settings.
      engine.updateGeneralSettings({ verbosity: 'concise' });
      expect(engine.config.verbosity).toBe('concise');
      expect(JSON.parse(readFileSync(engine.paths.configFile, 'utf8'))).toMatchObject({
        verbosity: 'concise',
      });
      engine.updateGeneralSettings({ verbosity: 'normal' });
      expect(engine.config.verbosity).toBe('normal');
    } finally {
      await engine.dispose();
    }
  });

  it('scopes memories and skills to the active profile', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({
      home,
      workspace,
      env: {},
      loadEnvFiles: false,
      loggerStderr: false,
    });

    try {
      engine.updateGeneralSettings({ profile: 'dev' });
      await engine.remember('Dev note about the monorepo layout');
      await engine.createSkill({
        name: 'Dev skill',
        description: 'Dev-scoped skill',
        content: 'Run the tests before claiming success.',
      });

      engine.updateGeneralSettings({ profile: 'offensive' });
      await engine.remember('Offensive note about nmap capabilities');
      await engine.createSkill({
        name: 'Offensive skill',
        description: 'Offensive-scoped skill',
        content: 'Enumerate endpoints before testing them.',
      });

      expect(engine.listMemories().map((entry) => entry.content)).toEqual([
        'Offensive note about nmap capabilities',
      ]);
      // Skills stay listed across profiles, annotated with `available`.
      expect(engine.listSkills().map((skill) => skill.name).sort()).toEqual(['Dev skill', 'Offensive skill']);
      expect(engine.listSkills().find((skill) => skill.name === 'Offensive skill')?.available).toBe(true);
      expect(engine.listSkills().find((skill) => skill.name === 'Dev skill')?.available).toBe(false);

      engine.updateGeneralSettings({ profile: 'dev' });
      expect(engine.listMemories().map((entry) => entry.content)).toEqual([
        'Dev note about the monorepo layout',
      ]);
      expect(engine.listSkills().find((skill) => skill.name === 'Dev skill')?.available).toBe(true);
      expect(engine.listSkills().find((skill) => skill.name === 'Offensive skill')?.available).toBe(false);

      // Shared entries stay visible everywhere.
      await engine.remember('Shared note visible in every profile', { profile: 'shared' });
      engine.updateGeneralSettings({ profile: 'defensive' });
      expect(engine.listMemories().map((entry) => entry.content)).toEqual([
        'Shared note visible in every profile',
      ]);
      expect(engine.listSkills().every((skill) => !skill.available)).toBe(true);
    } finally {
      await engine.dispose();
    }
  });

  it('records the creating profile on a session and never rewrites it', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({
      home,
      workspace,
      env: {},
      loadEnvFiles: false,
      loggerStderr: false,
    });

    try {
      const devSession = engine.createSession({ mode: 'build' });
      expect(devSession.profile).toBe('dev');

      engine.updateGeneralSettings({ profile: 'offensive' });
      const offensiveSession = engine.createSession({ mode: 'build' });
      expect(offensiveSession.profile).toBe('offensive');

      engine.updateGeneralSettings({ profile: 'defensive' });
      const defensiveSession = engine.createSession({ mode: 'plan' });
      expect(defensiveSession.profile).toBe('defensive');

      // Switching the active profile must not recolour old conversations: each
      // session keeps the profile it was created in.
      engine.updateGeneralSettings({ profile: 'dev' });
      const byId = new Map(engine.listSessions().map((session) => [session.id, session]));
      expect(byId.get(devSession.id)?.profile).toBe('dev');
      expect(byId.get(offensiveSession.id)?.profile).toBe('offensive');
      expect(byId.get(defensiveSession.id)?.profile).toBe('defensive');
      expect(engine.getSession(offensiveSession.id)?.profile).toBe('offensive');

      // Changing a session's mode also leaves its origin profile alone.
      engine.setSessionMode(offensiveSession.id, 'plan');
      expect(engine.getSession(offensiveSession.id)).toMatchObject({ mode: 'plan', profile: 'offensive' });
    } finally {
      await engine.dispose();
    }
  });

  it('treats a session row without a recorded profile as unknown', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-ws-');
    const engine = await NeroEngine.create({
      home,
      workspace,
      env: {},
      loadEnvFiles: false,
      loggerStderr: false,
    });

    try {
      const session = engine.createSession({ mode: 'build' });
      // Simulate a row written before profiles were stored on sessions.
      engine.sessions.db.run('UPDATE sessions SET profile = NULL WHERE id = ?', session.id);
      expect(engine.getSession(session.id)?.profile).toBeUndefined();
      expect(engine.listSessions().find((entry) => entry.id === session.id)?.profile).toBeUndefined();
    } finally {
      await engine.dispose();
    }
  });
});
