import type { Command } from 'commander';
import pc from 'picocolors';
import {
  loadConfig,
  persistMcpSettings,
  type McpServerSettings,
  type McpServerStatus,
  type McpTransport,
} from '@nero/core';
import { globalOptions, withEngine } from './context.js';

interface McpAddOptions {
  transport?: string;
  command?: string;
  arg: string[];
  env: string[];
  cwd?: string;
  url?: string;
  header: string[];
  timeout?: string;
  force?: boolean;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parsePairs(values: string[], label: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of values) {
    const index = entry.indexOf('=');
    if (index <= 0) throw new Error(`${label} must use KEY=VALUE syntax, got "${entry}".`);
    result[entry.slice(0, index)] = entry.slice(index + 1);
  }
  return result;
}

function stateLabel(status: McpServerStatus): string {
  switch (status.state) {
    case 'ready':
      return pc.green('ready');
    case 'connecting':
      return pc.yellow('connecting');
    case 'error':
      return pc.red('error');
    default:
      return pc.dim('disabled');
  }
}

function printStatus(status: McpServerStatus): void {
  console.log(
    `${stateLabel(status).padEnd(18)} ${pc.bold(status.name)}  ${pc.dim(status.transport)}  ${status.toolCount} tool(s)`,
  );
  if (status.tools.length > 0) console.log(pc.dim(`  ${status.tools.join(', ')}`));
  if (status.error) console.log(pc.red(`  ${status.error}`));
}

function validateTransport(raw: string | undefined, hasUrl: boolean): McpTransport {
  const value = raw ?? (hasUrl ? 'http' : 'stdio');
  if (value !== 'stdio' && value !== 'http' && value !== 'sse') {
    throw new Error(`Transport must be stdio, http or sse, got "${value}".`);
  }
  return value;
}

function loadForConfig(program: Command): ReturnType<typeof loadConfig> {
  const globals = globalOptions(program);
  return loadConfig({ home: globals.home, workspace: globals.workspace });
}

