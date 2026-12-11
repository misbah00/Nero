#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { NERO_VERSION } from '@nero/core';
import { registerChat, launchTui } from './commands/chat.js';
import { registerRun } from './commands/run.js';
import { registerSessions } from './commands/sessions.js';
import { registerMemory } from './commands/memory.js';
import { registerSkills } from './commands/skills.js';
import { registerSchedule } from './commands/schedule.js';
import { registerConfig } from './commands/config.js';
import { registerDoctor } from './commands/doctor.js';
import { registerInit } from './commands/init.js';
import { registerGateway } from './commands/gateway.js';
import { registerMcp } from './commands/mcp.js';

async function main(): Promise<void> {
  const program = new Command();

  program
    .name('nero')
    .description('Nero — self-improving personal AI assistant and terminal-first coding agent')
    .version(NERO_VERSION, '-V, --version', 'print the Nero version')
    .option('--home <dir>', 'Nero data directory (default: ~/.nero, env NERO_HOME)')
    .option('--workspace <dir>', 'workspace directory (default: cwd, env NERO_WORKSPACE)')
    .option('-v, --verbose', 'stream structured logs to stderr')
    .showHelpAfterError('(run `nero --help` for usage)');

  registerChat(program);
  registerRun(program);
  registerSessions(program);
  registerMemory(program);
  registerSkills(program);
  registerSchedule(program);
  registerMcp(program);
  registerConfig(program);
  registerDoctor(program);
  registerInit(program);
  registerGateway(program);

  program.action(async () => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      program.outputHelp();
      return;
    }
    await launchTui(program);
  });

  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${pc.red('✖')} ${message}\n`);
  process.exitCode = 1;
});
