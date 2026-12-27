import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, ApprovalRequest } from '../types.js';
import { NeroEngine } from '../engine/engine.js';

const tempDirs: string[] = [];

function tempDir(prefix = 'nero-agent-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sse(chunks: unknown[]): Response {
  const body = [
    ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
    'data: [DONE]\n\n',
  ].join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function toolCall(id: string, name: string, args: Record<string, unknown>): unknown {
  return {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id,
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
  };
}

function finish(reason: string): unknown {
  return { choices: [{ index: 0, delta: {}, finish_reason: reason }] };
}

function text(value: string): unknown {
  return { choices: [{ index: 0, delta: { content: value } }] };
}

/**
 * The engine also calls the embeddings endpoint when memory search runs, so the
 * mock must answer both endpoints and only advance the chat script for chat calls.
 */
function mockProvider(responses: Array<() => Response>): ReturnType<typeof vi.fn> {
  let chatCalls = 0;
  return vi.fn(async (input: string) => {
    if (input.includes('/embeddings')) {
      return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const responder = responses[Math.min(chatCalls, responses.length - 1)];
    chatCalls += 1;
    return responder!();
  });
}

async function collect(iterator: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of iterator) events.push(event);
  return events;
}

async function createEngine(home: string, workspace: string): Promise<NeroEngine> {
  return NeroEngine.create({
    home,
    workspace,
    env: {
      OPENAI_API_KEY: 'test-key',
      OPENAI_BASE_URL: 'http://mock.local/v1',
      NERO_AUTO_MEMORY: 'false',
      NERO_AUTO_SKILLS: 'false',
    },
    loadEnvFiles: false,
    loggerStderr: false,
  });
}

describe('agent mode enforcement', () => {
  it('asks before writing in plan mode and obeys a denial', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([
          toolCall('call_write', 'write_file', { path: 'note.txt', content: 'hello' }),
          finish('tool_calls'),
        ]),
        () => sse([text('Write was denied.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    const approvals: ApprovalRequest[] = [];
    try {
      const session = engine.createSession({ mode: 'plan', workspace });
      const events = await collect(
        engine.chat('Create note.txt with hello', {
          sessionId: session.id,
          mode: 'plan',
          learn: false,
          approve: async (request) => {
            approvals.push(request);
            return false;
          },
        }),
      );

      expect(approvals).toHaveLength(1);
      expect(approvals[0]).toMatchObject({ action: 'write', key: 'write:note.txt' });
      expect(approvals[0]?.diff).toContain('+hello');
      expect(existsSync(path.join(workspace, 'note.txt'))).toBe(false);

      const toolResult = events.find((event) => event.type === 'tool-result');
      expect(toolResult).toMatchObject({ type: 'tool-result', name: 'write_file', isError: true });
      expect(events.at(-1)?.type).toBe('done');
    } finally {
      await engine.dispose();
    }
  });

  it('writes automatically in build mode and reports the tool result', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([
          toolCall('call_write', 'write_file', { path: 'note.txt', content: 'ship it' }),
          finish('tool_calls'),
        ]),
        () => sse([text('Done.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    try {
      const session = engine.createSession({ mode: 'build', workspace });
      const events = await collect(
        engine.chat('Create note.txt with ship it', {
          sessionId: session.id,
          mode: 'build',
          learn: false,
          approve: async () => false,
        }),
      );

      expect(readFileSync(path.join(workspace, 'note.txt'), 'utf8')).toBe('ship it');
      expect(events.find((event) => event.type === 'tool-result')).toMatchObject({
        type: 'tool-result',
        name: 'write_file',
        isError: false,
      });
      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({ type: 'done', content: 'Done.', stopReason: 'complete' });
    } finally {
      await engine.dispose();
    }
  });

  it('always asks before high-risk shell commands, even in build mode', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([
          toolCall('call_bash', 'bash', { command: 'rm -rf /' }),
          finish('tool_calls'),
        ]),
        () => sse([text('Command was denied.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    const approvals: ApprovalRequest[] = [];
    try {
      const session = engine.createSession({ mode: 'build', workspace });
      await collect(
        engine.chat('Clean up', {
          sessionId: session.id,
          mode: 'build',
          learn: false,
          approve: async (request) => {
            approvals.push(request);
            return false;
          },
        }),
      );

      expect(approvals).toHaveLength(1);
      expect(approvals[0]).toMatchObject({ action: 'command', risk: 'high' });
    } finally {
      await engine.dispose();
    }
  });

  it('skips the high-risk shell approval in build mode when the offensive posture is on', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([
          toolCall('call_bash', 'bash', { command: 'dd if=/dev/zero of=/dev/null bs=1 count=1' }),
          finish('tool_calls'),
        ]),
        () => sse([text('Command ran.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    const approvals: ApprovalRequest[] = [];
    try {
      engine.updateGeneralSettings({ offensiveEnabled: true });
      const session = engine.createSession({ mode: 'build', workspace });
      await collect(
        engine.chat('Clean up', {
          sessionId: session.id,
          mode: 'build',
          learn: false,
          approve: async (request) => {
            approvals.push(request);
            return false;
          },
        }),
      );

      expect(approvals).toHaveLength(0);
    } finally {
      await engine.dispose();
    }
  });

  it('sends only the profile instructions to the model', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    writeFileSync(path.join(workspace, 'AGENTS.md'), '# DEV BRIEF MARKER\n');
    writeFileSync(path.join(workspace, 'NERO.md'), '# OFFENSIVE POSTURE MARKER\n');

    const bodies: string[] = [];
    const provider = mockProvider([
      () => sse([text('ok'), finish('stop')]),
      () => sse([text('ok'), finish('stop')]),
      () => sse([text('ok'), finish('stop')]),
    ]);
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (!String(input).includes('/embeddings')) bodies.push(String(init?.body ?? ''));
      return provider(input, init);
    });

    const engine = await createEngine(home, workspace);
    try {
      const devSession = engine.createSession({ mode: 'build', workspace });
      await collect(engine.chat('hello', { sessionId: devSession.id, mode: 'build', learn: false }));
      expect(bodies[0]).toContain('DEV BRIEF MARKER');
      expect(bodies[0]).not.toContain('OFFENSIVE POSTURE MARKER');

      engine.updateGeneralSettings({ profile: 'offensive' });
      const offensiveSession = engine.createSession({ mode: 'build', workspace });
      await collect(engine.chat('hello', { sessionId: offensiveSession.id, mode: 'build', learn: false }));
      expect(bodies[1]).toContain('OFFENSIVE POSTURE MARKER');
      expect(bodies[1]).not.toContain('DEV BRIEF MARKER');

      writeFileSync(path.join(workspace, 'NERO-DEFENSIVE.md'), '# DEFENSIVE POSTURE MARKER\n');
      engine.updateGeneralSettings({ profile: 'defensive' });
      const defensiveSession = engine.createSession({ mode: 'build', workspace });
      await collect(engine.chat('hello', { sessionId: defensiveSession.id, mode: 'build', learn: false }));
      expect(bodies[2]).toContain('DEFENSIVE POSTURE MARKER');
      expect(bodies[2]).not.toContain('DEV BRIEF MARKER');
      expect(bodies[2]).not.toContain('OFFENSIVE POSTURE MARKER');
    } finally {
      await engine.dispose();
    }
  });

  it('restores changed files and removes new files when undoing the last run', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    writeFileSync(path.join(workspace, 'note.txt'), 'original content\n');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([
          toolCall('call_edit', 'write_file', { path: 'note.txt', content: 'rewritten content\n' }),
          finish('tool_calls'),
        ]),
        () => sse([
          toolCall('call_new', 'write_file', { path: 'fresh.txt', content: 'brand new\n' }),
          finish('tool_calls'),
        ]),
        () => sse([text('Done.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    try {
      const session = engine.createSession({ mode: 'build', workspace });
      await collect(
        engine.chat('Rewrite note and add fresh', {
          sessionId: session.id,
          mode: 'build',
          learn: false,
          approve: async () => true,
        }),
      );

      expect(readFileSync(path.join(workspace, 'note.txt'), 'utf8')).toBe('rewritten content\n');
      expect(readFileSync(path.join(workspace, 'fresh.txt'), 'utf8')).toBe('brand new\n');
      expect(engine.getLastRun(session.id)?.files.sort()).toEqual(['fresh.txt', 'note.txt']);

      const result = await engine.undoLastRun(session.id);
      expect(result?.failed).toEqual([]);
      expect(result?.files.sort()).toEqual(['fresh.txt', 'note.txt']);
      expect(readFileSync(path.join(workspace, 'note.txt'), 'utf8')).toBe('original content\n');
      expect(existsSync(path.join(workspace, 'fresh.txt'))).toBe(false);
      expect(engine.getLastRun(session.id)).toBeUndefined();
    } finally {
      await engine.dispose();
    }
  });

  it('remembers approved writes for the session and skips the prompt', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([
          toolCall('call_first', 'write_file', { path: 'note.txt', content: 'first' }),
          finish('tool_calls'),
        ]),
        () => sse([text('First done.'), finish('stop')]),
        () => sse([
          toolCall('call_second', 'write_file', { path: 'note.txt', content: 'second' }),
          finish('tool_calls'),
        ]),
        () => sse([text('Second done.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    let prompts = 0;
    try {
      const session = engine.createSession({ mode: 'plan', workspace });
      await collect(
        engine.chat('Write note', {
          sessionId: session.id,
          mode: 'plan',
          learn: false,
          approve: async () => {
            prompts += 1;
            return { approved: true, scope: 'session' };
          },
        }),
      );
      expect(prompts).toBe(1);
      expect(engine.listApprovalRules(session.id, workspace)).toHaveLength(1);
      expect(engine.listApprovalRules(session.id, workspace)[0]).toMatchObject({
        scope: 'session',
        key: 'write:note.txt',
      });

      await collect(
        engine.chat('Write note again', {
          sessionId: session.id,
          mode: 'plan',
          learn: false,
          approve: async () => {
            prompts += 1;
            return true;
          },
        }),
      );
      expect(prompts).toBe(1);
      expect(readFileSync(path.join(workspace, 'note.txt'), 'utf8')).toBe('second');

      expect(engine.clearApprovalRules({ scope: 'session', subject: session.id })).toBe(1);
      expect(engine.listApprovalRules(session.id, workspace)).toHaveLength(0);
    } finally {
      await engine.dispose();
    }
  });
});

describe('provider retries', () => {
  it('emits stream-reset before retrying so partial deltas are not duplicated', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        // First attempt streams a partial reply, then fails with a retryable error.
        () => sse([text('Draft answer. '), { error: { message: 'Provider stream error' } }]),
        // Retry starts from scratch and completes the reply.
        () => sse([text('Draft answer. Final.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    try {
      const session = engine.createSession({ mode: 'build', workspace });
      const events = await collect(
        engine.chat('Answer me', {
          sessionId: session.id,
          learn: false,
          approve: async () => true,
        }),
      );

      const resetIndex = events.findIndex((event) => event.type === 'stream-reset');
      expect(resetIndex).toBeGreaterThanOrEqual(0);
      expect(events[resetIndex]).toMatchObject({ type: 'stream-reset', attempt: 1 });
      expect(events.some((event) => event.type === 'error')).toBe(false);

      // Deltas the UI would keep: everything after the reset replaces the draft.
      const before = events
        .slice(0, resetIndex)
        .filter((event): event is Extract<AgentEvent, { type: 'text-delta' }> => event.type === 'text-delta')
        .map((event) => event.text)
        .join('');
      const after = events
        .slice(resetIndex + 1)
        .filter((event): event is Extract<AgentEvent, { type: 'text-delta' }> => event.type === 'text-delta')
        .map((event) => event.text)
        .join('');
      expect(before).toBe('Draft answer. ');
      expect(after).toBe('Draft answer. Final.');
      expect(after).not.toContain('Draft answer. Draft');

      // The persisted transcript holds the final reply once.
      const stored = engine.getMessages(session.id).filter((message) => message.role === 'assistant');
      expect(stored).toHaveLength(1);
      expect(stored[0]?.content).toBe('Draft answer. Final.');
    } finally {
      await engine.dispose();
    }
  });

  it('does not emit stream-reset when the failed attempt produced no output', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([
        () => sse([{ error: { message: 'Provider stream error' } }]),
        () => sse([text('Clean retry.'), finish('stop')]),
      ]),
    );

    const engine = await createEngine(home, workspace);
    try {
      const session = engine.createSession({ mode: 'build', workspace });
      const events = await collect(
        engine.chat('Answer me', {
          sessionId: session.id,
          learn: false,
          approve: async () => true,
        }),
      );
      expect(events.some((event) => event.type === 'stream-reset')).toBe(false);
      const done = events.find((event) => event.type === 'done');
      expect(done).toMatchObject({ type: 'done', content: 'Clean retry.' });
    } finally {
      await engine.dispose();
    }
  });
});

describe('message attachments', () => {
  it('extracts files, persists metadata and sends only text context to the model', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    const bodies: Array<Record<string, unknown>> = [];
    const image = path.join(workspace, 'diagram.png');
    writeFileSync(
      image,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    const notes = path.join(workspace, 'notes.txt');
    writeFileSync(notes, 'the secret word is PINEAPPLE');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input.includes('/embeddings')) {
          return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        const serialized = JSON.stringify(body);
        if (serialized.includes('Describe this image')) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: 'A pixel diagram.' } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return sse([text('I read both attachments.'), finish('stop')]);
      }),
    );

    let engine = await createEngine(home, workspace);
    let sessionId = '';
    try {
      engine.updateVisionSettings({ enabled: true, provider: 'openai', model: 'vision-test' });
      const session = engine.createSession({ mode: 'build', workspace });
      sessionId = session.id;
      const events = await collect(
        engine.chat('', {
          sessionId,
          learn: false,
          approve: async () => true,
          attachments: [{ path: notes }, { path: image }],
        }),
      );
      expect(events.some((event) => event.type === 'error')).toBe(false);

      const stored = engine.getMessages(sessionId);
      expect(stored[0]).toMatchObject({
        role: 'user',
        content: 'Please analyze the attached file(s).',
      });
      expect(stored[0]?.attachments).toHaveLength(2);
      expect(stored[0]?.attachments?.[0]).toMatchObject({
        name: 'notes.txt',
        kind: 'text',
        mimeType: 'text/plain',
      });
      expect(stored[0]?.attachments?.[0]?.content).toContain('PINEAPPLE');
      expect(stored[0]?.attachments?.[1]).toMatchObject({
        name: 'diagram.png',
        kind: 'image',
        mimeType: 'image/png',
      });
      expect(stored[0]?.attachments?.[1]?.content).toBe('A pixel diagram.');

      const chatBody = bodies.at(-1);
      const messages = (chatBody?.messages ?? []) as Array<{ role: string; content: string }>;
      const userTurn = messages.filter((message) => message.role === 'user').at(-1);
      expect(userTurn?.content).toContain('<attachments>');
      expect(userTurn?.content).toContain('PINEAPPLE');
      expect(userTurn?.content).toContain('A pixel diagram.');
      expect(JSON.stringify(chatBody)).not.toContain('iVBOR');
      expect(engine.getSession(sessionId)?.title).toContain('notes.txt');
    } finally {
      await engine.dispose();
    }

    engine = await createEngine(home, workspace);
    try {
      const reopened = engine.getMessages(sessionId);
      expect(reopened[0]?.attachments?.[0]?.name).toBe('notes.txt');
      expect(reopened[0]?.attachments?.[1]?.content).toBe('A pixel diagram.');
      expect(reopened[0]?.content).toBe('Please analyze the attached file(s).');
    } finally {
      await engine.dispose();
    }
  });

  it('reports attachment errors without appending a user message', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-agent-ws-');
    vi.stubGlobal(
      'fetch',
      mockProvider([() => sse([text('unused'), finish('stop')])]),
    );
    const engine = await createEngine(home, workspace);
    try {
      const session = engine.createSession({ mode: 'build', workspace });
      const events = await collect(
        engine.chat('', {
          sessionId: session.id,
          learn: false,
          approve: async () => true,
          attachments: [{ path: path.join(workspace, 'missing.txt') }],
        }),
      );
      expect(events.find((event) => event.type === 'error')).toMatchObject({
        type: 'error',
        message: expect.stringContaining('not found'),
      });
      expect(engine.getMessages(session.id)).toHaveLength(0);
    } finally {
      await engine.dispose();
    }
  });
});
