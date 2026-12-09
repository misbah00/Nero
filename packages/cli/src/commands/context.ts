import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import pc from 'picocolors';
import {
  NeroEngine,
  type ApprovalHandler,
  type ApprovalRequest,
  type Mode,
} from '@nero/core';

export interface GlobalCliOptions {
  home?: string;
  workspace?: string;
  verbose?: boolean;
}

export function globalOptions(command: Command): GlobalCliOptions {
  return command.optsWithGlobals() as GlobalCliOptions;
}

export async function openEngine(command: Command, options: { quiet?: boolean } = {}): Promise<NeroEngine> {
  const globals = globalOptions(command);
  return NeroEngine.create({
    home: globals.home,
    workspace: globals.workspace,
    loggerStderr: Boolean(globals.verbose),
  });
}

export async function withEngine<T>(
  command: Command,
  fn: (engine: NeroEngine) => Promise<T>,
): Promise<T> {
  const engine = await openEngine(command);
  try {
    return await fn(engine);
  } finally {
    await engine.dispose();
  }
}

export function resolveMode(raw: string | undefined): Mode | undefined {
  if (!raw) return undefined;
  const value = raw.toLowerCase();
  if (value !== 'build' && value !== 'plan') {
    throw new Error(`Mode must be "build" or "plan", got "${raw}".`);
  }
  return value;
}

function describeApproval(request: ApprovalRequest): string {
  const colors: Record<string, (text: string) => string> = {
    low: pc.green,
    medium: pc.yellow,
    high: pc.red,
  };
  const detail = request.detail ? `\n${pc.dim(request.detail)}` : '';
  return `${colors[request.risk]?.(`[${request.risk}]`) ?? `[${request.risk}]`} ${pc.bold(request.summary)}${detail}`;
}

/**
 * Approval handler for headless runs. `--yes` auto-approves everything; without
 * it, an interactive terminal is asked and non-interactive runs deny writes.
 */
export function createApprovalHandler(options: { yes?: boolean; dryRun?: boolean }): ApprovalHandler {
  if (options.yes && !options.dryRun) return async () => true;

  return async (request) => {
    if (options.dryRun) {
      process.stderr.write(`${pc.yellow('skipped')} ${describeApproval(request)}\n`);
      return false;
    }
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      process.stderr.write(`${pc.yellow('denied')} ${describeApproval(request)} ${pc.dim('(non-interactive; rerun with --yes)')}\n`);
      return false;
    }

    const readline = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await readline.question(`\n${describeApproval(request)}\n${pc.dim('Allow once? [y/N] ')}`);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      readline.close();
    }
  };
}

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function fail(message: string): never {
  process.stderr.write(`${pc.red('✖')} ${message}\n`);
  process.exitCode = 1;
  throw new Error(message);
}
