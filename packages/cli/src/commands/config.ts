import type { Command } from 'commander';
import pc from 'picocolors';
import { formatModelSelection, parseModelSelection, persistConfigPatch, validateCron, type Mode } from '@nero/core';
import { withEngine } from './context.js';

function readPath(object: unknown, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>((current, key) => {
    if (current && typeof current === 'object') return (current as Record<string, unknown>)[key];
    return undefined;
  }, object);
}

export function registerConfig(program: Command): void {
  const config = program.command('config').description('Inspect and edit Nero configuration');

  config
    .command('show', { isDefault: true })
    .description('Print the redacted configuration')
    .option('--json', 'output JSON (default)')
    .action(async () => {
      await withEngine(program, async (engine) => {
        console.log(JSON.stringify(engine.getRedactedConfig(), null, 2));
      });
    });

  config
    .command('get <key>')
    .description('Read a dotted config key, e.g. scheduler.timezone')
    .action(async (key: string) => {
      await withEngine(program, async (engine) => {
        const value = readPath(engine.getRedactedConfig(), key);
        if (value === undefined) throw new Error(`Config key not found: ${key}`);
        console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      });
    });

  config
    .command('path')
    .description('Print important Nero paths')
    .action(async () => {
      await withEngine(program, async (engine) => {
        console.log(JSON.stringify(engine.paths, null, 2));
      });
    });

  program
    .command('model [selection]')
    .description('Show or switch the default provider/model')
    .option('--json', 'output JSON')
    .action(async (selection: string | undefined, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        if (!selection) {
          if (options.json) {
            console.log(JSON.stringify({ current: engine.currentModel, providers: engine.listProviders() }, null, 2));
            return;
          }
          console.log(`Current model: ${pc.bold(engine.currentModel)}\n`);
          for (const provider of engine.listProviders()) {
            const mark = provider.configured ? pc.green('●') : pc.dim('○');
            console.log(
              `${mark} ${provider.id.padEnd(11)} ${provider.configured ? '' : pc.dim('(not configured) ')}${pc.dim(
                provider.suggestedModels.slice(0, 4).join(', '),
              )}`,
            );
          }
          console.log(pc.dim('\nSwitch with: nero model anthropic/claude-sonnet-4-5'));
          return;
        }
        const selected = await engine.setDefaultModel(selection);
        console.log(`${pc.green('model')} ${formatModelSelection(selected)}`);
      });
    });

  program
    .command('mode [mode]')
    .description('Show or switch the default mode (build | plan)')
    .action(async (mode: string | undefined) => {
      await withEngine(program, async (engine) => {
        if (!mode) {
          console.log(`Default mode: ${pc.bold(engine.config.mode)}`);
          return;
        }
        if (mode !== 'build' && mode !== 'plan') throw new Error('Mode must be build or plan.');
        engine.setDefaultMode(mode as Mode);
        console.log(`${pc.green('mode')} ${mode}`);
      });
    });

  config
    .command('set <key> <value>')
    .description('Set a supported config value')
    .action(async (key: string, value: string) => {
      await withEngine(program, async (engine) => {
        const patch: Record<string, unknown> = {};
        if (key === 'default-model' || key === 'defaultModel') {
          const selected = parseModelSelection(engine.config, value);
          patch.defaultModel = engine.config.defaultModel = formatModelSelection(selected);
        } else if (key === 'mode') {
          if (value !== 'build' && value !== 'plan') throw new Error('Mode must be build or plan.');
          patch.mode = engine.config.mode = value;
        } else if (key === 'scheduler.timezone') {
          validateCron('0 0 * * *', value);
          patch.scheduler = { timezone: value };
          engine.config.scheduler.timezone = value;
        } else if (key === 'verbosity') {
          if (value !== 'concise' && value !== 'normal') {
            throw new Error('verbosity must be "concise" or "normal".');
          }
          patch.verbosity = engine.config.verbosity = value;
        } else if (key === 'temperature') {
          const parsed = Number(value);
          if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) throw new Error('temperature must be 0–2.');
          patch.temperature = engine.config.temperature = parsed;
        } else if (key === 'max-tokens' || key === 'maxTokens') {
          const parsed = Number.parseInt(value, 10);
          if (!Number.isFinite(parsed) || parsed < 256) throw new Error('maxTokens must be >= 256.');
          patch.maxTokens = engine.config.maxTokens = parsed;
        } else if (key === 'max-steps' || key === 'maxSteps') {
          const parsed = Number.parseInt(value, 10);
          if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) throw new Error('maxSteps must be 1–100.');
          patch.maxSteps = engine.config.maxSteps = parsed;
        } else if (key === 'log-level' || key === 'logLevel') {
          if (!['debug', 'info', 'warn', 'error'].includes(value)) throw new Error('Invalid log level.');
          patch.logLevel = engine.config.logLevel = value as typeof engine.config.logLevel;
        } else if (key === 'ui.showReasoning') {
          const flag = value === 'true' || value === '1';
          patch.ui = { showReasoning: flag };
          engine.config.ui.showReasoning = flag;
        } else if (key === 'memory.enabled') {
          const flag = value === 'true' || value === '1';
          patch.memory = { enabled: flag };
          engine.config.memory.enabled = flag;
        } else if (key === 'memory.autoCapture') {
          const flag = value === 'true' || value === '1';
          patch.memory = { autoCapture: flag };
          engine.config.memory.autoCapture = flag;
        } else if (key === 'skills.autoCreate') {
          const flag = value === 'true' || value === '1';
          patch.skills = { autoCreate: flag };
          engine.config.skills.autoCreate = flag;
        } else if (key === 'scheduler.enabled') {
          const flag = value === 'true' || value === '1';
          patch.scheduler = { enabled: flag };
          engine.config.scheduler.enabled = flag;
        } else if (key === 'offensive.enabled' || key === 'offensive') {
          const flag = value === 'true' || value === '1';
          patch.offensive = { enabled: flag };
          patch.profile = flag ? 'offensive' : 'dev';
          engine.config.offensive.enabled = flag;
          engine.config.profile = flag ? 'offensive' : 'dev';
        } else if (key === 'profile') {
          if (value !== 'dev' && value !== 'offensive' && value !== 'defensive') {
            throw new Error('profile must be "dev", "offensive" or "defensive".');
          }
          patch.profile = value;
          patch.offensive = { enabled: value === 'offensive' };
          engine.config.profile = value;
          engine.config.offensive.enabled = value === 'offensive';
        } else if (key === 'mcp.enabled') {
          const flag = value === 'true' || value === '1';
          patch.mcp = { enabled: flag };
          engine.config.mcp.enabled = flag;
        } else {
          throw new Error(
            `Unsupported key "${key}". Try default-model, mode, profile, verbosity, scheduler.timezone, temperature, maxTokens, maxSteps, logLevel, ui.showReasoning, memory.enabled, memory.autoCapture, skills.autoCreate, scheduler.enabled, offensive.enabled, mcp.enabled.`,
          );
        }
        persistConfigPatch(engine.paths, patch);
        console.log(`${pc.green('set')} ${key} = ${value}`);
      });
    });
}
