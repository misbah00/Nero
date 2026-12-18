import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readProjectInstructions } from './context.js';

const tempDirs: string[] = [];

function tempWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nero-context-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readProjectInstructions', () => {
  it('loads only AGENTS.md for the dev profile', async () => {
    const workspace = tempWorkspace();
    writeFileSync(path.join(workspace, 'AGENTS.md'), '# Dev brief\n');
    writeFileSync(path.join(workspace, 'NERO.md'), '# Offensive posture\n');

    const dev = await readProjectInstructions(workspace, 'dev');
    expect(dev).toContain('AGENTS.md');
    expect(dev).not.toContain('NERO.md');
  });

  it('loads only NERO.md for the offensive profile', async () => {
    const workspace = tempWorkspace();
    writeFileSync(path.join(workspace, 'AGENTS.md'), '# Dev brief\n');
    writeFileSync(path.join(workspace, 'NERO.md'), '# Offensive posture\n');

    const offensive = await readProjectInstructions(workspace, 'offensive');
    expect(offensive).toContain('NERO.md');
    expect(offensive).not.toContain('AGENTS.md');
  });

  it('loads only NERO-DEFENSIVE.md for the defensive profile', async () => {
    const workspace = tempWorkspace();
    writeFileSync(path.join(workspace, 'AGENTS.md'), '# Dev brief\n');
    writeFileSync(path.join(workspace, 'NERO.md'), '# Offensive posture\n');
    writeFileSync(path.join(workspace, 'NERO-DEFENSIVE.md'), '# Defensive posture\n');

    const defensive = await readProjectInstructions(workspace, 'defensive');
    expect(defensive).toContain('NERO-DEFENSIVE.md');
    expect(defensive).not.toContain('AGENTS.md');
    expect(defensive).not.toContain('NERO.md');
  });

  it('defaults to the dev profile', async () => {
    const workspace = tempWorkspace();
    writeFileSync(path.join(workspace, 'AGENTS.md'), '# Dev brief\n');
    writeFileSync(path.join(workspace, 'NERO.md'), '# Offensive posture\n');

    const out = await readProjectInstructions(workspace);
    expect(out).toContain('AGENTS.md');
    expect(out).not.toContain('NERO.md');
  });

  it('still loads .nero/ instructions for both profiles', async () => {
    const workspace = tempWorkspace();
    writeFileSync(path.join(workspace, 'AGENTS.md'), '# Dev brief\n');
    writeFileSync(path.join(workspace, 'NERO.md'), '# Offensive posture\n');
    mkdirSync(path.join(workspace, '.nero'), { recursive: true });
    writeFileSync(path.join(workspace, '.nero', 'instructions.md'), '# Shared rules\n');

    const dev = await readProjectInstructions(workspace, 'dev');
    const offensive = await readProjectInstructions(workspace, 'offensive');
    expect(dev).toContain('.nero/instructions.md');
    expect(offensive).toContain('.nero/instructions.md');
  });
});
