import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../util/logger.js';
import { defaultConfig } from '../config/index.js';
import { MemoryService } from '../memory/memory-service.js';
import { SkillsService } from '../skills/skills-service.js';
import { NeroDatabase } from './database.js';
import { MemoryStore } from './memories.js';
import { SkillStore } from './skills.js';

const tempDirs: string[] = [];

function tempDir(prefix = 'nero-scope-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness() {
  const home = tempDir();
  const workspace = tempDir('nero-scope-ws-');
  const db = new NeroDatabase(':memory:');
  const logger = createLogger({ level: 'error' });
  const config = defaultConfig();
  const memory = new MemoryService(new MemoryStore(db), config.memory, logger);
  const skills = new SkillsService(
    new SkillStore(db),
    config.skills,
    path.join(home, 'skills'),
    workspace,
    logger,
  );
  return { memory, skills, close: () => db.db.close() };
}

describe('profile scoping', () => {
  it('keeps memories of one profile out of another', async () => {
    const { memory, close } = harness();
    try {
      memory.setProfile('dev');
      await memory.remember({ content: 'Dev memory about TypeScript strict mode' });
      memory.setProfile('offensive');
      await memory.remember({ content: 'Offensive memory about nmap SYN scans' });

      memory.setProfile('dev');
      const devList = memory.list();
      expect(devList.map((entry) => entry.content)).toEqual(['Dev memory about TypeScript strict mode']);
      expect(devList[0]?.profile).toBe('dev');

      memory.setProfile('offensive');
      const offensiveList = memory.list();
      expect(offensiveList.map((entry) => entry.content)).toEqual(['Offensive memory about nmap SYN scans']);

      memory.setProfile('defensive');
      expect(memory.list()).toHaveLength(0);
    } finally {
      close();
    }
  });

  it('shows shared memories in every profile', async () => {
    const { memory, close } = harness();
    try {
      await memory.remember({ content: 'Shared fact visible everywhere', profile: 'shared' });
      for (const profile of ['dev', 'offensive', 'defensive'] as const) {
        memory.setProfile(profile);
        expect(memory.list().map((entry) => entry.content)).toEqual(['Shared fact visible everywhere']);
      }
    } finally {
      close();
    }
  });

  it('scopes keyword search to the active profile', async () => {
    const { memory, close } = harness();
    try {
      memory.setProfile('dev');
      await memory.remember({ content: 'deployment checklist for the desktop app' });
      memory.setProfile('offensive');
      await memory.remember({ content: 'deployment checklist for the target host' });

      memory.setProfile('dev');
      const devHits = await memory.search('deployment checklist');
      expect(devHits.map((entry) => entry.content)).toEqual(['deployment checklist for the desktop app']);

      memory.setProfile('offensive');
      const offensiveHits = await memory.search('deployment checklist');
      expect(offensiveHits.map((entry) => entry.content)).toEqual(['deployment checklist for the target host']);
    } finally {
      close();
    }
  });

  it('files skills under the profile directory and annotates the off-profile ones', async () => {
    const { skills, close } = harness();
    try {
      skills.setProfile('dev');
      const devSkill = await skills.create({
        name: 'Dev workflow',
        description: 'How to work on the monorepo',
        content: 'Run the tests before claiming success.',
      });
      expect(devSkill.profile).toBe('dev');
      expect(devSkill.path).toContain(path.join('skills', 'dev', 'dev-workflow'));

      skills.setProfile('offensive');
      const offensiveSkill = await skills.create({
        name: 'Offensive workflow',
        description: 'How to run a recon pass',
        content: 'Enumerate endpoints before testing them.',
      });
      expect(offensiveSkill.profile).toBe('offensive');
      expect(offensiveSkill.path).toContain(path.join('skills', 'offensive', 'offensive-workflow'));

      // Every skill stays listed; the off-profile one is marked unavailable.
      skills.setProfile('dev');
      const devView = skills.list();
      expect(devView.map((skill) => skill.name).sort()).toEqual(['Dev workflow', 'Offensive workflow']);
      expect(devView.find((skill) => skill.name === 'Dev workflow')?.available).toBe(true);
      expect(devView.find((skill) => skill.name === 'Offensive workflow')?.available).toBe(false);
      expect(skills.listAvailable().map((skill) => skill.name)).toEqual(['Dev workflow']);
      expect(skills.get('Offensive workflow')).toBeUndefined();
      expect(skills.getAny('Offensive workflow')?.available).toBe(false);

      skills.setProfile('offensive');
      expect(skills.listAvailable().map((skill) => skill.name)).toEqual(['Offensive workflow']);
    } finally {
      close();
    }
  });

  it('lets the same skill name exist in two profiles', async () => {
    const { skills, close } = harness();
    try {
      skills.setProfile('dev');
      const devSkill = await skills.create({
        name: 'Shared name',
        description: 'Dev variant',
        content: 'Dev content for the shared name.',
      });
      skills.setProfile('offensive');
      const offensiveSkill = await skills.create({
        name: 'Shared name',
        description: 'Offensive variant',
        content: 'Offensive content for the shared name.',
      });

      expect(devSkill.id).not.toBe(offensiveSkill.id);
      expect(skills.get('Shared name')?.description).toBe('Offensive variant');
      skills.setProfile('dev');
      expect(skills.get('Shared name')?.description).toBe('Dev variant');
    } finally {
      close();
    }
  });

  it('refuses to create a skill for another profile', async () => {
    const { skills, close } = harness();
    try {
      skills.setProfile('dev');
      await expect(
        skills.create({
          name: 'Offensive only',
          description: 'Should not be created in dev',
          content: 'Recon steps.',
          profile: 'offensive',
        }),
      ).rejects.toThrow(/active profile is dev/);

      // The active profile itself is fine, and so is the shared pool.
      const devSkill = await skills.create({
        name: 'Dev only',
        description: 'Fine in dev',
        content: 'Run the tests.',
        profile: 'dev',
      });
      expect(devSkill.profile).toBe('dev');
      const shared = await skills.create({
        name: 'Shared only',
        description: 'Fine everywhere',
        content: 'Shared steps.',
        profile: 'shared',
      });
      expect(shared.profile).toBe('shared');
    } finally {
      close();
    }
  });

  it('treats skills sitting directly in the home skills dir as shared', async () => {
    const { skills, close } = harness();
    try {
      skills.setProfile('dev');
      const shared = await skills.create({
        name: 'Legacy skill',
        description: 'Predates profiles',
        content: 'Legacy content.',
        profile: 'shared',
      });
      expect(shared.profile).toBe('shared');
      expect(shared.path).toContain(path.join('skills', 'legacy-skill'));

      for (const profile of ['dev', 'offensive', 'defensive'] as const) {
        skills.setProfile(profile);
        expect(skills.listAvailable().map((skill) => skill.name)).toEqual(['Legacy skill']);
      }
    } finally {
      close();
    }
  });
});
