import { CronPattern } from 'croner';
import { ToolError } from '../util/errors.js';
import { truncate } from '../util/text.js';
import {
  objectSchema,
  optionalNumber,
  optionalString,
  optionalStringArray,
  recordArgs,
  requiredString,
} from './args.js';
import { requireApproval, type Tool } from './types.js';

export const rememberTool: Tool = {
  readOnly: true,
  definition: {
    name: 'remember',
    description:
      'Persist a durable fact, preference or project detail in long-term memory. Use sparingly for information that will matter in future sessions.',
    parameters: objectSchema(
      {
        content: { type: 'string', description: 'A concise, self-contained memory.' },
        kind: {
          type: 'string',
          enum: ['fact', 'preference', 'episode', 'project', 'goal'],
          description: 'Memory category. Defaults to fact.',
        },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
      },
      ['content'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const content = requiredString(input, 'content', 4000);
    const rawKind = optionalString(input, 'kind', 'fact');
    const kind = ['fact', 'preference', 'episode', 'project', 'goal'].includes(rawKind ?? '')
      ? (rawKind as 'fact' | 'preference' | 'episode' | 'project' | 'goal')
      : 'fact';
    const tags = optionalStringArray(input, 'tags') ?? [];
    const entry = await context.memory.remember({
      content,
      kind,
      tags,
      sourceSession: context.sessionId,
      importance: kind === 'preference' ? 0.8 : 0.6,
    });
    return `Remembered (${entry.kind}): ${entry.content}`;
  },
};

export const searchMemoryTool: Tool = {
  readOnly: true,
  definition: {
    name: 'search_memory',
    description:
      'Search Nero’s cross-session memory for relevant facts, preferences and past episodes. Relevant memories are usually injected automatically; use this for a targeted lookup.',
    parameters: objectSchema(
      {
        query: { type: 'string', description: 'What to search for.' },
        limit: { type: 'number', description: 'Maximum results (default 8).' },
      },
      ['query'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const query = requiredString(input, 'query');
    const limit = Math.min(Math.max(Math.floor(optionalNumber(input, 'limit', 8) ?? 8), 1), 20);
    const entries = await context.memory.search(query, limit);
    if (entries.length === 0) return 'No relevant memories found.';
    return entries
      .map((entry) => `- [${entry.kind}] ${entry.content}${entry.tags.length ? ` (${entry.tags.join(', ')})` : ''}`)
      .join('\n');
  },
};

export const createSkillTool: Tool = {
  readOnly: false,
  definition: {
    name: 'create_skill',
    description:
      'Save a reusable workflow or technique as a skill after solving a non-trivial task. The skill should be a concise Markdown guide: when to use it, prerequisites, steps, verification and gotchas.',
    parameters: objectSchema(
      {
        name: { type: 'string', description: 'Short human-readable skill name.' },
        description: {
          type: 'string',
          description: 'One sentence describing when this skill is useful.',
        },
        content: { type: 'string', description: 'The full Markdown skill guide.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Searchable tags.' },
        profile: {
          type: 'string',
          enum: ['dev', 'offensive', 'defensive'],
          description:
            'Profile this skill belongs to. Must match the active profile; omit to use the active one.',
        },
      },
      ['name', 'description', 'content'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const name = requiredString(input, 'name', 120);
    const description = requiredString(input, 'description', 500);
    const content = requiredString(input, 'content', 30_000);
    const tags = optionalStringArray(input, 'tags') ?? [];
    const requested = optionalString(input, 'profile');
    const active = context.skills.activeProfile;

    if (requested && requested !== active) {
      throw new ToolError(
        `Cannot create a skill for the ${requested} profile while the active profile is ${active}. ` +
          `Switch to the ${requested} profile first (nero config set profile ${requested}), then create it.`,
      );
    }

    await requireApproval(context, {
      action: 'skill',
      key: `skill:${name.toLowerCase()}`,
      summary: `Create skill “${name}”`,
      detail: description,
      risk: 'low',
    });

    const skill = await context.skills.create({
      name,
      description,
      content,
      tags,
      source: 'manual',
      overwrite: true,
      profile: active,
    });
    return `Skill saved: ${skill.name} → ${skill.path} (profile: ${skill.profile})`;
  },
};

export const readSkillTool: Tool = {
  readOnly: true,
  definition: {
    name: 'read_skill',
    description: 'Read the full content of a saved skill by name or id.',
    parameters: objectSchema(
      { name: { type: 'string', description: 'Skill name or id.' } },
      ['name'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const name = requiredString(input, 'name');
    const skill = context.skills.getAny(name);
    if (!skill) throw new ToolError(`Skill not found: ${name}`);
    const note = skill.available
      ? ''
      : `\nNote: this skill only applies in the ${skill.profile} profile (active: ${context.skills.activeProfile}).`;
    return `# ${skill.name}\n${skill.description}\nTags: ${skill.tags.join(', ') || '(none)'}\nProfile: ${skill.profile}\nFile: ${skill.path}${note}\n\n${skill.content}`;
  },
};

export const listSkillsTool: Tool = {
  readOnly: true,
  definition: {
    name: 'list_skills',
    description: 'List saved skills with their descriptions.',
    parameters: objectSchema({}, []),
  },
  async execute(_args, context) {
    const skills = context.skills.list();
    if (skills.length === 0) return 'No skills saved yet.';
    const active = context.skills.activeProfile;
    return skills
      .map((skill) => {
        const note = skill.available
          ? ''
          : ` — only applies in the ${skill.profile} profile (active: ${active})`;
        return `- ${skill.name} (${skill.id}): ${skill.description}${note}`;
      })
      .join('\n');
  },
};

export const scheduleTaskTool: Tool = {
  readOnly: false,
  definition: {
    name: 'schedule_task',
    description:
      'Create a recurring scheduled task. It runs in a fresh session and delivers its final report to the chosen channel. Use standard 5-field cron in the user’s timezone.',
    parameters: objectSchema(
      {
        name: { type: 'string', description: 'Short schedule name.' },
        cron: {
          type: 'string',
          description: 'Cron expression: minute hour day-of-month month day-of-week. Example: "0 8 * * *".',
        },
        prompt: {
          type: 'string',
          description: 'Self-contained task prompt for each run, including what the report should contain.',
        },
        timezone: { type: 'string', description: 'IANA timezone, e.g. Europe/Berlin. Defaults to Nero’s timezone.' },
        channel: { type: 'string', description: 'Delivery channel: telegram, discord, or log. Defaults to this conversation’s channel.' },
        target: { type: 'string', description: 'Chat/channel/webhook target. Defaults to this conversation.' },
        mode: { type: 'string', enum: ['plan', 'build'], description: 'Run mode. plan is read-only and safest.' },
      },
      ['name', 'cron', 'prompt'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const name = requiredString(input, 'name', 160);
    const cron = requiredString(input, 'cron', 200);
    const prompt = requiredString(input, 'prompt', 20_000);
    const timezone = optionalString(input, 'timezone') ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
    try {
      new CronPattern(cron, timezone);
    } catch (error) {
      throw new ToolError(`Invalid cron expression: ${error instanceof Error ? error.message : String(error)}`);
    }
    const channel =
      optionalString(input, 'channel') ??
      (context.source.channel === 'cli' || context.source.channel === 'desktop' ? 'log' : context.source.channel);
    const target = optionalString(input, 'target') ?? context.source.target;
    const mode = optionalString(input, 'mode') === 'build' ? 'build' : 'plan';

    await requireApproval(context, {
      action: 'schedule',
      key: `schedule:${name.toLowerCase()}`,
      summary: `Schedule “${name}” (${cron}, ${timezone})`,
      detail: `Deliver to ${channel}${target ? ` (${target})` : ''} in ${mode} mode.`,
      risk: mode === 'build' ? 'high' : 'low',
    });

    const schedule = await context.schedules.create({
      name,
      cron,
      prompt,
      timezone,
      channel,
      target,
      workspace: context.workspace,
      mode,
    });
    return `Schedule created: ${schedule.name} (${schedule.id})\nCron: ${schedule.cron} (${schedule.timezone})\nNext run: ${schedule.nextRun ?? 'pending'}\nDelivery: ${schedule.channel}${schedule.target ? ` → ${schedule.target}` : ''}\nMode: ${schedule.mode}`;
  },
};

export const listSchedulesTool: Tool = {
  readOnly: true,
  definition: {
    name: 'list_schedules',
    description: 'List recurring scheduled tasks and their next run times.',
    parameters: objectSchema({}, []),
  },
  async execute(_args, context) {
    const schedules = context.schedules.list();
    if (schedules.length === 0) return 'No scheduled tasks.';
    return schedules
      .map(
        (schedule) =>
          `- ${schedule.id}: ${schedule.name} — ${schedule.cron} (${schedule.timezone}) → ${schedule.channel}${schedule.target ? `:${schedule.target}` : ''} [${schedule.enabled ? 'enabled' : 'paused'}] next=${schedule.nextRun ?? 'n/a'}`,
      )
      .join('\n');
  },
};

export const cancelScheduleTool: Tool = {
  readOnly: false,
  definition: {
    name: 'cancel_schedule',
    description: 'Delete a scheduled task by id.',
    parameters: objectSchema({ id: { type: 'string', description: 'Schedule id.' } }, ['id']),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const id = requiredString(input, 'id');
    const schedule = context.schedules.list().find((entry) => entry.id === id);
    if (!schedule) throw new ToolError(`Schedule not found: ${id}`);
    await requireApproval(context, {
      action: 'schedule',
      key: `schedule-cancel:${id}`,
      summary: `Cancel schedule “${schedule.name}”`,
      detail: schedule.cron,
      risk: 'low',
    });
    const removed = context.schedules.remove(id);
    return removed ? `Cancelled schedule ${id}.` : `Could not cancel ${id}.`;
  },
};

export function createMetaTools(): Tool[] {
  return [
    rememberTool,
    searchMemoryTool,
    createSkillTool,
    readSkillTool,
    listSkillsTool,
    scheduleTaskTool,
    listSchedulesTool,
    cancelScheduleTool,
  ];
}

export function summarizeToolOutput(output: string, max = 400): string {
  return truncate(output.replace(/\s+/g, ' ').trim(), max);
}
