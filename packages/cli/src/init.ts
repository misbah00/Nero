import fs from 'node:fs';
import path from 'node:path';
import type { NeroPaths } from '@nero/core';

export const NERO_MD_TEMPLATE = `# Nero project instructions

<!-- Nero reads this file (and AGENTS.md) at the start of every session. Keep it concise. -->

## Project overview

Describe what this project is and the main entry points.

## Commands

- Install:
- Dev:
- Test:
- Build:
- Lint:

## Conventions

- Language / framework:
- Formatting:
- Testing:
- Things to avoid:

## Architecture notes

Keep this section short and useful. Nero can inspect the codebase for details.
`;

export function initializeNero(paths: NeroPaths, options: { force?: boolean } = {}): { configFile: string; neroMd?: string } {
  fs.mkdirSync(paths.home, { recursive: true });
  fs.mkdirSync(paths.skillsDir, { recursive: true });
  fs.mkdirSync(paths.logsDir, { recursive: true });

  if (!fs.existsSync(paths.configFile)) {
    fs.writeFileSync(
      paths.configFile,
      `${JSON.stringify(
        {
          version: 1,
          defaultModel: 'openai/gpt-4o-mini',
          mode: 'build',
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  }

  const neroMd = path.join(paths.workspace, 'NERO.md');
  let wroteNeroMd: string | undefined;
  if (!fs.existsSync(neroMd) || options.force) {
    fs.writeFileSync(neroMd, NERO_MD_TEMPLATE, 'utf8');
    wroteNeroMd = neroMd;
  }

  fs.mkdirSync(path.join(paths.workspace, '.nero'), { recursive: true });
  return { configFile: paths.configFile, neroMd: wroteNeroMd };
}
