import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileTools } from './fs-tools.js';
import type { ToolContext } from './types.js';
import { createLogger } from '../util/logger.js';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nero-tools-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function context(workspace: string): ToolContext {
  return {
    workspace,
    mode: 'build',
    sessionId: 'ses_test',
    source: { channel: 'cli' },
    signal: new AbortController().signal,
    approve: async () => true,
    logger: createLogger(),
  } as unknown as ToolContext;
}

const tools = new Map(createFileTools().map((tool) => [tool.definition.name, tool]));

async function run(name: string, args: unknown, ctx: ToolContext): Promise<string> {
  const tool = tools.get(name);
  if (!tool) throw new Error(`missing tool ${name}`);
  const result = await tool.execute(args, ctx);
  return typeof result === 'string' ? result : result.content;
}

describe('file tools', () => {
  it('writes, reads and edits files with literal replacements', async () => {
    const workspace = tempDir();
    const ctx = context(workspace);

    await run('write_file', { path: 'src/app.ts', content: 'const price = "$&";\nexport {};\n' }, ctx);
    const read = await run('read_file', { path: 'src/app.ts' }, ctx);
    expect(read).toContain('const price = "$&";');

    await run(
      'edit_file',
      {
        path: 'src/app.ts',
        old_string: 'const price = "$&";',
        new_string: 'const price = "$& and $1 and $$";',
      },
      ctx,
    );
    const updated = await run('read_file', { path: 'src/app.ts' }, ctx);
    expect(updated).toContain('const price = "$& and $1 and $$";');
  });

  it('rejects edits when old_string is ambiguous', async () => {
    const workspace = tempDir();
    writeFileSync(path.join(workspace, 'dup.txt'), 'x\nx\n');
    await expect(
      run('edit_file', { path: 'dup.txt', old_string: 'x', new_string: 'y' }, context(workspace)),
    ).rejects.toThrow(/matches 2 times/);
  });

  it('keeps paths inside the workspace', async () => {
    const workspace = tempDir();
    await expect(run('read_file', { path: '../etc/passwd' }, context(workspace))).rejects.toThrow(
      /outside the workspace/,
    );
    await expect(run('write_file', { path: '/tmp/evil.txt', content: 'x' }, context(workspace))).rejects.toThrow(
      /outside the workspace/,
    );
  });

  it('lists and greps workspace files', async () => {
    const workspace = tempDir();
    const ctx = context(workspace);
    await run('write_file', { path: 'src/a.ts', content: 'export const hello = 1;\n' }, ctx);
    await run('write_file', { path: 'src/b.ts', content: 'export const bye = 2;\n' }, ctx);
    await run('write_file', { path: 'node_modules/ignored.ts', content: 'hello\n' }, ctx);

    const listing = await run('list_files', { path: '.', depth: 3 }, ctx);
    expect(listing).toContain('a.ts');
    expect(listing).not.toContain('node_modules');

    const matches = await run('grep', { pattern: 'hello', path: 'src', include: '**/*.ts' }, ctx);
    expect(matches).toContain('a.ts:1');

    const globbed = await run('glob', { pattern: 'src/*.ts' }, ctx);
    expect(globbed).toContain('src/a.ts');
    expect(globbed).toContain('src/b.ts');
  });
});
