import { Bot, type Context } from 'grammy';
import type { AttachmentInput, NeroEngine, SourceInfo } from '@nero/core';
import {
  MAX_ATTACHMENT_FILES,
  createLogger,
  deliveryChunks,
  truncate,
} from '@nero/core';
import type { ChannelSession } from '../session-registry.js';
import type { SessionRegistry } from '../session-registry.js';
import { ApprovalBroker } from '../approval-broker.js';
import { collectChat, formatReply, livePreview } from '../chat-runner.js';
import { downloadAttachment } from '../incoming-attachments.js';

export interface TelegramAdapterOptions {
  engine: NeroEngine;
  registry: SessionRegistry;
  logger: ReturnType<typeof createLogger>;
}

export class TelegramAdapter {
  private readonly bot: Bot;
  private readonly logger: ReturnType<typeof createLogger>;
  private readonly active = new Map<string, AbortController>();
  private readonly broker: ApprovalBroker;
  private running = false;

  constructor(private readonly options: TelegramAdapterOptions) {
    const token = options.engine.config.gateway.telegram.token;
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
    this.bot = new Bot(token);
    this.logger = options.logger.child('telegram');
    this.broker = new ApprovalBroker({
      notify: async (key, request) => {
        const detail = request.detail ? `\n${truncate(request.detail, 500)}` : '';
        await this.sendTo(key, `🔐 ${request.summary}\n_${request.action} · ${request.risk} risk_${detail}\n\nReply “yes” to allow once or “no” to deny.`);
      },
    });
    this.registerHandlers();
  }

  get enabled(): boolean {
    return true;
  }

  get status(): string {
    return this.running ? 'running' : 'stopped';
  }

  private allowed(chatId: string): boolean {
    const allowed = this.options.engine.config.gateway.telegram.allowedChats;
    return allowed.length === 0 || allowed.includes(chatId);
  }

