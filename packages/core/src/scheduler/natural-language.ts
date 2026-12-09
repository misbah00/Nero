import type { Mode, NeroConfig, Schedule, SourceInfo } from '../types.js';
import type { LLMProvider } from '../types.js';
import { completeText } from '../providers/collect.js';
import { extractJson, truncate } from '../util/text.js';
import { CronPattern } from 'croner';
import type { Logger } from '../util/logger.js';
import { splitMessage } from '../util/text.js';

export interface ParsedSchedule {
  name: string;
  cron: string;
  timezone: string;
  prompt: string;
  channel: string;
  target?: string;
  mode: Mode;
  explanation: string;
}

export async function parseScheduleFromText(
  provider: LLMProvider,
  text: string,
  options: {
    timezone: string;
    source?: SourceInfo;
    workspace: string;
    signal?: AbortSignal;
  },
): Promise<ParsedSchedule> {
  const now = new Date();
  const localTime = new Intl.DateTimeFormat('en-US', {
    timeZone: options.timezone,
    dateStyle: 'full',
    timeStyle: 'long',
  }).format(now);

  const system = `You are Nero's scheduling assistant. Convert a natural-language automation request into one recurring cron job.
Return ONLY a JSON object with these fields:
{
  "name": "short descriptive name",
  "cron": "standard 5-field cron expression (minute hour day-of-month month day-of-week)",
  "timezone": "IANA timezone",
  "prompt": "the self-contained instruction Nero should execute each time. Include what to investigate and what the final report should contain.",
  "channel": "telegram | discord | log",
  "target": "channel/chat id if provided, otherwise empty",
  "mode": "plan | build",
  "explanation": "one sentence describing the schedule in plain language"
}

Rules:
- Nero schedules are recurring. For daily/weekly/monthly requests use the right cron fields.
- Current time: ${now.toISOString()} (${localTime}).
- Default timezone: ${options.timezone}.
- Default delivery channel: ${options.source?.channel ?? 'log'}; target: ${options.source?.target ?? ''}.
- mode MUST be "plan" unless the user explicitly asks to modify code/files, commit, deploy, or execute active commands. Plan mode is read-only and safe.
- The prompt must be self-contained because Nero starts a fresh session for each run.
- Use the provided channel/target when the user says "send me", "on Telegram", etc.
- Do not include markdown fences or any prose outside the JSON.`;

  const response = await completeText(provider, {
    system,
    messages: [
      {
        role: 'user',
        content: `Workspace: ${options.workspace}\nRequest: ${text}`,
      },
    ],
    maxTokens: 1200,
    temperature: 0.1,
    signal: options.signal,
  });

  const parsed = extractJson<Record<string, unknown>>(response);
  if (!parsed) {
    throw new Error(`Could not parse a schedule from the model response: ${truncate(response, 300)}`);
  }

  const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'Scheduled task';
  const cron = typeof parsed.cron === 'string' ? parsed.cron.trim() : '';
  const timezone = typeof parsed.timezone === 'string' && parsed.timezone.trim() ? parsed.timezone.trim() : options.timezone;
  const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
  const channel =
    typeof parsed.channel === 'string' && parsed.channel.trim()
      ? parsed.channel.trim()
      : options.source?.channel ?? 'log';
  const target =
    typeof parsed.target === 'string' && parsed.target.trim()
      ? parsed.target.trim()
      : options.source?.target;
  const mode: Mode = parsed.mode === 'build' ? 'build' : 'plan';

  if (!cron) throw new Error('The model did not produce a cron expression.');
  if (!prompt) throw new Error('The model did not produce a task prompt.');

  try {
    new CronPattern(cron, timezone);
  } catch (error) {
    throw new Error(
      `Model produced an invalid cron expression "${cron}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    name,
    cron,
    timezone,
    prompt,
    channel,
    target,
    mode,
    explanation: typeof parsed.explanation === 'string' ? parsed.explanation : '',
  };
}

export class ConfiguredNotifier {
  constructor(
    private readonly config: NeroConfig,
    private readonly logger: Logger,
  ) {}

  async send(schedule: Schedule, text: string): Promise<void> {
    switch (schedule.channel) {
      case 'telegram':
        await this.sendTelegram(schedule, text);
        return;
      case 'discord':
        await this.sendDiscord(schedule, text);
        return;
      case 'webhook':
        await this.sendWebhook(schedule, text);
        return;
      default:
        this.logger.info(`[schedule:${schedule.name}] ${truncate(text, 4000)}`);
    }
  }

  private async sendTelegram(schedule: Schedule, text: string): Promise<void> {
    const token = this.config.gateway.telegram.token;
    if (!token) throw new Error('Telegram delivery requested but TELEGRAM_BOT_TOKEN is not configured.');
    if (!schedule.target) throw new Error('Telegram delivery requested but the schedule has no chat target.');

    for (const chunk of splitMessage(text, 4000)) {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: schedule.target,
          text: chunk,
          disable_web_page_preview: true,
        }),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`Telegram sendMessage failed (${response.status}): ${truncate(body, 300)}`);
      }
    }
  }

  private async sendDiscord(schedule: Schedule, text: string): Promise<void> {
    const webhookUrl = this.config.gateway.discord.webhookUrl;
    const token = this.config.gateway.discord.token;

    for (const chunk of splitMessage(text, 1900)) {
      if (webhookUrl) {
        const response = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: chunk }),
        });
        if (!response.ok) {
          throw new Error(`Discord webhook failed (${response.status}).`);
        }
      } else if (token && schedule.target) {
        const response = await fetch(
          `https://discord.com/api/v10/channels/${encodeURIComponent(schedule.target)}/messages`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bot ${token}`,
            },
            body: JSON.stringify({ content: chunk }),
          },
        );
        if (!response.ok) {
          const body = await response.text().catch(() => '');
          throw new Error(`Discord send failed (${response.status}): ${truncate(body, 300)}`);
        }
      } else {
        throw new Error('Discord delivery requested but neither a webhook nor a bot token + target is configured.');
      }
    }
  }

  private async sendWebhook(schedule: Schedule, text: string): Promise<void> {
    if (!schedule.target) throw new Error('Webhook schedule has no target URL.');
    const response = await fetch(schedule.target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule: schedule.name, text }),
    });
    if (!response.ok) throw new Error(`Webhook delivery failed (${response.status}).`);
  }
}
