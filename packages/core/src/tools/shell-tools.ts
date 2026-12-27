import { spawn } from 'node:child_process';
import { ToolError } from '../util/errors.js';
import { truncate } from '../util/text.js';
import { objectSchema, optionalBoolean, optionalNumber, optionalString, recordArgs, requiredString } from './args.js';
import { requireApproval, type Tool } from './types.js';
import { sanitizeChildEnv, detectDestructive, recordDestructiveCommand } from './shell-hygiene.js';

const DANGEROUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME)(\s|$)/, reason: 'recursive delete of root/home' },
  { pattern: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'formatting a filesystem' },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\//, reason: 'writing raw disk devices' },
  { pattern: /\bshutdown\b|\breboot\b|\bpoweroff\b/, reason: 'shutting down the machine' },
  { pattern: /:\(\)\s*\{[^\n]*\};?\s*:/, reason: 'fork bomb' },
  { pattern: />\s*\/dev\/(sd|nvme|disk)/, reason: 'overwriting a disk device' },
];

export const bashTool: Tool = {
  readOnly: false,
  definition: {
    name: 'bash',
    description:
      'Execute a shell command in the workspace and return stdout/stderr plus the exit code. Use for tests, builds, package managers and git. In plan mode this requires user approval.',
    parameters: objectSchema(
      {
        command: { type: 'string', description: 'Shell command to execute.' },
        timeout_ms: {
          type: 'number',
          description: 'Timeout in milliseconds (default 120000, max 600000).',
        },
      },
      ['command'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const command = requiredString(input, 'command', 30_000);
    const timeoutMs = Math.min(Math.max(optionalNumber(input, 'timeout_ms', 120_000) ?? 120_000, 1000), 600_000);

    const danger = DANGEROUS_PATTERNS.find(({ pattern }) => pattern.test(command));
    await requireApproval(context, {
      action: 'command',
      key: `command:${command}`,
      summary: truncate(command, 180),
      detail: danger ? `Potentially destructive command (${danger.reason}).` : `Working directory: ${context.workspace}`,
      risk: danger ? 'high' : 'medium',
    });

    // Hygiene, not a gate: keep Nero/host secrets out of the child env and
    // snapshot workspace state + append a rollback line for destructive commands.
    const destructive = detectDestructive(command);
    const audit = destructive
      ? await recordDestructiveCommand({ workspace: context.workspace, command, reason: destructive.reason })
      : null;
    const childEnv = sanitizeChildEnv(process.env, {
      NERO_SESSION_ID: context.sessionId,
      NERO_WORKSPACE: context.workspace,
      TERM: process.env.TERM ?? 'dumb',
    });

    return new Promise<string>((resolve, reject) => {
      const isWindows = process.platform === 'win32';
      const shell = isWindows ? process.env.ComSpec ?? 'cmd.exe' : '/bin/bash';
      const shellArgs = isWindows ? ['/d', '/s', '/c', command] : ['-lc', command];

      const child = spawn(shell, shellArgs, {
        cwd: context.workspace,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: !isWindows,
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;
      const maxOutput = 60_000;

      const killTree = () => {
        if (settled) return;
        try {
          if (!isWindows && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // already gone
          }
        }
      };

      const timeout = setTimeout(() => {
        timedOut = true;
        killTree();
      }, timeoutMs);

      const onAbort = () => {
        killTree();
      };
      context.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < maxOutput) stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < maxOutput) stderr += chunk.toString('utf8');
      });

      const finish = (code: number | null, signal: NodeJS.Signals | null, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        context.signal.removeEventListener('abort', onAbort);

        if (context.signal.aborted) {
          reject(new Error('Command cancelled by user.'));
          return;
        }
        if (error && !timedOut) {
          reject(error);
          return;
        }

        const sections: string[] = [];
        if (stdout.trim()) sections.push(stdout.trim());
        if (stderr.trim()) sections.push(`[stderr]\n${stderr.trim()}`);
        if (timedOut) sections.push(`[timed out after ${timeoutMs}ms]`);
        if (code !== null && code !== 0 && !timedOut) sections.push(`[exit code ${code}${signal ? `, signal ${signal}` : ''}]`);
        if (!sections.length) sections.push('(no output)');

        if (audit?.snapshots.length) sections.push(`[loot/orig] ${audit.snapshots.length} file(s) snapshotted; rollback: ${audit.rollback}`);
        if (audit && !audit.snapshots.length) sections.push(`[CHANGES] ${audit.changesPath}`);
        const output = truncate(sections.join('\n\n'), 60_000, '\n… [output truncated]');
        resolve(output);
      };

      child.on('error', (error) => finish(null, null, error));
      child.on('close', (code, signal) => finish(code, signal));
    });
  },
};

export const gitStatusTool: Tool = {
  readOnly: true,
  definition: {
    name: 'git_status',
    description: 'Show git branch and working-tree status (porcelain). Read-only.',
    parameters: objectSchema({}, []),
  },
  async execute(_args, context) {
    const result = await runGit(context.workspace, ['status', '--short', '--branch']);
    if (!result.ok) return result.output;
    return result.output.trim() ? result.output.trim() : 'Working tree clean.';
  },
};

export const gitDiffTool: Tool = {
  readOnly: true,
  definition: {
    name: 'git_diff',
    description: 'Show the current git diff, optionally staged and/or limited to a path. Read-only.',
    parameters: objectSchema(
      {
        staged: { type: 'boolean', description: 'Show staged changes (git diff --staged).' },
        path: { type: 'string', description: 'Optional file/directory path relative to the workspace.' },
      },
      [],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const staged = optionalBoolean(input, 'staged', false);
    const filePath = optionalString(input, 'path');
    const gitArgs = ['diff', '--no-color'];
    if (staged) gitArgs.push('--staged');
    if (filePath) {
      const { relative } = await import('../util/paths.js').then((module) =>
        module.resolveWorkspacePath(context.workspace, filePath),
      );
      gitArgs.push('--', relative);
    }
    const result = await runGit(context.workspace, gitArgs);
    if (!result.ok) return result.output;
    return result.output.trim() ? truncate(result.output, 30_000) : 'No diff.';
  },
};

export const gitLogTool: Tool = {
  readOnly: true,
  definition: {
    name: 'git_log',
    description: 'Show recent commits in oneline format. Read-only.',
    parameters: objectSchema(
      { limit: { type: 'number', description: 'Number of commits (default 10, max 50).' } },
      [],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const limit = Math.min(Math.max(Math.floor(optionalNumber(input, 'limit', 10) ?? 10), 1), 50);
    const result = await runGit(context.workspace, ['log', '--oneline', '--decorate', '-n', String(limit)]);
    return result.ok ? result.output.trim() || 'No commits yet.' : result.output;
  },
};

function runGit(
  cwd: string,
  args: string[],
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (output.length < 120_000) output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (output.length < 120_000) output += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      resolve({ ok: false, output: `Could not run git: ${error.message}` });
    });
    child.on('close', (code) => {
      if (code !== 0) {
        const message = output.trim();
        resolve({
          ok: false,
          output: /not a git repository/i.test(message)
            ? 'Not a git repository.'
            : `git ${args[0]} failed (exit ${code}): ${message}`,
        });
      } else {
        resolve({ ok: true, output });
      }
    });
  });
}

export function createShellTools(): Tool[] {
  return [bashTool, gitStatusTool, gitDiffTool, gitLogTool];
}
