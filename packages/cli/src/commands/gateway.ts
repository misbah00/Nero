import type { Command } from 'commander';
import pc from 'picocolors';
import { globalOptions } from './context.js';

interface GatewayCommandOptions {
  scheduler?: boolean;
}

export function registerGateway(program: Command): void {
  program
    .command('gateway')
    .description('Run the 24/7 host: Telegram, Discord, HTTP API and the cron scheduler')
    .option('--no-scheduler', 'do not start the cron scheduler')
    .action(async (options: GatewayCommandOptions) => {
      const globals = globalOptions(program);
      const { startGateway, formatGatewayStatus } = await import('@nero/gateway');
      const handle = await startGateway({
        home: globals.home,
        workspace: globals.workspace,
        startScheduler: options.scheduler !== false,
      });

      console.log(`\n${formatGatewayStatus(handle.status())}\n`);
      console.log(pc.dim('Press Ctrl+C to stop.\n'));

      let closing = false;
      const shutdown = async (signal: string): Promise<void> => {
        if (closing) return;
        closing = true;
        console.log(pc.dim(`\n${signal} received, shutting down…`));
        await handle.close();
        process.exit(0);
      };
      process.on('SIGINT', () => void shutdown('SIGINT'));
      process.on('SIGTERM', () => void shutdown('SIGTERM'));
      await new Promise<void>(() => undefined);
    });
}
