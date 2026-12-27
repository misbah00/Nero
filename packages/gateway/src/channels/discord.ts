import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  type Message,
} from 'discord.js';
import type { AttachmentInput, NeroEngine, SourceInfo } from '@nero/core';
import {
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_ATTACHMENT_FILES,
  createLogger,
  deliveryChunks,
  truncate,
  type Logger,
} from '@nero/core';
import type { ChannelSession, SessionRegistry } from '../session-registry.js';
import { ApprovalBroker } from '../approval-broker.js';
import { collectChat, formatReply, livePreview } from '../chat-runner.js';
import { downloadAttachment } from '../incoming-attachments.js';

export interface DiscordAdapterOptions {
  engine: NeroEngine;
  registry: SessionRegistry;
  logger: Logger;
}

export class DiscordAdapter {
  private readonly client: Client;
  private readonly logger: Logger;
  private readonly active = new Map<string, AbortController>();
  private readonly broker: ApprovalBroker;
  private userId?: string;

  constructor(private readonly options: DiscordAdapterOptions) {
    const token = options.engine.config.gateway.discord.token;
    if (!token) throw new Error('DISCORD_BOT_TOKEN is not configured.');
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
      partials: [Partials.Channel, Partials.Message],
    });
    this.logger = options.logger.child('discord');
    this.broker = new ApprovalBroker({
      notify: async (key, request) => {
        const detail = request.detail ? `\n${truncate(request.detail, 500)}` : '';
        await this.sendTo(key, `🔐 **Approval required**\n${request.summary}\n_${request.action} · ${request.risk} risk_${detail}\n\nReply \`yes\` to allow once or \`no\` to deny.`);
      },
    });
    this.registerHandlers();
  }

  get status(): string {
    return this.client.isReady() ? 'running' : 'stopped';
  }

  private allowed(message: Message): boolean {
    const allowed = this.options.engine.config.gateway.discord.allowedGuilds;
    if (allowed.length === 0) return true;
    return Boolean(message.guildId && allowed.includes(message.guildId));
  }

  private async sendTo(channelId: string, text: string): Promise<void> {
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) return;
      for (const chunk of deliveryChunks(text, 1900)) {
        await channel.send(chunk);
      }
    } catch (error) {
      this.logger.warn('Discord send failed', {
        channel: channelId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private registerHandlers(): void {
    this.client.once(Events.ClientReady, (client) => {
      this.userId = client.user.id;
      this.logger.info(`Discord bot ${client.user.tag} running`);
    });

    this.client.on(Events.MessageCreate, (message) => {
      void this.handleMessage(message).catch((error: unknown) => {
        this.logger.error('Discord message handler failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
  }

  private async handleMessage(message: Message): Promise<void> {
    if (message.author.bot) return;
    if (!message.content.trim() && message.attachments.size === 0) return;
    if (!this.allowed(message)) {
      await message.reply('This server is not authorised to use Nero.').catch(() => undefined);
      return;
    }

    const key = message.channelId;
    const mentioned = Boolean(this.userId && message.mentions.has(this.userId));
    const dm = message.channel.isDMBased();
    const prefix = message.content.match(/^!nero\b\s*/i);
    if (!dm && !mentioned && !prefix) return;

    let text = message.content;
    if (mentioned && this.userId) {
      text = text.replace(new RegExp(`<@!?${this.userId}>`, 'g'), '');
    }
    text = text.replace(/^!nero\b\s*/i, '').trim();
    if (!text && message.attachments.size === 0) {
      await message.reply('Send a task, attach a file, or use `!nero help` for commands.').catch(() => undefined);
      return;
    }

    if (await this.broker.resolveFromMessage(key, text)) {
      await message.reply(/^y/i.test(text) ? 'Approved — continuing.' : 'Denied.').catch(() => undefined);
      return;
    }

    const command = text.toLowerCase();
    if (command === 'help' || command === '?') {
      await message.reply(this.helpText()).catch(() => undefined);
      return;
    }
    if (command === 'new') {
      await this.broker.cancel(key);
      this.active.get(key)?.abort();
      this.active.delete(key);
      const previous = this.options.registry.get(key);
      const session = this.options.engine.createSession({
        title: `Discord ${message.author.username}`,
        mode: previous?.mode ?? this.options.engine.config.mode,
        workspace: this.options.engine.paths.workspace,
      });
      this.options.registry.set(key, { sessionId: session.id, mode: session.mode, model: previous?.model });
      await message.reply(`Started a new session (${session.id}).`).catch(() => undefined);
      return;
    }
    if (command.startsWith('mode ')) {
      const requested = command.slice(5).trim();
      const entry = this.ensureEntry(key, message.author.username);
      if (requested !== 'build' && requested !== 'plan') {
        await message.reply(`Current mode: ${entry.mode}. Use \`mode build\` or \`mode plan\`.`).catch(() => undefined);
        return;
      }
      this.options.engine.setSessionMode(entry.sessionId, requested);
      this.options.registry.update(key, { mode: requested });
      await message.reply(`Mode set to ${requested}.`).catch(() => undefined);
      return;
    }
    if (command.startsWith('model')) {
      const requested = text.slice(5).trim();
      const entry = this.ensureEntry(key, message.author.username);
      if (!requested) {
        await message.reply(`Model: ${entry.model ?? this.options.engine.currentModel}`).catch(() => undefined);
        return;
      }
      try {
        const selection = await this.options.engine.setDefaultModel(requested);
        this.options.registry.update(key, { model: `${selection.provider}/${selection.model}` });
        await message.reply(`Model switched to ${selection.provider}/${selection.model}.`).catch(() => undefined);
      } catch (error) {
        await message.reply(`Could not switch model: ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
      }
      return;
    }
    if (command === 'status') {
      const status = this.options.engine.getStatus();
      const entry = this.ensureEntry(key, message.author.username);
      await message
        .reply(
          `Nero v${status.version}\nModel: ${entry.model ?? status.model}\nMode: ${entry.mode}\nSessions: ${status.sessions} · memories: ${status.memories} · skills: ${status.skills} · schedules: ${status.schedules}`,
        )
        .catch(() => undefined);
      return;
    }
    if (command === 'schedules') {
      const schedules = this.options.engine.listSchedules();
      await message
        .reply(
          schedules.length === 0
            ? 'No scheduled tasks.'
            : truncate(
                schedules
                  .map(
                    (schedule) =>
                      `${schedule.enabled ? '▶' : '⏸'} **${schedule.name}** — \`${schedule.cron}\` (${schedule.timezone}) → ${schedule.channel}`,
                  )
                  .join('\n'),
                1900,
              ),
        )
        .catch(() => undefined);
      return;
    }
    if (command === 'stop') {
      const hadApproval = await this.broker.cancel(key);
      const controller = this.active.get(key);
      controller?.abort();
      this.active.delete(key);
      await message.reply(controller || hadApproval ? 'Stopped.' : 'Nothing is running.').catch(() => undefined);
      return;
    }

    if (this.active.has(key)) {
      await message.reply('Still working. Use `stop` to cancel first.').catch(() => undefined);
      return;
    }

    const entry = this.ensureEntry(key, message.author.username);
    const controller = new AbortController();
    this.active.set(key, controller);
    const source: SourceInfo = {
      channel: 'discord',
      target: key,
      userId: message.author.id,
      userName: message.author.username,
    };

    const files = [...message.attachments.values()];
    if (files.length > MAX_ATTACHMENT_FILES) {
      this.active.delete(key);
      await message.reply(`Attach at most ${MAX_ATTACHMENT_FILES} files per message.`).catch(() => undefined);
      return;
    }

    let statusMessage: Message | undefined;
    let toolNames: string[] = [];
    let preview = '';
    let previewAtTool = '';
    try {
      const attachments: AttachmentInput[] = [];
      for (const file of files) {
        if (file.size > MAX_ATTACHMENT_FILE_BYTES) {
          throw new Error(
            `${file.name} is ${(file.size / (1024 * 1024)).toFixed(1)} MB; the limit is ${(MAX_ATTACHMENT_FILE_BYTES / (1024 * 1024)).toFixed(1)} MB.`,
          );
        }
        attachments.push(
          await downloadAttachment({
            dir: this.options.engine.paths.attachmentsDir,
            url: file.url,
            name: file.name,
          }),
        );
      }

      if ('sendTyping' in message.channel) await message.channel.sendTyping().catch(() => undefined);
      statusMessage = await message.reply('⏳ working…');
      let lastEdit = 0;
      const startedAt = Date.now();

      const reply = await collectChat({
        engine: this.options.engine,
        sessionId: entry.sessionId,
        prompt: text,
        mode: entry.mode,
        model: entry.model,
        source,
        signal: controller.signal,
        approve: this.broker.handler(key),
        attachments,
        onEvent: (event) => {
          if (event.type === 'tool-start') {
            previewAtTool = preview;
            toolNames.push(event.name);
          } else if (event.type === 'text-delta') preview += event.text;
          else if (event.type === 'stream-reset') preview = previewAtTool;
          const now = Date.now();
          if (statusMessage && now - lastEdit > 2600) {
            lastEdit = now;
            void statusMessage.edit(livePreview(preview, toolNames)).catch(() => undefined);
          }
        },
      });

      const finalText = formatReply(reply, { includeTools: true });
      if (statusMessage) {
        await statusMessage.edit(truncate(finalText, 1950)).catch(async () => {
          await this.sendTo(key, finalText);
          await statusMessage?.delete().catch(() => undefined);
        });
      } else {
        await this.sendTo(key, finalText);
      }
      this.logger.info('Discord task finished', {
        channel: key,
        durationMs: Date.now() - startedAt,
        tokens: reply.usage?.totalTokens,
      });
    } catch (error) {
      this.logger.error('Discord task failed', {
        channel: key,
        error: error instanceof Error ? error.message : String(error),
      });
      await message.reply(`⚠️ ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
    } finally {
      this.active.delete(key);
      this.broker.cancel(key);
    }
  }

  private helpText(): string {
    return [
      '**Nero commands**',
      '`!nero <task>` or mention me in a server — run a task',
      '`new` — fresh session',
      '`mode build|plan` — switch autonomy level',
      '`model provider/model` — switch model',
      '`status` — engine status',
      '`schedules` — list scheduled tasks',
      '`stop` — cancel the current run',
      '',
      'In plan mode Nero is read-only and asks for approval before writes or commands. Reply `yes`/`no` to approve.',
      'Attach images, PDFs, DOCX, XLSX or text/code files to a message (with optional text) to analyze them.',
    ].join('\n');
  }

  private ensureEntry(key: string, username: string): ChannelSession {
    const existing = this.options.registry.get(key);
    if (existing && this.options.engine.getSession(existing.sessionId)) return existing;
    const session = this.options.engine.createSession({
      title: `Discord ${username}`,
      mode: this.options.engine.config.mode,
      workspace: this.options.engine.paths.workspace,
    });
    const entry: ChannelSession = { sessionId: session.id, mode: session.mode, model: existing?.model };
    this.options.registry.set(key, entry);
    return entry;
  }

  async start(): Promise<void> {
    const token = this.options.engine.config.gateway.discord.token;
    if (!token) throw new Error('DISCORD_BOT_TOKEN is not configured.');
    await this.client.login(token);
    await new Promise<void>((resolve) => {
      if (this.client.isReady()) {
        resolve();
        return;
      }
      this.client.once(Events.ClientReady, () => resolve());
    });
  }

  async stop(): Promise<void> {
    this.broker.cancelAll();
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    await this.client.destroy();
  }
}
