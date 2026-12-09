import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NeroEngine, createLogger, type Logger, type Mode } from '@nero/core';
import { SessionRegistry } from './session-registry.js';
import { TelegramAdapter } from './channels/telegram.js';
import { DiscordAdapter } from './channels/discord.js';
import { ApiServer } from './api/server.js';

export * from './session-registry.js';
export * from './approval-broker.js';
export * from './chat-runner.js';
export * from './channels/telegram.js';
export * from './channels/discord.js';
export * from './api/server.js';

export interface GatewayOptions {
  home?: string;
  workspace?: string;
  engine?: NeroEngine;
  startScheduler?: boolean;
  logger?: Logger;
}

export interface GatewayStatus {
  version: string;
  home: string;
  workspace: string;
  model: string;
  mode: Mode;
  telegram: 'running' | 'disabled' | 'error';
  discord: 'running' | 'disabled' | 'error';
  api?: string;
  apiStatus: 'running' | 'disabled' | 'error';
  scheduler: boolean;
  sessions: number;
  schedules: number;
}

export interface GatewayHandle {
  engine: NeroEngine;
  status(): GatewayStatus;
  close(): Promise<void>;
}

/**
 * Starts every configured Nero surface: Telegram, Discord, the HTTP API and
 * the cron scheduler. All of them share one core engine.
 */
export async function startGateway(options: GatewayOptions = {}): Promise<GatewayHandle> {
  const engine = options.engine ?? (await NeroEngine.create({ home: options.home, workspace: options.workspace, loggerStderr: true }));
  const ownsEngine = !options.engine;
  const logger = (options.logger ?? engine.logger).child('gateway');
  const config = engine.config;
  const registry = new SessionRegistry(path.join(engine.paths.home, 'gateway-sessions.json'), logger);

  let telegram: TelegramAdapter | undefined;
  let discord: DiscordAdapter | undefined;
  let api: ApiServer | undefined;
  let telegramState: GatewayStatus['telegram'] = 'disabled';
  let discordState: GatewayStatus['discord'] = 'disabled';
  let apiState: GatewayStatus['apiStatus'] = 'disabled';
  let closed = false;

  if (config.gateway.telegram.enabled || config.gateway.telegram.token) {
    if (!config.gateway.telegram.token) {
      logger.warn('Telegram is enabled but TELEGRAM_BOT_TOKEN is missing.');
      telegramState = 'error';
    } else {
      telegram = new TelegramAdapter({ engine, registry, logger });
      try {
        await telegram.start();
        telegramState = 'running';
      } catch (error) {
        telegramState = 'error';
        logger.error('Could not start Telegram', {
          error: error instanceof Error ? error.message : String(error),
        });
        telegram = undefined;
      }
    }
  }

  if (config.gateway.discord.enabled || config.gateway.discord.token) {
    if (!config.gateway.discord.token) {
      logger.warn('Discord is enabled but DISCORD_BOT_TOKEN is missing.');
      discordState = 'error';
    } else {
      discord = new DiscordAdapter({ engine, registry, logger });
      try {
        await discord.start();
        discordState = 'running';
      } catch (error) {
        discordState = 'error';
        logger.error('Could not start Discord', {
          error: error instanceof Error ? error.message : String(error),
        });
        discord = undefined;
      }
    }
  }

  if (config.gateway.api.enabled) {
    api = new ApiServer({ engine, logger });
    try {
      await api.start();
      apiState = 'running';
    } catch (error) {
      apiState = 'error';
      logger.error('Could not start the HTTP API', {
        error: error instanceof Error ? error.message : String(error),
      });
      api = undefined;
    }
  }

  if (options.startScheduler !== false && config.scheduler.enabled) {
    engine.startScheduler();
    logger.info('Scheduler started');
  }

  if (telegramState === 'disabled' && discordState === 'disabled' && apiState === 'disabled' && !config.scheduler.enabled) {
    logger.warn(
      'No gateway surface is enabled. Set TELEGRAM_BOT_TOKEN, DISCORD_BOT_TOKEN or NERO_API_ENABLED=1, or enable the scheduler.',
    );
  }

  const handle: GatewayHandle = {
    engine,
    status: () => ({
      version: engine.getStatus().version,
      home: engine.paths.home,
      workspace: engine.paths.workspace,
      model: engine.currentModel,
      mode: engine.config.mode,
      telegram: telegramState,
      discord: discordState,
      apiStatus: apiState,
      api: api ? api.baseUrl : undefined,
      scheduler: Boolean(config.scheduler.enabled),
      sessions: engine.listSessions({ limit: 200 }).length,
      schedules: engine.listSchedules().length,
    }),
    close: async () => {
      if (closed) return;
      closed = true;
      logger.info('Shutting down gateway');
      await Promise.allSettled([telegram?.stop(), discord?.stop(), api?.stop()]);
      engine.stopScheduler();
      if (ownsEngine) await engine.dispose();
      else await engine.flush();
    },
  };

  return handle;
}

export function formatGatewayStatus(status: GatewayStatus): string {
  const state = (value: string): string => (value === 'running' ? 'running' : value === 'error' ? 'error' : 'disabled');
  return [
    `Nero gateway · model ${status.model} · ${status.mode} mode`,
    `home ${status.home}`,
    `workspace ${status.workspace}`,
    `telegram ${state(status.telegram)} · discord ${state(status.discord)} · api ${state(status.apiStatus)}${status.api ? ` (${status.api})` : ''}`,
    `scheduler ${status.scheduler ? 'running' : 'disabled'} · ${status.schedules} schedule(s) · ${status.sessions} session(s)`,
  ].join('\n');
}

function parseArgs(argv: string[]): GatewayOptions {
  const options: GatewayOptions = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--home') options.home = argv[++index];
    else if (arg === '--workspace' || arg === '-C') options.workspace = argv[++index];
    else if (arg === '--no-scheduler') options.startScheduler = false;
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const handle = await startGateway(options);
  process.stderr.write(`\n${formatGatewayStatus(handle.status())}\n\n`);

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    process.stderr.write(`\n${signal} received, shutting down…\n`);
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  // Keep the process alive: bot clients and the scheduler own long-lived handles.
  await new Promise<void>(() => undefined);
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  main().catch((error: unknown) => {
    const logger = createLogger({ stderr: true });
    logger.error('Gateway failed to start', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });
}
