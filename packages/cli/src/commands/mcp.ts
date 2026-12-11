import { spawn } from 'node:child_process';
import type { Command } from 'commander';
import pc from 'picocolors';
import {
  loadConfig,
  persistMcpSettings,
  type McpPromptInfo,
  type McpResourceInfo,
  type McpResourceTemplateInfo,
  type McpServerSettings,
  type McpServerStatus,
  type McpTransport,
  type NeroEngine,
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
  oauth?: boolean;
  timeout?: string;
  force?: boolean;
}

interface McpLoginOptions {
  manual?: boolean;
  code?: string;
  scope?: string;
  timeout?: string;
  open?: boolean;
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
    case 'auth-required':
      return pc.yellow('auth-required');
    case 'error':
      return pc.red('error');
    default:
      return pc.dim('disabled');
  }
}

function printStatus(status: McpServerStatus): void {
  console.log(
    `${stateLabel(status).padEnd(18)} ${pc.bold(status.name)}  ${pc.dim(status.transport)}  ${status.toolCount} tool(s) · ${status.resourceCount} resource(s) · ${status.promptCount} prompt(s)`,
  );
  if (status.auth === 'authorized') console.log(pc.green('  OAuth credentials saved'));
  if (status.tools.length > 0) console.log(pc.dim(`  tools: ${status.tools.join(', ')}`));
  if (status.prompts.length > 0) console.log(pc.dim(`  prompts: ${status.prompts.join(', ')}`));
  if (status.error) console.log((status.state === 'auth-required' ? pc.yellow : pc.red)(`  ${status.error}`));
}

function printResources(resources: McpResourceInfo[], templates: McpResourceTemplateInfo[]): void {
  if (resources.length === 0 && templates.length === 0) {
    console.log(pc.dim('No MCP resources available.'));
    return;
  }
  if (resources.length > 0) {
    console.log(pc.bold('Resources'));
    for (const resource of resources) {
      const meta = [resource.mimeType, resource.description].filter(Boolean).join(' — ');
      console.log(`  ${pc.cyan(resource.uri)}  ${resource.title ?? resource.name}${meta ? pc.dim(`  ${meta}`) : ''}`);
      console.log(pc.dim(`    server ${resource.server}`));
    }
  }
  if (templates.length > 0) {
    if (resources.length > 0) console.log('');
    console.log(pc.bold('Resource templates'));
    for (const template of templates) {
      const meta = [template.mimeType, template.description].filter(Boolean).join(' — ');
      console.log(`  ${pc.cyan(template.uriTemplate)}  ${template.title ?? template.name}${meta ? pc.dim(`  ${meta}`) : ''}`);
      console.log(pc.dim(`    server ${template.server}`));
    }
  }
}

function printPrompts(prompts: McpPromptInfo[]): void {
  if (prompts.length === 0) {
    console.log(pc.dim('No MCP prompts available.'));
    return;
  }
  for (const prompt of prompts) {
    console.log(`${pc.bold(prompt.name)}  ${pc.dim(`server ${prompt.server}`)}`);
    if (prompt.description) console.log(`  ${prompt.description.split('\n')[0]}`);
    if (prompt.arguments.length > 0) {
      const args = prompt.arguments
        .map((argument) => `${argument.name}${argument.required ? '*' : ''}`)
        .join(', ');
      console.log(pc.dim(`  arguments: ${args}`));
    }
  }
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // The URL is printed, so opening the browser is best effort.
  }
}

