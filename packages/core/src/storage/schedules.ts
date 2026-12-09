import type { Mode, Schedule } from '../types.js';
import { newScheduleId } from '../util/ids.js';
import type { NeroDatabase } from './database.js';

interface ScheduleRow {
  id: string;
  name: string;
  cron: string;
  timezone: string;
  prompt: string;
  channel: string;
  target: string | null;
  workspace: string;
  mode: string;
  enabled: number;
  next_run: string | null;
  last_run: string | null;
  last_status: string | null;
  last_result: string | null;
  created_at: string;
  updated_at: string;
}

function rowToSchedule(row: ScheduleRow): Schedule {
  return {
    id: row.id,
    name: row.name,
    cron: row.cron,
    timezone: row.timezone,
    prompt: row.prompt,
    channel: row.channel,
    target: row.target ?? undefined,
    workspace: row.workspace,
    mode: (row.mode === 'build' ? 'build' : 'plan') as Mode,
    enabled: row.enabled === 1,
    nextRun: row.next_run ?? undefined,
    lastRun: row.last_run ?? undefined,
    lastStatus:
      row.last_status === 'ok' || row.last_status === 'error' || row.last_status === 'running'
        ? row.last_status
        : undefined,
    lastResult: row.last_result ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreateScheduleInput {
  name: string;
  cron: string;
  timezone: string;
  prompt: string;
  channel: string;
  target?: string;
  workspace: string;
  mode: Mode;
  enabled?: boolean;
}

export class ScheduleStore {
  constructor(private readonly db: NeroDatabase) {}

  create(input: CreateScheduleInput): Schedule {
    const now = new Date().toISOString();
    const id = newScheduleId();
    this.db.run(
      `INSERT INTO schedules
       (id, name, cron, timezone, prompt, channel, target, workspace, mode, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.name,
      input.cron,
      input.timezone,
      input.prompt,
      input.channel,
      input.target ?? null,
      input.workspace,
      input.mode,
      input.enabled === false ? 0 : 1,
      now,
      now,
    );
    const schedule = this.get(id);
    if (!schedule) throw new Error('Failed to create schedule.');
    return schedule;
  }

  get(id: string): Schedule | undefined {
    const row = this.db.get<ScheduleRow>('SELECT * FROM schedules WHERE id = ?', id);
    return row ? rowToSchedule(row) : undefined;
  }

  list(): Schedule[] {
    return this.db.all<ScheduleRow>('SELECT * FROM schedules ORDER BY created_at ASC').map(rowToSchedule);
  }

  update(
    id: string,
    patch: Partial<Pick<Schedule, 'name' | 'cron' | 'timezone' | 'prompt' | 'channel' | 'target' | 'workspace' | 'mode' | 'enabled' | 'nextRun'>>,
  ): Schedule | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    this.db.run(
      `UPDATE schedules SET name = ?, cron = ?, timezone = ?, prompt = ?, channel = ?, target = ?,
       workspace = ?, mode = ?, enabled = ?, next_run = ?, updated_at = ? WHERE id = ?`,
      next.name,
      next.cron,
      next.timezone,
      next.prompt,
      next.channel,
      next.target ?? null,
      next.workspace,
      next.mode,
      next.enabled ? 1 : 0,
      next.nextRun ?? null,
      next.updatedAt,
      id,
    );
    return this.get(id);
  }

  markRun(
    id: string,
    status: 'ok' | 'error' | 'running',
    result: string | undefined,
    nextRun: string | undefined,
  ): void {
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE schedules SET last_run = ?, last_status = ?, last_result = ?, next_run = ?, updated_at = ? WHERE id = ?`,
      now,
      status,
      result?.slice(0, 8000) ?? null,
      nextRun ?? null,
      now,
      id,
    );
  }

  delete(id: string): boolean {
    return this.db.run('DELETE FROM schedules WHERE id = ?', id).changes > 0;
  }
}
