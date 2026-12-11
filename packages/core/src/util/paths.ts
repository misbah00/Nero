import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface NeroPaths {
  home: string;
  configFile: string;
  databaseFile: string;
  skillsDir: string;
  logsDir: string;
  checkpointsDir: string;
  screenshotsDir: string;
  /** Files downloaded from messaging channels and attached to messages. */
  attachmentsDir: string;
  userModelFile: string;
  /** OAuth tokens and client registrations for remote MCP servers. */
  mcpAuthFile: string;
  workspace: string;
}

export function expandHome(input: string): string {
  if (input === '~') return os.homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function resolveNeroPaths(options: { home?: string; workspace?: string } = {}): NeroPaths {
  const rawHome = options.home ?? process.env.NERO_HOME ?? '~/.nero';
  const home = path.resolve(expandHome(rawHome));
  const workspace = path.resolve(expandHome(options.workspace ?? process.env.NERO_WORKSPACE ?? process.cwd()));
  return {
    home,
    configFile: path.join(home, 'config.json'),
    databaseFile: path.join(home, 'nero.db'),
    skillsDir: path.join(home, 'skills'),
    logsDir: path.join(home, 'logs'),
    checkpointsDir: path.join(home, 'checkpoints'),
    screenshotsDir: path.join(home, 'screenshots'),
    attachmentsDir: path.join(home, 'attachments'),
    userModelFile: path.join(home, 'USER.md'),
    mcpAuthFile: path.join(home, 'mcp-auth.json'),
    workspace,
  };
}

export function ensureNeroDirs(paths: NeroPaths): void {
  for (const dir of [
    paths.home,
    paths.skillsDir,
    paths.logsDir,
    paths.checkpointsDir,
    paths.screenshotsDir,
    paths.attachmentsDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.join(paths.workspace, '.nero'), { recursive: true });
}

/** Resolve a user/model-provided path and keep it inside the workspace. */
export function resolveWorkspacePath(workspace: string, input: string): { absolute: string; relative: string } {
  const absolute = path.resolve(workspace, expandHome(input));
  const relative = path.relative(workspace, absolute);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Path is outside the workspace: ${input}`);
  }
  return { absolute, relative: relative || '.' };
}

export function isInsideWorkspace(workspace: string, absolute: string): boolean {
  const relative = path.relative(workspace, absolute);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function relativeTo(workspace: string, absolute: string): string {
  const relative = path.relative(workspace, absolute);
  return relative && !relative.startsWith('..') ? relative : absolute;
}
