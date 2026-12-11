import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import pc from 'picocolors';
import { NeroDatabase, findBrowserExecutable } from '@nero/core';
import { withEngine } from './context.js';

type CheckStatus = 'ok' | 'warn' | 'fail';

interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

function renderCheck(check: Check): string {
  const icon = check.status === 'ok' ? pc.green('✔') : check.status === 'warn' ? pc.yellow('!') : pc.red('✖');
  return `${icon} ${check.name.padEnd(24)} ${check.detail}`;
}

export function registerDoctor(program: Command): void {
  program
    .command('doctor')
    .description('Check the local installation, storage, providers and gateway setup')
    .action(async () => {
      const checks: Check[] = [];
      const [major, minor] = process.versions.node.split('.').map((part) => Number.parseInt(part, 10));
      const nodeOk = (major ?? 0) > 22 || ((major ?? 0) === 22 && (minor ?? 0) >= 13);
      checks.push({
        name: 'Node.js',
        status: nodeOk ? 'ok' : 'fail',
        detail: `${process.versions.node}${nodeOk ? '' : ' (need >= 22.13)'}`,
      });

      let ftsOk = false;
      let ftsDetail = '';
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nero-doctor-'));
      try {
        const db = new NeroDatabase(path.join(tempDir, 'check.db'));
        const row = db.get<{ ok: number }>(
          "SELECT count(*) AS ok FROM sqlite_master WHERE name = 'memories_fts'",
        );
        ftsOk = (row?.ok ?? 0) > 0;
        ftsDetail = ftsOk ? 'SQLite FTS5 ready' : 'schema loaded, FTS table missing';
        db.close();
      } catch (error) {
        ftsDetail = error instanceof Error ? error.message : String(error);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
      checks.push({ name: 'SQLite FTS5', status: ftsOk ? 'ok' : 'fail', detail: ftsDetail });

      await withEngine(program, async (engine) => {
        checks.push({
          name: 'Config',
          status: 'ok',
          detail: engine.paths.configFile,
        });
        checks.push({
          name: 'Workspace',
          status: fs.existsSync(engine.paths.workspace) ? 'ok' : 'fail',
          detail: engine.paths.workspace,
        });
        try {
          fs.accessSync(engine.paths.workspace, fs.constants.W_OK);
          checks.push({ name: 'Workspace write', status: 'ok', detail: 'writable' });
        } catch {
          checks.push({ name: 'Workspace write', status: 'warn', detail: 'read-only' });
        }

        const configured = engine.listProviders().filter((provider) => provider.configured && !provider.local);
        const localAvailable = engine.listProviders().some((provider) => provider.local);
        const current = engine.currentModel;
        checks.push({
          name: 'Model',
          status: configured.length > 0 || localAvailable ? 'ok' : 'warn',
          detail: current,
        });
        checks.push({
          name: 'Cloud providers',
          status: configured.length > 0 ? 'ok' : 'warn',
          detail: configured.map((provider) => provider.id).join(', ') || 'none configured (set an API key in .env)',
        });

        const { memory, userModel, skills, schedulesStore, config } = engine;
        checks.push({
          name: 'Memory',
          status: memory.enabled ? 'ok' : 'warn',
          detail: `${memory.count()} entries${memory.enabled ? '' : ' · disabled'}`,
        });
        checks.push({
          name: 'User model',
          status: userModel.get().updatedAt ? 'ok' : 'warn',
          detail: userModel.get().updatedAt ? engine.paths.userModelFile : 'empty so far',
        });
        checks.push({
          name: 'Skills',
          status: 'ok',
          detail: `${skills.list().length} installed`,
        });
        const mcpServers = engine.getStatus().mcp;
        const mcpReady = mcpServers.filter((server) => server.state === 'ready').length;
        const mcpFailures = mcpServers.filter((server) => server.state === 'error');
        const mcpAuth = mcpServers.filter((server) => server.state === 'auth-required');
        const mcpCounts = mcpServers.reduce(
          (total, server) => ({
            tools: total.tools + server.toolCount,
            resources: total.resources + server.resourceCount,
            prompts: total.prompts + server.promptCount,
          }),
          { tools: 0, resources: 0, prompts: 0 },
        );
        checks.push({
          name: 'MCP',
          status: mcpFailures.length > 0 || mcpAuth.length > 0 ? 'warn' : 'ok',
          detail:
            mcpServers.length === 0
              ? 'no servers configured'
              : `${mcpReady}/${mcpServers.length} ready · ${mcpCounts.tools} tools, ${mcpCounts.resources} resources, ${mcpCounts.prompts} prompts${mcpAuth.length ? ` · OAuth needed: ${mcpAuth.map((server) => server.name).join(', ')}` : ''}${mcpFailures.length ? ` · failed: ${mcpFailures.map((server) => server.name).join(', ')}` : ''}`,
        });
        checks.push({
          name: 'Schedules',
          status: config.scheduler.enabled ? 'ok' : 'warn',
          detail: `${schedulesStore.list().length} configured${config.scheduler.enabled ? '' : ' · scheduler disabled'}`,
        });

        if (!config.browser.enabled) {
          checks.push({ name: 'Browser', status: 'warn', detail: 'disabled' });
        } else {
          try {
            const executable = findBrowserExecutable(config.browser.executablePath);
            checks.push({
              name: 'Browser',
              status: executable ? 'ok' : 'warn',
              detail:
                executable ??
                'Chromium not found · install chromium or run `npx playwright install chromium`',
            });
          } catch (error) {
            checks.push({
              name: 'Browser',
              status: 'warn',
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        }
        const vision = engine.getStatus().vision;
        const search = engine.getStatus().search;
        const visionProvider = vision.provider
          ? engine.listProviders().find((provider) => provider.id === vision.provider)
          : undefined;
        checks.push({
          name: 'Vision',
          status: vision.enabled && visionProvider?.configured ? 'ok' : 'warn',
          detail: !vision.enabled
            ? 'disabled'
            : !vision.provider
              ? 'enabled but no vision provider configured'
              : !visionProvider?.configured
                ? `${vision.provider}/${vision.model ?? 'default'} · provider not configured (API key/base URL)`
                : `${vision.provider}/${vision.model ?? 'default'}`,
        });

        checks.push({
          name: 'Search',
          status: search.enabled && search.configured ? 'ok' : 'warn',
          detail: !search.enabled
            ? 'disabled'
            : !search.configured
              ? `${search.provider} · missing ${search.provider === 'searxng' ? 'baseUrl' : 'API key'}`
              : `${search.provider}${search.baseUrl ? ` · ${search.baseUrl}` : ''}`,
        });

        const gateway = config.gateway;
        const telegramReady = Boolean(gateway.telegram.token);
        const discordReady = Boolean(gateway.discord.token);
        checks.push({
          name: 'Telegram',
          status: telegramReady ? 'ok' : 'warn',
          detail: telegramReady ? 'token configured' : 'TELEGRAM_BOT_TOKEN not set',
        });
        checks.push({
          name: 'Discord',
          status: discordReady ? 'ok' : 'warn',
          detail: discordReady ? 'token configured' : 'DISCORD_BOT_TOKEN not set',
        });
        checks.push({
          name: 'HTTP API',
          status: gateway.api.enabled ? 'ok' : 'warn',
          detail: gateway.api.enabled ? `${gateway.api.host}:${gateway.api.port}` : 'disabled',
        });
        checks.push({
          name: 'Home',
          status: 'ok',
          detail: engine.paths.home,
        });
      });

      console.log(`\n${pc.bold('Nero doctor')}\n`);
      for (const check of checks) console.log(renderCheck(check));
      const failures = checks.filter((check) => check.status === 'fail');
      const warnings = checks.filter((check) => check.status === 'warn');
      console.log(
        `\n${failures.length === 0 ? pc.green('ready') : pc.red('not ready')}${
          warnings.length ? pc.dim(` · ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`) : ''
        }`,
      );
      if (failures.length > 0) process.exitCode = 1;
    });
}