  private async sendTo(chatId: string, text: string): Promise<void> {
    for (const chunk of deliveryChunks(text, 3800)) {
      await this.bot.api.sendMessage(chatId, chunk).catch((error: unknown) => {
        this.logger.warn('Telegram send failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  private registerHandlers(): void {
    this.bot.command('start', async (ctx) => {
      await ctx.reply(
        'Nero is online. Send a task or question.\n\n' +
          '/new — fresh session\n/mode build|plan — switch mode\n/model provider/model — switch model\n' +
          '/status — engine status\n/schedules — recurring tasks\n/stop — cancel the current run\n/help — commands',
      );
    });

    this.bot.command('help', async (ctx) => {
      await ctx.reply(
        'Commands:\n' +
          '/new — start a fresh session\n' +
          '/mode build|plan — switch between autonomy and read-only plan mode\n' +
          '/model provider/model — switch model for this chat\n' +
          '/status — current model, mode, memory and schedule counts\n' +
          '/schedules — list scheduled tasks\n' +
          '/stop — cancel the running task\n\n' +
          'In plan mode Nero reads and analyses only; writes and commands ask for approval. Reply yes/no to approve.\n\n' +
          'Send an image, PDF, DOCX, XLSX or text/code file (with an optional caption) to analyze it.',
      );
    });

    this.bot.command('new', async (ctx) => {
      const key = ctx.chat.id.toString();
      await this.broker.cancel(key);
      this.active.get(key)?.abort();
      this.active.delete(key);
      const previous = this.options.registry.get(key);
      const session = this.options.engine.createSession({
        title: `Telegram ${ctx.from?.first_name ?? ctx.chat.id}`,
        mode: previous?.mode ?? this.options.engine.config.mode,
        workspace: this.options.engine.paths.workspace,
      });
      this.options.registry.set(key, { sessionId: session.id, mode: session.mode, model: previous?.model });
      await ctx.reply(`Started a new session (${session.id}).`);
    });

    this.bot.command('mode', async (ctx) => {
      const key = ctx.chat.id.toString();
      const requested = ctx.match.trim().toLowerCase();
      const entry = this.ensureEntry(key, ctx.from?.first_name);
      if (requested !== 'build' && requested !== 'plan') {
        await ctx.reply(`Current mode: ${entry.mode}. Use /mode build or /mode plan.`);
        return;
      }
      this.options.engine.setSessionMode(entry.sessionId, requested);
      this.options.registry.update(key, { mode: requested });
      await ctx.reply(
        requested === 'plan'
          ? 'Plan mode: read-only. Writes and commands will ask for approval.'
          : 'Build mode: full autonomy inside the workspace. High-risk commands still require approval.',
      );
    });

    this.bot.command('model', async (ctx) => {
      const key = ctx.chat.id.toString();
      const requested = ctx.match.trim();
      const entry = this.ensureEntry(key, ctx.from?.first_name);
      if (!requested) {
        const current = entry.model ?? this.options.engine.currentModel;
        await ctx.reply(`Model for this chat: ${current}\nSwitch with /model provider/model.`);
        return;
      }
      try {
        const selection = await this.options.engine.setDefaultModel(requested);
        this.options.registry.update(key, { model: `${selection.provider}/${selection.model}` });
        await ctx.reply(`Model switched to ${selection.provider}/${selection.model}.`);
      } catch (error) {
        await ctx.reply(`Could not switch model: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    this.bot.command('status', async (ctx) => {
      const status = this.options.engine.getStatus();
      const key = ctx.chat.id.toString();
      const entry = this.ensureEntry(key, ctx.from?.first_name);
      await ctx.reply(
        `Nero v${status.version}\nModel: ${entry.model ?? status.model}\nDefault mode: ${entry.mode}\nWorkspace: ${status.workspace}\nSessions: ${status.sessions} · memories: ${status.memories} · skills: ${status.skills} · schedules: ${status.schedules}`,
      );
    });

    this.bot.command('schedules', async (ctx) => {
      const schedules = this.options.engine.listSchedules();
      if (schedules.length === 0) {
        await ctx.reply('No scheduled tasks.');
        return;
      }
      await ctx.reply(
        schedules
          .map(
            (schedule) =>
              `${schedule.enabled ? '▶' : '⏸'} ${schedule.name}\n  ${schedule.cron} (${schedule.timezone}) → ${schedule.channel}${schedule.target ? `:${schedule.target}` : ''}\n  ${schedule.nextRun ? `next ${new Date(schedule.nextRun).toLocaleString()}` : 'no next run'}`,
          )
          .join('\n\n'),
      );
    });

    this.bot.command('stop', async (ctx) => {
      const key = ctx.chat.id.toString();
      const hadApproval = await this.broker.cancel(key, false);
      const controller = this.active.get(key);
      controller?.abort();
      this.active.delete(key);
      await ctx.reply(controller || hadApproval ? 'Stopped.' : 'Nothing is running.');
    });

    this.bot.on('message:text', async (ctx) => {
      const key = ctx.chat.id.toString();
      if (!this.allowed(key)) {
        await ctx.reply('This chat is not authorised to use Nero.');
        return;
      }

      const text = ctx.message.text.trim();
      if (await this.broker.resolveFromMessage(key, text)) {
        await ctx.reply(text.toLowerCase().startsWith('y') ? 'Approved — continuing.' : 'Denied.');
        return;
      }
      await this.startTask(ctx, key, text, []);
    });

    this.bot.on('message:photo', async (ctx) => {
      const key = ctx.chat.id.toString();
      if (!this.allowed(key)) {
        await ctx.reply('This chat is not authorised to use Nero.');
        return;
      }
      const photo = ctx.message.photo.at(-1);
      if (!photo) return;
      await this.startAttachmentTask(
        ctx,
        key,
        ctx.message.caption ?? '',
        photo.file_id,
        `photo-${photo.file_unique_id}.jpg`,
      );
    });

    this.bot.on('message:document', async (ctx) => {
      const key = ctx.chat.id.toString();
      if (!this.allowed(key)) {
        await ctx.reply('This chat is not authorised to use Nero.');
        return;
      }
      const document = ctx.message.document;
      await this.startAttachmentTask(
        ctx,
        key,
        ctx.message.caption ?? '',
        document.file_id,
        document.file_name ?? `document-${document.file_unique_id}`,
      );
    });

    this.bot.catch((error) => {
      this.logger.error('Telegram update failed', { error: error.message });
    });
  }

  private async startAttachmentTask(
    ctx: Context,
    key: string,
    caption: string,
    fileId: string,
    name: string,
  ): Promise<void> {
    if (this.active.has(key)) {
      await ctx.reply('Still working. Use /stop to cancel before sending another task.');
      return;
    }
    try {
      await ctx.replyWithChatAction('typing').catch(() => undefined);
      const attachment = await this.fetchTelegramAttachment(fileId, name);
      await this.startTask(ctx, key, caption, [attachment]);
    } catch (error) {
      await ctx.reply(`⚠️ Could not attach that file: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async fetchTelegramAttachment(fileId: string, name: string): Promise<AttachmentInput> {
    const token = this.options.engine.config.gateway.telegram.token;
    const file = await this.bot.api.getFile(fileId);
    if (!file.file_path) throw new Error('Telegram did not return a file path.');
    return downloadAttachment({
      dir: this.options.engine.paths.attachmentsDir,
      url: `https://api.telegram.org/file/bot${token}/${file.file_path}`,
      name,
      fallbackName: name,
    });
  }

  private async startTask(
    ctx: Context,
    key: string,
    text: string,
    attachments: AttachmentInput[],
  ): Promise<void> {
    if (!text.trim() && attachments.length === 0) return;
    if (this.active.has(key)) {
      await ctx.reply('Still working. Use /stop to cancel before sending another task.');
      return;
    }
    if (attachments.length > MAX_ATTACHMENT_FILES) {
      await ctx.reply(`Attach at most ${MAX_ATTACHMENT_FILES} files per message.`);
      return;
    }

    const entry = this.ensureEntry(key, ctx.from?.first_name);
    const controller = new AbortController();
    this.active.set(key, controller);
    const source: SourceInfo = {
      channel: 'telegram',
      target: key,
      userId: ctx.from?.id.toString(),
      userName: ctx.from?.username ?? ctx.from?.first_name,
    };

    let statusMessageId: number | undefined;
    let toolNames: string[] = [];
    try {
      await ctx.replyWithChatAction('typing').catch(() => undefined);
      const status = await ctx.reply('⏳ working…');
      statusMessageId = status.message_id;
      let lastEdit = 0;
      const startedAt = Date.now();
      let preview = '';
      let previewAtTool = '';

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
          } else if (event.type === 'text-delta') {
            preview += event.text;
          } else if (event.type === 'stream-reset') {
            preview = previewAtTool;
          }
          const now = Date.now();
          if (statusMessageId && now - lastEdit > 2400) {
            lastEdit = now;
            const snapshot = livePreview(preview, toolNames);
            if (snapshot !== 'working…') {
              void ctx.api
                .editMessageText(key, statusMessageId, snapshot)
                .catch(() => undefined);
            }
          }
        },
      });

      const finalText = formatReply(reply, { includeTools: true });
      if (statusMessageId) {
        await ctx.api.editMessageText(key, statusMessageId, truncate(finalText, 3900)).catch(async () => {
          await this.sendTo(key, finalText);
          await ctx.api.deleteMessage(key, statusMessageId as number).catch(() => undefined);
        });
      } else {
        await this.sendTo(key, finalText);
      }
      this.logger.info('Telegram task finished', {
        chat: key,
        durationMs: Date.now() - startedAt,
        tokens: reply.usage?.totalTokens,
      });
    } catch (error) {
      this.logger.error('Telegram task failed', {
        chat: key,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.sendTo(key, `⚠️ ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.active.delete(key);
      this.broker.cancel(key, false);
    }
  }

  private ensureEntry(key: string, firstName?: string): ChannelSession {
    const existing = this.options.registry.get(key);
    if (existing) {
      const session = this.options.engine.getSession(existing.sessionId);
      if (session) return existing;
    }
    const session = this.options.engine.createSession({
      title: `Telegram ${firstName ?? key}`,
      mode: this.options.engine.config.mode,
      workspace: this.options.engine.paths.workspace,
    });
    const entry: ChannelSession = {
      sessionId: session.id,
      mode: session.mode,
      model: existing?.model,
    };
    this.options.registry.set(key, entry);
    return entry;
  }

  async start(): Promise<void> {
    const me = await this.bot.api.getMe();
    this.logger.info(`Telegram bot @${me.username} starting`);
    void this.bot
      .start({
        onStart: (info) => {
          this.running = true;
          this.logger.info(`Telegram bot @${info.username} running`);
        },
      })
      .catch((error: unknown) => {
        this.running = false;
        this.logger.error('Telegram polling stopped', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  async stop(): Promise<void> {
    this.running = false;
    this.broker.cancelAll();
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    await this.bot.stop().catch(() => undefined);
  }
}
