import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NeroEngine } from '../engine/engine.js';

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
      expect(status.version).toBe('0.1.0');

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
    } finally {
      await engine.dispose();
    }

    expect(existsSync(path.join(home, 'nero.db'))).toBe(true);
  });
});
