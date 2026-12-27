import pc from 'picocolors';
import type { AgentEvent, Schedule, Session, Skill } from '@nero/core';
import { truncate } from '@nero/core';

export const NOVA = '◆';

export function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 14)}…` : id;
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function summarizeToolArgs(name: string, args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const record = args as Record<string, unknown>;
  const priority = ['command', 'path', 'pattern', 'query', 'name', 'url', 'id'];
  for (const key of priority) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      return truncate(value.replace(/\s+/g, ' ').trim(), 110);
    }
  }
  if (record._raw) return truncate(String(record._raw), 110);
  return '';
}

export function formatApproval(request: {
  action: string;
  summary: string;
  detail?: string;
  risk: string;
}): string {
  const risk = request.risk === 'high' ? pc.red(request.risk) : request.risk === 'medium' ? pc.yellow(request.risk) : pc.green(request.risk);
  return `${pc.yellow('approval required')} ${pc.bold(request.summary)} ${pc.dim(`[${request.action}, ${risk}]`)}${request.detail ? `\n${pc.dim(request.detail)}` : ''}`;
}

export function printToolStart(event: Extract<AgentEvent, { type: 'tool-start' }>): void {
  const args = summarizeToolArgs(event.name, event.args);
  process.stderr.write(`${pc.dim('⏺')} ${pc.cyan(event.name)}${args ? ` ${pc.dim(args)}` : ''}\n`);
}

export function printToolResult(event: Extract<AgentEvent, { type: 'tool-result' }>): void {
  const status = event.isError ? pc.red('failed') : pc.green('ok');
  process.stderr.write(`  ${pc.dim('↳')} ${status} ${pc.dim(`${event.durationMs}ms`)}\n`);
  if (event.isError) {
    process.stderr.write(`${pc.red(truncate(event.content, 500))}\n`);
  }
}

export function printSession(session: Session): void {
  const mode = session.mode === 'plan' ? pc.blue('PLAN') : pc.yellow('BUILD');
  console.log(`${pc.bold(shortId(session.id))}  ${mode}  ${pc.dim(formatDate(session.updatedAt))}  ${session.title}`);
}

export function printSchedule(schedule: Schedule): void {
  const state = schedule.enabled ? pc.green('enabled') : pc.dim('paused');
  console.log(`${pc.bold(schedule.id)}  ${schedule.name}  ${state}`);
  console.log(`  ${pc.dim('cron')} ${schedule.cron} ${pc.dim(`(${schedule.timezone})`)}  ${pc.dim('→')} ${schedule.channel}${schedule.target ? `:${schedule.target}` : ''}  ${pc.dim(`mode=${schedule.mode}`)}`);
  if (schedule.nextRun) console.log(`  ${pc.dim('next')} ${formatDate(schedule.nextRun)}`);
  if (schedule.lastRun) {
    console.log(
      `  ${pc.dim('last')} ${formatDate(schedule.lastRun)} ${schedule.lastStatus === 'error' ? pc.red('error') : pc.green(schedule.lastStatus ?? '')}`,
    );
  }
}

export function printSkill(skill: Skill, full = false): void {
  const source = skill.source === 'auto' ? pc.magenta('auto') : pc.dim(skill.source);
  console.log(`${pc.bold(skill.name)} ${pc.dim(`(${skill.id})`)}  ${source}`);
  console.log(`  ${skill.description}`);
  if (skill.tags.length) console.log(`  ${pc.dim(`tags: ${skill.tags.join(', ')}`)}`);
  console.log(`  ${pc.dim(skill.path)}`);
  if (full) console.log(`\n${skill.content}`);
}

export function printEvent(event: AgentEvent, options: { json?: boolean } = {}): void {
  if (options.json) {
    process.stdout.write(`${JSON.stringify(event)}\n`);
    return;
  }
  switch (event.type) {
    case 'text-delta':
      process.stdout.write(event.text);
      break;
    case 'reasoning-delta':
      if (process.env.NERO_SHOW_REASONING === '1') process.stderr.write(pc.dim(event.text));
      break;
    case 'stream-reset':
      // Headless stdout cannot retract already-printed deltas; note the retry
      // on stderr so the second copy is not mistaken for a duplicated answer.
      process.stderr.write(`${pc.dim('·')} ${pc.dim(`provider stream reset after attempt ${event.attempt}`)}\n`);
      break;
    case 'tool-start':
      printToolStart(event);
      break;
    case 'tool-result':
      printToolResult(event);
      break;
    case 'notice':
      process.stderr.write(`${pc.dim('·')} ${pc.dim(event.message)}\n`);
      break;
    case 'error':
      process.stderr.write(`${pc.red('✖')} ${pc.red(event.message)}\n`);
      break;
    case 'session':
      process.stderr.write(
        `${pc.dim(`session ${shortId(event.sessionId)} · ${event.provider}/${event.model} · ${event.mode}`)}\n`,
      );
      break;
    case 'done':
      process.stderr.write(
        `\n${pc.dim(`done · ${event.usage.totalTokens.toLocaleString()} tokens · ${event.usage.steps} step${event.usage.steps === 1 ? '' : 's'} · ${shortId(event.sessionId)}`)}\n`,
      );
      break;
    default:
      break;
  }
}