export function registerMcp(program: Command): void {
  const mcp = program.command('mcp').description('Manage Model Context Protocol servers and their tools');

  mcp
    .command('list', { isDefault: true })
    .description('Connect to configured MCP servers and show their status')
    .option('--json', 'output JSON')
    .action(async (options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const statuses = engine.getStatus().mcp;
        if (options.json) {
          console.log(JSON.stringify(statuses, null, 2));
          return;
        }
        if (statuses.length === 0) {
          console.log(pc.dim('No MCP servers configured.'));
          console.log(pc.dim('Add one with `nero mcp add <name> --command <executable> --arg <value>`.'));
          return;
        }
        for (const status of statuses) printStatus(status);
        console.log('');
        console.log(pc.dim(`Config: ${engine.paths.configFile}`));
      });
    });

  mcp
    .command('tools [server]')
    .description('List tools exposed by connected MCP servers')
    .option('--json', 'output JSON')
    .action(async (server: string | undefined, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const tools = engine.listMcpTools().filter((tool) => !server || tool.server === server);
        if (options.json) {
          console.log(JSON.stringify(tools, null, 2));
          return;
        }
        if (tools.length === 0) {
          console.log(pc.dim(server ? `No tools from MCP server "${server}".` : 'No MCP tools available.'));
          return;
        }
        for (const tool of tools) {
          const kind = tool.readOnly ? pc.green('read-only') : tool.destructive ? pc.red('destructive') : pc.yellow('mutating');
          console.log(`${pc.bold(tool.exposedName)}  ${kind}`);
          console.log(pc.dim(`  server ${tool.server} · tool ${tool.name}`));
          console.log(`  ${tool.description.split('\n')[0]}`);
        }
      });
    });

  mcp
    .command('add <name>')
    .description('Add or update an MCP server in the Nero config')
    .option('--transport <transport>', 'stdio, http or sse (inferred from --command/--url)')
    .option('--command <executable>', 'stdio server command')
    .option('--arg <value>', 'stdio command argument (repeatable)', collect, [])
    .option('--env <key=value>', 'stdio environment variable (repeatable)', collect, [])
    .option('--cwd <dir>', 'stdio working directory (defaults to the workspace)')
    .option('--url <url>', 'http/sse endpoint')
    .option('--header <key=value>', 'http/sse header (repeatable)', collect, [])
    .option('--timeout <ms>', 'per-request timeout in milliseconds')
    .option('--force', 'replace an existing server with the same name')
    .action((name: string, options: McpAddOptions) => {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) {
        throw new Error('MCP server name must use letters, numbers, dashes or underscores.');
      }
      const loaded = loadForConfig(program);
      if (loaded.config.mcp.servers[name] && !options.force) {
        throw new Error(`MCP server "${name}" already exists. Use --force to replace it.`);
      }
      const transport = validateTransport(options.transport, Boolean(options.url));
      if (transport === 'stdio' && !options.command) {
        throw new Error('stdio servers need --command <executable>.');
      }
      if (transport !== 'stdio' && !options.url) {
        throw new Error(`${transport} servers need --url <url>.`);
      }

      const settings: McpServerSettings = { enabled: true, transport };
      if (transport === 'stdio') {
        settings.command = options.command;
        if (options.arg.length > 0) settings.args = options.arg;
        const env = parsePairs(options.env, '--env');
        if (Object.keys(env).length > 0) settings.env = env;
        if (options.cwd) settings.cwd = options.cwd;
      } else {
        settings.url = options.url;
        const headers = parsePairs(options.header, '--header');
        if (Object.keys(headers).length > 0) settings.headers = headers;
      }
      if (options.timeout !== undefined) {
        const timeout = Number(options.timeout);
        if (!Number.isFinite(timeout) || timeout < 1_000) {
          throw new Error('--timeout must be a number of milliseconds (minimum 1000).');
        }
        settings.timeoutMs = Math.round(timeout);
      }

      const next = { ...loaded.config.mcp.servers, [name]: settings };
      persistMcpSettings(loaded.paths, { enabled: loaded.config.mcp.enabled, servers: next });
      console.log(`${pc.green(loaded.config.mcp.servers[name] ? 'updated' : 'added')} MCP server ${pc.bold(name)} (${transport})`);
      console.log(pc.dim(`Saved to ${loaded.paths.configFile}. Run \`nero mcp list\` to connect.`));
    });

  mcp
    .command('remove <name>')
    .alias('rm')
    .description('Remove an MCP server from the config')
    .action((name: string) => {
      const loaded = loadForConfig(program);
      if (!loaded.config.mcp.servers[name]) throw new Error(`MCP server not found: ${name}`);
      const servers = { ...loaded.config.mcp.servers };
      delete servers[name];
      persistMcpSettings(loaded.paths, { enabled: loaded.config.mcp.enabled, servers });
      console.log(`${pc.green('removed')} MCP server ${name}`);
    });

  mcp
    .command('enable <name>')
    .description('Enable an MCP server')
    .action((name: string) => {
      setEnabled(program, name, true);
    });

  mcp
    .command('disable <name>')
    .description('Disable an MCP server without removing it')
    .action((name: string) => {
      setEnabled(program, name, false);
    });
}

function setEnabled(program: Command, name: string, enabled: boolean): void {
  const loaded = loadForConfig(program);
  const server = loaded.config.mcp.servers[name];
  if (!server) throw new Error(`MCP server not found: ${name}`);
  const servers = {
    ...loaded.config.mcp.servers,
    [name]: { ...server, enabled },
  };
  persistMcpSettings(loaded.paths, { enabled: loaded.config.mcp.enabled, servers });
  console.log(`${enabled ? pc.green('enabled') : pc.yellow('disabled')} MCP server ${name}`);
}
