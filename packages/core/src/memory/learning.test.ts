import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LearningService } from './learning.js';
import { MemoryService } from './memory-service.js';
import { UserModelService } from './user-model-service.js';
import { SkillsService } from '../skills/skills-service.js';
import { NeroDatabase } from '../storage/database.js';
import { MemoryStore } from '../storage/memories.js';
import { UserModelStore } from '../storage/user-model.js';
import { SkillStore } from '../storage/skills.js';
import { defaultConfig } from '../config/index.js';
import { createLogger } from '../util/logger.js';
import type { LLMProvider, LLMRequest, NeroConfig, ProviderDelta, StoredMessage } from '../types.js';

const tempDirs: string[] = [];

function tempDir(prefix = 'nero-learning-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Provider stub that answers extraction prompts with canned JSON and records requests. */
function stubProvider(respond: (request: LLMRequest) => string): LLMProvider & { requests: LLMRequest[] } {
  const requests: LLMRequest[] = [];
  return {
    id: 'stub',
    model: 'stub-model',
    supportsEmbeddings: false,
    requests,
    async *stream(request: LLMRequest): AsyncIterable<ProviderDelta> {
      requests.push(request);
      yield { type: 'text', text: respond(request) };
      yield { type: 'done', stopReason: 'stop' };
    },
  };
}

function message(role: StoredMessage['role'], content: string, index: number): StoredMessage {
  return {
    id: `msg_${index}`,
    sessionId: 'ses_test',
    role,
    content,
    createdAt: new Date(2026, 0, 1, 0, index).toISOString(),
  };
}

interface Harness {
  learning: LearningService;
  memory: MemoryService;
  userModel: UserModelService;
  skills: SkillsService;
  config: NeroConfig;
  close: () => void;
}

function harness(overrides: (config: NeroConfig) => void = () => {}): Harness {
  const home = tempDir();
  const workspace = tempDir('nero-ws-');
  const db = new NeroDatabase(':memory:');
  const logger = createLogger({ level: 'error' });
  const config = defaultConfig();
  overrides(config);

  const memory = new MemoryService(new MemoryStore(db), config.memory, logger);
  const userModel = new UserModelService(new UserModelStore(db, path.join(home, 'USER.md')));
  const skills = new SkillsService(
    new SkillStore(db),
    config.skills,
    path.join(home, 'skills'),
    workspace,
    logger,
  );
  const learning = new LearningService({ memory, userModel, skills, config, logger });

  return { learning, memory, userModel, skills, config, close: () => db.db.close() };
}

const MEMORY_JSON = JSON.stringify({
  memories: [{ content: 'User prefers TypeScript strict mode', kind: 'preference', tags: ['typescript'] }],
  user: { name: 'Nara', techStack: ['TypeScript'] },
});

const SKILL_JSON = JSON.stringify({
  create: true,
  name: 'Deploy Guide',
  description: 'How to deploy the desktop app',
  tags: ['deploy'],
  content: `## When to use\nDeploying.\n\n## Prerequisites\nNode.\n\n## Steps\nRun the build.\n\n## Verification\nCheck the artifact.\n\n## Pitfalls\nNone.`,
});

describe('LearningService', () => {
  it('still learns skills when memory capture and the user model are disabled', async () => {
    const h = harness((config) => {
      config.memory.autoCapture = false;
      config.userModel.enabled = false;
      config.skills.autoCreate = true;
      config.skills.autoCreateAfterTools = 3;
    });
    const provider = stubProvider(() => SKILL_JSON);

    try {
      await h.learning.learn({
        sessionId: 'ses_test',
        messages: [message('user', 'deploy the app', 0), message('assistant', 'done', 1)],
        provider,
        toolCount: 5,
        successful: true,
      });

      expect(provider.requests).toHaveLength(1);
      expect(h.skills.get('Deploy Guide')?.source).toBe('auto');
      expect(h.memory.count()).toBe(0);
    } finally {
      h.close();
    }
  });

  it('keeps the newest turns when the transcript exceeds the budget', async () => {
    const h = harness();
    const provider = stubProvider(() => MEMORY_JSON);
    const messages: StoredMessage[] = [];
    for (let index = 0; index < 30; index += 1) {
      messages.push(message('user', `old turn ${index} ${'x'.repeat(2000)}`, index));
    }
    messages.push(message('user', 'NEWEST-TURN-MARKER I prefer pnpm', 99));

    try {
      await h.learning.learn({ sessionId: 'ses_test', messages, provider, toolCount: 0, successful: true });

      const prompt = provider.requests[0]?.messages[0]?.content ?? '';
      expect(prompt).toContain('NEWEST-TURN-MARKER');
      expect(prompt).not.toContain('old turn 0 ');
    } finally {
      h.close();
    }
  });

  it('does not duplicate a memory that only differs by case and punctuation', async () => {
    const h = harness();
    const provider = stubProvider(() =>
      JSON.stringify({ memories: [{ content: 'user prefers typescript strict mode', kind: 'preference' }] }),
    );

    try {
      await h.memory.remember({ content: 'User prefers TypeScript strict mode.', kind: 'preference' });
      expect(h.memory.count()).toBe(1);

      await h.learning.learn({
        sessionId: 'ses_test',
        messages: [message('user', 'I prefer TypeScript strict mode', 0)],
        provider,
        toolCount: 0,
        successful: true,
      });

      expect(h.memory.count()).toBe(1);
    } finally {
      h.close();
    }
  });

  it('skips an auto skill that belongs to another profile', async () => {
    const h = harness((config) => {
      config.memory.autoCapture = false;
      config.userModel.enabled = false;
      config.skills.autoCreate = true;
      config.skills.autoCreateAfterTools = 1;
    });
    h.skills.setProfile('dev');
    const provider = stubProvider(() =>
      JSON.stringify({
        create: true,
        name: 'Recon Pass',
        description: 'How to run a recon pass',
        tags: ['recon'],
        profile: 'offensive',
        content: `## When to use\nRecon.\n\n## Prerequisites\nnmap.\n\n## Steps\nEnumerate.\n\n## Verification\nCheck output.\n\n## Pitfalls\nNone.`,
      }),
    );

    try {
      await h.learning.learn({
        sessionId: 'ses_test',
        messages: [message('user', 'run a recon pass', 0)],
        provider,
        toolCount: 4,
        successful: true,
      });

      // Nothing was created: the work belongs to the offensive profile.
      expect(h.skills.list()).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it('creates an auto skill when its profile matches the active one', async () => {
    const h = harness((config) => {
      config.memory.autoCapture = false;
      config.userModel.enabled = false;
      config.skills.autoCreate = true;
      config.skills.autoCreateAfterTools = 1;
    });
    h.skills.setProfile('offensive');
    const provider = stubProvider(() =>
      JSON.stringify({
        create: true,
        name: 'Recon Pass',
        description: 'How to run a recon pass',
        tags: ['recon'],
        profile: 'offensive',
        content: `## When to use\nRecon.\n\n## Prerequisites\nnmap.\n\n## Steps\nEnumerate.\n\n## Verification\nCheck output.\n\n## Pitfalls\nNone.`,
      }),
    );

    try {
      await h.learning.learn({
        sessionId: 'ses_test',
        messages: [message('user', 'run a recon pass', 0)],
        provider,
        toolCount: 4,
        successful: true,
      });

      const created = h.skills.get('Recon Pass');
      expect(created?.profile).toBe('offensive');
      expect(created?.source).toBe('auto');
    } finally {
      h.close();
    }
  });

  it('never overwrites an imported skill with an auto-extracted one', async () => {
    // Memory capture stays on so this test exercises the skill guard itself
    // rather than the (separately tested) learning gate.
    const h = harness((config) => {
      config.memory.autoCapture = true;
      config.userModel.enabled = true;
      config.skills.autoCreate = true;
      config.skills.autoCreateAfterTools = 1;
    });
    const provider = stubProvider(() => SKILL_JSON);

    try {
      const imported = await h.skills.create({
        name: 'Deploy Guide',
        description: 'Curated deploy guide',
        content: '## When to use\nCurated content that must survive.',
        source: 'imported',
      });

      await h.learning.learn({
        sessionId: 'ses_test',
        messages: [message('user', 'deploy', 0)],
        provider,
        toolCount: 4,
        successful: true,
      });

      const after = h.skills.get('Deploy Guide');
      expect(after?.source).toBe('imported');
      expect(after?.content).toBe(imported.content);
    } finally {
      h.close();
    }
  });

  it('skips learning entirely when the run was unsuccessful', async () => {
    const h = harness();
    const provider = stubProvider(() => MEMORY_JSON);

    try {
      await h.learning.learn({
        sessionId: 'ses_test',
        messages: [message('user', 'remember that I use pnpm', 0)],
        provider,
        toolCount: 0,
        successful: false,
      });

      expect(provider.requests).toHaveLength(0);
      expect(h.memory.count()).toBe(0);
    } finally {
      h.close();
    }
  });
});
