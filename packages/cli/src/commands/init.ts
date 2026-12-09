import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import pc from 'picocolors';
import { loadConfig } from '@nero/core';
import { initializeNero } from '../init.js';
import { globalOptions } from './context.js';

export function registerInit(program: Command): void {
  program
    .command('init [directory]')
    .description('Create Nero config, .nero/ and a NERO.md project template')
    .option('-f, --force', 'overwrite an existing NERO.md')
    .action(async (directory: string | undefined, options: { force?: boolean }) => {
      const globals = globalOptions(program);
      const workspace = path.resolve(directory ?? globals.workspace ?? process.cwd());
      fs.mkdirSync(workspace, { recursive: true });
      const loaded = loadConfig({ home: globals.home, workspace });
      const result = initializeNero(loaded.paths, { force: options.force });
      console.log(`${pc.green('ready')} Nero home: ${loaded.paths.home}`);
      console.log(`  ${pc.dim('config')} ${result.configFile}`);
      console.log(`  ${pc.dim('skills')} ${loaded.paths.skillsDir}`);
      console.log(`  ${pc.dim('workspace')} ${loaded.paths.workspace}`);
      if (result.neroMd) console.log(`  ${pc.dim('instructions')} ${result.neroMd}`);
      else console.log(`  ${pc.dim('instructions')} NERO.md already exists (use --force to overwrite)`);
      console.log(
        `\nNext: add an API key to ${pc.cyan(path.join(loaded.paths.home, '.env'))} or the workspace .env, then run ${pc.cyan('nero')}.`,
      );
    });
}
