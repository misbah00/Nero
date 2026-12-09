import { Cron, CronPattern } from 'croner';
import type { Schedule } from '../types.js';
import type { ScheduleStore } from '../storage/schedules.js';
import type { Logger } from '../util/logger.js';
import { splitMessage, truncate } from '../util/text.js';

export function validateCron(cron: string, timezone: string): void {
  const pattern = new CronPattern(cron, timezone);
  // Force resolution once so invalid day/month combinations throw early.
  void pattern;
}

export function nextRunFor(cron: string, timezone: string): string | undefined {
  try {
    validateCron(cron, timezone);
    const job = new Cron(cron, { timezone, paused: true }, () => {});
    const next = job.nextRun();
    job.stop();
    return next?.toISOString();
  } catch {
    return undefined;
  }
}

export interface ScheduleExecutor {
  execute(schedule: Schedule, signal: AbortSignal): Promise<string>;
}

export interface ScheduleNotifier {
  send(schedule: Schedule, text: string): Promise<void>;
}

export interface ScheduleRunnerOptions {
  store: ScheduleStore;
  executor: ScheduleExecutor;
  notifier: ScheduleNotifier;
  logger: Logger;
}

/**
 * Owns persistent cron jobs. Only schedules whose `enabled` flag is set are
 * loaded; every execution gets its own agent session through the executor.
 */
export class ScheduleRunner {
  private readonly jobs = new Map<string, Cron>();
  private readonly running = new Set<string>();
  private started = false;

  constructor(private readonly options: ScheduleRunnerOptions) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const schedule of this.options.store.list()) {
      if (schedule.enabled) this.schedule(schedule);
    }
    this.options.logger.info('Scheduler started', { jobs: this.jobs.size });
  }

  stop(): void {
    for (const job of this.jobs.values()) job.stop();
    this.jobs.clear();
    this.started = false;
  }

  private schedule(schedule: Schedule): void {
    this.unschedule(schedule.id);
    try {
      validateCron(schedule.cron, schedule.timezone);
    } catch (error) {
      this.options.logger.error(`Invalid cron for schedule ${schedule.id}`, {
        cron: schedule.cron,
        error: error instanceof Error ? error.message : String(error),
      });
      this.options.store.markRun(schedule.id, 'error', 'Invalid cron expression', undefined);
      return;
    }

    const job = new Cron(
      schedule.cron,
      { timezone: schedule.timezone, protect: true },
      () => {
        void this.execute(schedule.id);
      },
    );
    this.jobs.set(schedule.id, job);
    this.options.store.update(schedule.id, { nextRun: job.nextRun()?.toISOString() });
  }

  private unschedule(id: string): void {
    const job = this.jobs.get(id);
    if (job) {
      job.stop();
      this.jobs.delete(id);
    }
  }

  add(schedule: Schedule): void {
    if (this.started && schedule.enabled) this.schedule(schedule);
  }

  update(schedule: Schedule): void {
    this.unschedule(schedule.id);
    if (this.started && schedule.enabled) this.schedule(schedule);
  }

  remove(id: string): boolean {
    this.unschedule(id);
    return this.options.store.delete(id);
  }

  list(): Schedule[] {
    return this.options.store.list();
  }

  async runNow(id: string): Promise<string> {
    return this.execute(id);
  }

  async execute(id: string): Promise<string> {
    const schedule = this.options.store.get(id);
    if (!schedule) throw new Error(`Schedule not found: ${id}`);
    if (this.running.has(id)) {
      this.options.logger.warn(`Skipping overlapping run for ${schedule.name}`);
      return '';
    }

    this.running.add(id);
    const controller = new AbortController();
    const nextRun = nextRunFor(schedule.cron, schedule.timezone);
    this.options.store.markRun(id, 'running', undefined, nextRun);

    try {
      this.options.logger.info(`Running schedule: ${schedule.name}`, { id });
      const result = await this.options.executor.execute(schedule, controller.signal);
      const finalText = result.trim() || '_The scheduled task finished without a text result._';
      try {
        await this.options.notifier.send(schedule, finalText);
      } catch (error) {
        this.options.logger.error('Schedule delivered failed', {
          id,
          error: error instanceof Error ? error.message : String(error),
        });
        this.options.store.markRun(
          id,
          'error',
          `Task completed but delivery failed: ${error instanceof Error ? error.message : String(error)}`,
          nextRun,
        );
        return result;
      }
      this.options.store.markRun(id, 'ok', truncate(finalText, 4000), nextRun);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.store.markRun(id, 'error', `Error: ${message}`, nextRun);
      this.options.logger.error(`Schedule failed: ${schedule.name}`, { id, error: message });
      try {
        await this.options.notifier.send(schedule, `⚠️ Scheduled task “${schedule.name}” failed:\n\n${message}`);
      } catch {
        // delivery failure already logged by channel
      }
      throw error;
    } finally {
      this.running.delete(id);
    }
  }

  nextRuns(): Array<{ id: string; name: string; nextRun?: string; enabled: boolean }> {
    return this.options.store.list().map((schedule) => ({
      id: schedule.id,
      name: schedule.name,
      nextRun: schedule.nextRun,
      enabled: schedule.enabled,
    }));
  }
}

export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;
  return cron;
}

/** Heuristic human-readable fallback; the UI mostly relies on cron parsing. */
export function humanizeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return cron;
  const [minute, hour, day, month, weekday] = parts;
  if (minute === undefined || hour === undefined) return cron;
  if (minute === '*' && hour === '*') return 'Every minute';
  if (/^\d+$/.test(minute) && hour === '*') return `Every hour at :${minute.padStart(2, '0')}`;
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour)) {
    const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
    if (day === '*' && month === '*' && weekday === '*') return `Every day at ${time}`;
    if (weekday !== '*') return `Weekly (day ${weekday}) at ${time}`;
    if (day !== '*' && month === '*') return `Monthly on day ${day} at ${time}`;
    if (day !== '*' && month !== '*') return `On ${month}/${day} at ${time}`;
  }
  if (minute.startsWith('*/')) return `Every ${minute.slice(2)} minutes`;
  return cron;
}

/** Split a long report for messaging channels. */
export function deliveryChunks(text: string, maxLength = 3900): string[] {
  return splitMessage(text, maxLength);
}