async function reportLogin(engine: NeroEngine, name: string): Promise<void> {
  const statuses = await engine.reloadMcp();
  const status = statuses.find((entry) => entry.name === name);
  if (status?.state === 'ready') {
    console.log(
      `${pc.green('authorized')} MCP server ${pc.bold(name)} · ${status.toolCount} tool(s), ${status.resourceCount} resource(s), ${status.promptCount} prompt(s)`,
    );
  } else {
    console.log(
      `${pc.yellow('credentials saved')} but MCP server ${name} is ${status?.state ?? 'missing'}${status?.error ? `: ${status.error}` : ''}`,
    );
  }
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
    .command('resources [server]')
    .description('List resources and resource templates exposed by MCP servers')
    .option('--json', 'output JSON')
    .action(async (server: string | undefined, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const resources = engine.listMcpResources(server);
        const templates = engine.listMcpResourceTemplates(server);
        if (options.json) {
          console.log(JSON.stringify({ resources, templates }, null, 2));
          return;
        }
        if (server && !engine.getStatus().mcp.some((entry) => entry.name === server)) {
          throw new Error(`MCP server not found: ${server}`);
        }
        printResources(resources, templates);
      });
    });

  mcp
    .command('read <server> <uri>')
    .description('Read an MCP resource by URI')
    .option('--json', 'output JSON')
    .action(async (server: string, uri: string, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const result = await engine.readMcpResource(server, uri);
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(result.text);
      });
    });

  mcp
    .command('prompts [server]')
    .description('List reusable prompt templates exposed by MCP servers')
    .option('--json', 'output JSON')
    .action(async (server: string | undefined, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const prompts = engine.listMcpPrompts(server);
        if (options.json) {
          console.log(JSON.stringify(prompts, null, 2));
          return;
        }
        printPrompts(prompts);
      });
    });

  mcp
    .command('prompt <server> <name>')
    .description('Render an MCP prompt template with KEY=VALUE arguments')
    .option('--arg <key=value>', 'prompt argument (repeatable)', collect, [])
    .option('--json', 'output JSON')
    .action(async (server: string, name: string, options: { arg: string[]; json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const args = parsePairs(options.arg, '--arg');
        const result = await engine.getMcpPrompt(server, name, args);
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(result.text);
      });
    });

  mcp
    .command('login <name>')
    .alias('auth')
    .description('Authorize an HTTP/SSE MCP server with OAuth')
    .option('--manual', 'print the authorization URL without starting the callback server, then finish with --code')
    .option('--code <code>', 'finish login with an authorization code from the redirect URL')
    .option('--scope <scope>', 'space-separated OAuth scopes to request')
    .option('--timeout <seconds>', 'callback timeout in seconds (default 300)')
    .option('--no-open', 'do not open the authorization URL in a browser')
    .action(async (name: string, options: McpLoginOptions) => {
      await withEngine(program, async (engine) => {
        const server = engine.config.mcp.servers[name];
        if (!server) throw new Error(`MCP server not found: ${name}`);
        if (server.oauth === false) {
          throw new Error(`OAuth is disabled for MCP server "${name}" (set oauth to true in the config).`);
        }
        if (!server.url) {
          throw new Error(`MCP server "${name}" is a stdio server; OAuth only applies to HTTP/SSE servers.`);
        }

        const login = engine.createMcpLogin(name, {
          interactive: !options.manual && !options.code,
          scope: options.scope,
        });
        try {
          if (options.code) {
            await login.complete(options.code);
            await reportLogin(engine, name);
            return;
          }

          const result = await login.begin();
          if (result.status === 'AUTHORIZED') {
            console.log(`${pc.green('already authorized')} MCP server ${pc.bold(name)}`);
            await reportLogin(engine, name);
            return;
          }
          if (!result.authorizationUrl) throw new Error('The authorization server did not return a URL.');
          console.log('Open this URL to authorize Nero:');
          console.log(pc.cyan(result.authorizationUrl));
          if (options.manual) {
            console.log('');
            console.log(pc.dim('After approving access, copy the code (or the full redirect URL) and run:'));
            console.log(pc.dim(`  nero mcp login ${name} --code <code>`));
            console.log(pc.dim('On a remote machine, forward the callback port first:'));
            console.log(pc.dim('  ssh -L 38471:127.0.0.1:38471 user@host'));
            return;
          }

          if (options.open !== false) openBrowser(result.authorizationUrl);
          const seconds = options.timeout === undefined ? 300 : Number(options.timeout);
          if (!Number.isFinite(seconds) || seconds < 5) {
            throw new Error('--timeout must be at least 5 seconds.');
          }
          console.log(pc.dim(`Waiting for the browser callback on port 38471 (timeout ${Math.round(seconds)}s)…`));
          await login.waitForCallback(seconds * 1_000);
          await reportLogin(engine, name);
        } finally {
          await login.close();
        }
      });
    });

  mcp
    .command('logout <name>')
    .description('Remove saved OAuth credentials for an MCP server')
    .action(async (name: string) => {
      await withEngine(program, async (engine) => {
        const cleared = engine.clearMcpAuth(name);
        console.log(
          cleared
            ? `${pc.green('logged out')} MCP server ${name}`
            : pc.dim(`No OAuth credentials saved for MCP server ${name}.`),
        );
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
    .option('--no-oauth', 'disable OAuth for this http/sse server (use a static header instead)')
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
        if (options.oauth === false) settings.oauth = false;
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
