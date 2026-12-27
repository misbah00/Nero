import type { Command } from 'commander';
import pc from 'picocolors';
import type { Mode } from '@nero/core';
import { printEvent } from '../format.js';
import {
  createApprovalHandler,
  openEngine,
  readStdin,
  resolveMode,
} from './context.js';

interface RunCommandOptions {
  mode?: string;
  model?: string;
  session?: string;
  title?: string;
  json?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  learn?: boolean;
  attach?: string[];
}

function collectAttachments(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerRun(program: Command): void {
  program
    .command('run [prompt...]')
    .description('Run Nero headlessly and stream the answer (use "-" or pipe stdin for a long prompt)')
    .option('-m, --mode <mode>', 'build or plan')
    .option('--model <provider/model>', 'provider/model override')
    .option('-s, --session <id>', 'resume a session')
    .option('--title <title>', 'title for a new session')
    .option('-a, --attach <file>', 'attach an image, PDF, DOCX, XLSX or text file (repeatable)', collectAttachments, [])
    .option('--json', 'emit newline-delimited JSON events')
    .option('-y, --yes', 'approve all write/command requests (build mode)')
    .option('--dry-run', 'deny all writes and commands; report what would happen')
    .option('--no-learn', 'skip memory/skill extraction for this run')
    .action(async (parts: string[] | undefined, options: RunCommandOptions) => {
      const engine = await openEngine(program);
      const controller = new AbortController();
      const onSigint = (): void => controller.abort();
      process.once('SIGINT', onSigint);

      try {
        let prompt = (parts ?? []).join(' ').trim();
        if (!prompt || prompt === '-') {
          const piped = await readStdin();
          prompt = piped.trim();
        }
        if (!prompt && (options.attach ?? []).length === 0) {
          throw new Error('No prompt provided. Usage: nero run "fix the failing tests" [-a screenshot.png]');
        }

        const mode = resolveMode(options.mode) as Mode | undefined;
        let failed = false;
        let finished = false;

        for await (const event of engine.chat(prompt, {
          sessionId: options.session,
          title: options.title,
          mode,
          model: options.model,
          source: { channel: 'cli', userId: process.env.USER, userName: process.env.USER },
          signal: controller.signal,
          approve: createApprovalHandler({ yes: options.yes, dryRun: options.dryRun }),
          learn: options.learn,
          attachments: (options.attach ?? []).map((file) => ({ path: file })),
        })) {
          printEvent(event, { json: options.json });
          if (event.type === 'error') {
            failed = true;
            finished = true;
          }
          if (event.type === 'done') finished = true;
        }

        if (!finished && !controller.signal.aborted) {
          process.stderr.write(`${pc.dim('· stream ended without a completion event')}\n`);
        }
        if (controller.signal.aborted) {
          process.stderr.write(`${pc.dim('· cancelled')}\n`);
        }
        await engine.flush();
        if (failed) process.exitCode = 1;
      } finally {
        process.removeListener('SIGINT', onSigint);
        await engine.dispose();
      }
    });
}
