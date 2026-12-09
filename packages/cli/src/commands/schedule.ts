import type { Command } from 'commander';
import pc from 'picocolors';
import { humanizeCron } from '@nero/core';
import { formatDate, printSchedule, shortId } from '../format.js';
import { withEngine } from './context.js';

interface ScheduleCreateOptions {
  timezone?: string;
  channel?: string;
  target?: string;
  workspace?: string;
  mode?: string;
}

function findSchedule<T extends { id: string }>(items: T[], id: string): T | undefined {
  return items.find((entry) => entry.id === id || entry.id.startsWith(id));
}

export function registerSchedule(program: Command): void {
  const schedule = program.command('schedule').alias('schedules').description('Manage recurring Nero tasks');

  schedule
    .command('list', { isDefault: true })
    .description('List schedules')
    .option('--json', 'output JSON')
    .action(async (options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const schedules = engine.listSchedules();
        if (options.json) {
          console.log(JSON.stringify(schedules, null, 2));
          return;
        }
        if (schedules.length === 0) {
          console.log(pc.dim('No schedules. Create one with: nero schedule create "every morning at 8 summarize my repos"'));
          return;
        }
        for (const entry of schedules) {
          printSchedule(entry);
          console.log();
        }
      });
    });

  schedule
    .command('create <request...>')
    .description('Create a schedule from natural language')
    .option('--timezone <tz>', 'IANA timezone for the cron expression')
    .option('--channel <channel>', 'delivery channel (telegram, discord, log)')
    .option('--target <id>', 'delivery chat/channel id')
    .option('--workspace <path>', 'workspace for scheduled runs')
    .option('--mode <mode>', 'plan (read-only) or build')
    .action(async (parts: string[], options: ScheduleCreateOptions) => {
      await withEngine(program, async (engine) => {
        const text = parts.join(' ').trim();
        if (!text) throw new Error('Describe the schedule, for example: "every weekday at 9 check my inbox".');
        const { schedule: created, parsed } = await engine.createScheduleFromText(text, {
          source: {
            channel: options.channel ?? 'cli',
            target: options.target,
          },
          timezone: options.timezone ?? engine.config.scheduler.timezone,
          workspace: options.workspace,
        });
        if (options.mode === 'build' || options.mode === 'plan') {
          const updated = engine.listSchedules().find((entry) => entry.id === created.id);
          if (updated) engine.setScheduleEnabled(updated.id, updated.enabled);
        }
        console.log(`${pc.green('scheduled')} ${pc.bold(created.name)} ${pc.dim(created.id)}`);
        console.log(`  ${humanizeCron(created.cron)} ${pc.dim(`(${created.cron}, ${created.timezone})`)}`);
        console.log(`  next: ${created.nextRun ? formatDate(created.nextRun) : 'pending'}`);
        console.log(`  delivery: ${created.channel}${created.target ? `:${created.target}` : ''} · mode ${created.mode}`);
        if (parsed.explanation) console.log(`  ${pc.dim(parsed.explanation)}`);
        console.log(
          pc.dim(
            '\nSchedules only fire while a host is running: `nero gateway` on a server or the desktop app.',
          ),
        );
      });
    });

  schedule
    .command('show <id>')
    .description('Show a schedule')
    .option('--json', 'output JSON')
    .action(async (id: string, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const found = findSchedule(engine.listSchedules(), id);
        if (!found) throw new Error(`Schedule not found: ${id}`);
        if (options.json) {
          console.log(JSON.stringify(found, null, 2));
          return;
        }
        printSchedule(found);
        console.log(`\n${pc.dim('prompt')}\n${found.prompt}`);
        if (found.lastResult) console.log(`\n${pc.dim('last result')}\n${found.lastResult}`);
      });
    });

  schedule
    .command('enable <id>')
    .description('Enable a schedule')
    .action(async (id: string) => {
      await withEngine(program, async (engine) => {
        const found = findSchedule(engine.listSchedules(), id);
        if (!found) throw new Error(`Schedule not found: ${id}`);
        const updated = engine.setScheduleEnabled(found.id, true);
        console.log(`${pc.green('enabled')} ${shortId(found.id)} ${updated?.nextRun ? `next ${formatDate(updated.nextRun)}` : ''}`);
      });
    });

  schedule
    .command('disable <id>')
    .description('Pause a schedule')
    .action(async (id: string) => {
      await withEngine(program, async (engine) => {
        const found = findSchedule(engine.listSchedules(), id);
        if (!found) throw new Error(`Schedule not found: ${id}`);
        engine.setScheduleEnabled(found.id, false);
        console.log(`${pc.yellow('disabled')} ${shortId(found.id)}`);
      });
    });

  schedule
    .command('run <id>')
    .description('Run a schedule immediately and print the result')
    .action(async (id: string) => {
      await withEngine(program, async (engine) => {
        const found = findSchedule(engine.listSchedules(), id);
        if (!found) throw new Error(`Schedule not found: ${id}`);
        process.stderr.write(pc.dim(`running ${found.name}…\n`));
        const result = await engine.runScheduleNow(found.id);
        console.log(result || pc.dim('(empty result)'));
      });
    });

  schedule
    .command('delete <id>')
    .alias('remove')
    .description('Delete a schedule')
    .action(async (id: string) => {
      await withEngine(program, async (engine) => {
        const found = findSchedule(engine.listSchedules(), id);
        if (!found) throw new Error(`Schedule not found: ${id}`);
        engine.deleteSchedule(found.id);
        console.log(`${pc.green('deleted')} ${shortId(found.id)} ${found.name}`);
      });
    });
}
