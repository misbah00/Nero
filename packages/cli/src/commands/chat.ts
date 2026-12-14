import React from 'react';
import { render } from 'ink';
import type { Command } from 'commander';
import type { Mode } from '@nero/core';
import { Tui } from '../tui/App.js';
import { globalOptions, openEngine, resolveMode } from './context.js';

interface ChatOptions {
  session?: string;
  mode?: string;
  model?: string;
}

export function registerChat(program: Command): void {
  program
    .command('chat')
    .alias('ui')
    .description('Open the interactive Nero terminal UI (default)')
    .option('-s, --session <id>', 'resume an existing session')
    .option('-m, --mode <mode>', 'start in build or plan mode')
    .option('--model <provider/model>', 'use a specific model for this session')
    .action(async (options: ChatOptions) => {
      await launchTui(program, options);
    });
}

export async function launchTui(program: Command, options: ChatOptions = {}): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('The interactive UI needs a TTY. Use `nero run "your task"` for headless mode.');
  }

  const globals = globalOptions(program);
  const mode = resolveMode(options.mode) as Mode | undefined;
  const engine = await openEngine(program);
  const model = options.model ?? engine.currentModel;

  const instance = render(
    React.createElement(Tui, {
      engine,
      initialSessionId: options.session,
      initialMode: mode,
      initialModel: model,
    }),
    {
      exitOnCtrlC: false,
      patchConsole: false,
      alternateScreen: true,
      maxFps: 120,
    },
  );

  try {
    await instance.waitUntilExit();
  } finally {
    await engine.flush();
    await engine.dispose();
    void globals;
  }
}
