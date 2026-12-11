import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool as McpSdkTool,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  McpServerSettings,
  McpServerStatus,
  McpSettings,
  McpToolDescriptor,
  McpTransport,
} from '../types.js';
import { ToolError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import { truncate } from '../util/text.js';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TOOL_RESULT_CHARS = 120_000;
const MAX_DESCRIPTION_CHARS = 2_000;

export interface McpManagerOptions {
  workspace: string;
  logger: Logger;
  /** Effective environment used to expand `${VAR}` placeholders in server config. */
  env?: NodeJS.ProcessEnv;
  clientName?: string;
  clientVersion?: string;
}

interface ServerRuntime {
  name: string;
  settings: McpServerSettings;
  transport: McpTransport;
  status: McpServerStatus;
  client?: Client;
  instructions?: string;
  rawTools: McpSdkTool[];
  tools: McpToolDescriptor[];
  closing: boolean;
}

function inferTransport(settings: McpServerSettings): McpTransport | undefined {
  if (settings.transport) return settings.transport;
  if (settings.command) return 'stdio';
  if (settings.url) return 'http';
  return undefined;
}

function timeoutFor(settings: McpServerSettings): number {
  return Math.min(Math.max(settings.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000), 600_000);
}

function expand(value: string, env: NodeJS.ProcessEnv, server: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
    const replacement = env[key];
    if (replacement === undefined || replacement === '') {
      throw new Error(`Missing environment variable ${key} for MCP server "${server}".`);
    }
    return replacement;
  });
}

function expandMap(
  values: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
  server: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    result[key] = expand(value, env, server);
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** OpenAI-compatible function names are limited to 64 chars and this alphabet. */
function slug(value: string, maxLength: number): string {
  const clean = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength);
  return clean || 'tool';
}

function normalizeInputSchema(schema: unknown): Record<string, unknown> {
  const input = schema && typeof schema === 'object' && !Array.isArray(schema) ? (schema as Record<string, unknown>) : {};
  const properties =
    input.properties && typeof input.properties === 'object' && !Array.isArray(input.properties)
      ? (input.properties as Record<string, unknown>)
      : {};
  return { ...input, type: 'object', properties };
}

function approxBytes(base64: string): number {
  return Math.round((base64.length * 3) / 4);
}

function formatCallResult(result: CallToolResult): string {
  const parts: string[] = [];
  for (const block of result.content ?? []) {
    switch (block.type) {
      case 'text':
        parts.push(block.text);
        break;
      case 'image':
        parts.push(`[image ${block.mimeType}, ${approxBytes(block.data)} bytes]`);
        break;
      case 'audio':
        parts.push(`[audio ${block.mimeType}, ${approxBytes(block.data)} bytes]`);
        break;
      case 'resource': {
        const resource = block.resource;
        if ('text' in resource) {
          parts.push(`[resource ${resource.uri}${resource.mimeType ? ` · ${resource.mimeType}` : ''}]\n${resource.text}`);
        } else {
          parts.push(
            `[resource ${resource.uri}${resource.mimeType ? ` · ${resource.mimeType}` : ''}, ${approxBytes(resource.blob)} bytes]`,
          );
        }
        break;
      }
      case 'resource_link': {
        const description = block.description ? ` — ${block.description}` : '';
        parts.push(`[resource link ${block.name}] ${block.uri}${description}`);
        break;
      }
      default:
        parts.push(JSON.stringify(block));
        break;
    }
  }
  if (result.structuredContent) {
    parts.push(`Structured result:\n${JSON.stringify(result.structuredContent, null, 2)}`);
  }
  const content = parts.join('\n\n') || 'MCP tool completed with no content.';
  return truncate(content, MAX_TOOL_RESULT_CHARS);
}

/**
 * Connects Nero to configured MCP servers and exposes their tools to the agent.
 * Connections are best-effort: a broken server never prevents Nero from booting.
 */
export class McpManager {
  private settings: McpSettings;
  private readonly runtimes = new Map<string, ServerRuntime>();
  private allTools: McpToolDescriptor[] = [];
  private env: NodeJS.ProcessEnv;

  /** Invoked when the set of available MCP tools changes (connect, disconnect, list change). */
  onToolsChanged?: (tools: McpToolDescriptor[]) => void;

  constructor(
    settings: McpSettings,
    private readonly options: McpManagerOptions,
  ) {
    this.settings = settings;
    this.env = options.env ?? process.env;
  }

  async start(): Promise<void> {
    const entries = Object.entries(this.settings.servers).sort(([a], [b]) => a.localeCompare(b));
    for (const [name, server] of entries) {
      this.runtimes.set(name, this.createRuntime(name, server, inferTransport(server) ?? 'stdio'));
    }
    await Promise.all(entries.map(([name, server]) => this.connect(name, server)));
    this.rebuildTools();
  }

  async reload(settings: McpSettings = this.settings, env: NodeJS.ProcessEnv = this.env): Promise<McpServerStatus[]> {
    await this.closeAll();
    this.settings = settings;
    this.env = env;
    this.runtimes.clear();
    this.rebuildTools();
    await this.start();
    return this.statuses();
  }

  statuses(): McpServerStatus[] {
    return [...this.runtimes.values()]
      .map((runtime) => ({
        ...runtime.status,
        tools: [...runtime.status.tools],
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  tools(): McpToolDescriptor[] {
    return this.allTools.map((tool) => ({ ...tool, definition: { ...tool.definition } }));
  }

  /** Server-provided usage instructions, appended to the system prompt. */
  instructions(): string {
    const sections: string[] = [];
    for (const runtime of [...this.runtimes.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const text = runtime.instructions?.trim();
      if (!text) continue;
      sections.push(`### MCP server: ${runtime.name}\n${truncate(text, 4_000)}`);
    }
    return sections.join('\n\n');
  }

  async callTool(server: string, tool: string, args: unknown, signal?: AbortSignal): Promise<string> {
    const runtime = this.runtimes.get(server);
    if (!runtime?.client || runtime.status.state !== 'ready') {
      throw new ToolError(`MCP server "${server}" is not connected (${runtime?.status.error ?? runtime?.status.state ?? 'missing'}).`);
    }
    const result = await runtime.client.callTool(
      {
        name: tool,
        arguments: args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {},
      },
      undefined,
      { signal, timeout: timeoutFor(runtime.settings) },
    );
    const content = formatCallResult(result as CallToolResult);
    if (result.isError) {
      throw new ToolError(content);
    }
    return content;
  }

  async close(): Promise<void> {
    await this.closeAll();
    this.runtimes.clear();
    this.rebuildTools();
  }

  private createRuntime(name: string, settings: McpServerSettings, transport: McpTransport): ServerRuntime {
    return {
      name,
      settings,
      transport,
      status: {
        name,
        transport,
        state: 'disabled',
        toolCount: 0,
        tools: [],
      },
      rawTools: [],
      tools: [],
      closing: false,
    };
  }

  private async connect(name: string, server: McpServerSettings): Promise<void> {
    const runtime = this.runtimes.get(name);
    if (!runtime) return;
    if (!this.settings.enabled || server.enabled === false) {
      runtime.status.state = 'disabled';
      runtime.status.error = undefined;
      return;
    }

    const transportKind = inferTransport(server);
    if (!transportKind) {
      this.fail(runtime, new Error('Configure a command (stdio) or url (http/sse).'));
      return;
    }
    runtime.transport = transportKind;
    runtime.status.transport = transportKind;
    runtime.status.state = 'connecting';
    runtime.status.error = undefined;
    runtime.closing = false;

    let client: Client | undefined;
    let transport: Transport | undefined;
    try {
      const built = this.createTransport(name, server, transportKind);
      transport = built.transport;
      client = new Client(
        { name: this.options.clientName ?? 'nero', version: this.options.clientVersion ?? '0.1.0' },
        { capabilities: {} },
      );
      client.onerror = (error) => this.fail(runtime, error);
      client.onclose = () => {
        if (!runtime.closing) this.fail(runtime, new Error('Connection closed by the MCP server.'));
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        await this.refreshTools(runtime);
      });

      await withTimeout(
        client.connect(transport),
        timeoutFor(server),
        `Timed out connecting to MCP server "${name}".`,
      );
      const listed = await withTimeout(
        client.listTools(undefined, { timeout: timeoutFor(server) }),
        timeoutFor(server),
        `Timed out listing tools from MCP server "${name}".`,
      );

      runtime.client = client;
      runtime.rawTools = listed.tools;
      runtime.instructions = client.getInstructions();
      runtime.status.state = 'ready';
      runtime.status.error = undefined;
      this.rebuildTools();
      this.options.logger.info('MCP server ready', {
        server: name,
        transport: transportKind,
        tools: listed.tools.length,
      });
    } catch (error) {
      runtime.closing = true;
      await client?.close().catch(() => undefined);
      runtime.closing = false;
      runtime.client = undefined;
      runtime.rawTools = [];
      runtime.instructions = undefined;
      this.fail(runtime, error);
    }
  }

  private createTransport(
    name: string,
    server: McpServerSettings,
    transport: McpTransport,
  ): { transport: Transport } {
    const env = this.env;
    if (transport === 'stdio') {
      if (!server.command) throw new Error(`MCP server "${name}" is missing a command.`);
      const command = expand(server.command, env, name);
      const args = (server.args ?? []).map((arg) => expand(arg, env, name));
      const extraEnv = expandMap(server.env, env, name);
      const cwd = server.cwd ? path.resolve(this.options.workspace, expand(server.cwd, env, name)) : this.options.workspace;
      const stdio = new StdioClientTransport({
        command,
        args,
        cwd,
        env: { ...getDefaultEnvironment(), ...extraEnv },
        stderr: 'pipe',
      });
      stdio.stderr?.on('data', (chunk: Buffer | string) => {
        const text = String(chunk).trim();
        if (text) this.options.logger.debug(`MCP ${name} stderr: ${truncate(text, 600)}`);
      });
      return { transport: stdio };
    }

    if (!server.url) throw new Error(`MCP server "${name}" is missing a url.`);
    const url = new URL(expand(server.url, env, name));
    const headers = expandMap(server.headers, env, name);
    if (transport === 'sse') {
      const fetchWithHeaders: FetchLike = (input, init) => {
        const merged = new Headers(init?.headers);
        for (const [key, value] of Object.entries(headers)) merged.set(key, value);
        return fetch(input, { ...init, headers: merged });
      };
      return {
        transport: new SSEClientTransport(url, {
          requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
          eventSourceInit: Object.keys(headers).length > 0 ? { fetch: fetchWithHeaders } : undefined,
        }),
      };
    }

    return {
      transport: new StreamableHTTPClientTransport(url, {
        requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
      }),
    };
  }

  private async refreshTools(runtime: ServerRuntime): Promise<void> {
    if (!runtime.client || runtime.status.state !== 'ready' || runtime.closing) return;
    try {
      const listed = await runtime.client.listTools(undefined, {
        timeout: timeoutFor(runtime.settings),
      });
      runtime.rawTools = listed.tools;
      runtime.instructions = runtime.client.getInstructions() ?? runtime.instructions;
      this.rebuildTools();
      this.options.logger.info('MCP tool list refreshed', {
        server: runtime.name,
        tools: listed.tools.length,
      });
    } catch (error) {
      this.options.logger.warn('MCP tool refresh failed', {
        server: runtime.name,
        error: errorMessage(error),
      });
    }
  }

  private rebuildTools(): void {
    const used = new Set<string>();
    const all: McpToolDescriptor[] = [];
    const servers = [...this.runtimes.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const runtime of servers) {
      const previous = new Map(runtime.tools.map((tool) => [tool.name, tool.exposedName]));
      const descriptors: McpToolDescriptor[] = [];
      for (const tool of runtime.rawTools) {
        const preferred = previous.get(tool.name);
        const exposedName =
          preferred && !used.has(preferred)
            ? preferred
            : this.uniqueToolName(runtime.name, tool.name, used);
        used.add(exposedName);
        const readOnly = tool.annotations?.readOnlyHint === true;
        // MCP defaults destructiveHint to true when a server omits annotations.
        const destructive = !readOnly && tool.annotations?.destructiveHint !== false;
        const description =
          truncate(tool.description?.trim() || `MCP tool "${tool.name}" from server "${runtime.name}"`, MAX_DESCRIPTION_CHARS);
        descriptors.push({
          server: runtime.name,
          name: tool.name,
          exposedName,
          description,
          readOnly,
          destructive,
          definition: {
            name: exposedName,
            description: `[MCP:${runtime.name}] ${description}`,
            parameters: normalizeInputSchema(tool.inputSchema),
          },
        });
      }
      runtime.tools = descriptors;
      runtime.status.toolCount = descriptors.length;
      runtime.status.tools = descriptors.map((tool) => tool.name);
      all.push(...descriptors);
    }
    this.allTools = all;
    this.onToolsChanged?.(this.tools());
  }

  private uniqueToolName(server: string, tool: string, used: Set<string>): string {
    const base = `mcp__${slug(server, 16)}__${slug(tool, 34)}`.slice(0, 64);
    let candidate = base;
    let index = 2;
    while (used.has(candidate)) {
      const suffix = `_${index}`;
      candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
      index += 1;
    }
    return candidate;
  }

  private fail(runtime: ServerRuntime, error: unknown): void {
    const message = errorMessage(error);
    runtime.status.state = 'error';
    runtime.status.error = truncate(message, 800);
    runtime.status.toolCount = 0;
    runtime.status.tools = [];
    runtime.client = undefined;
    runtime.rawTools = [];
    runtime.tools = [];
    this.options.logger.warn('MCP server unavailable', { server: runtime.name, error: message });
    this.rebuildTools();
  }

  private async closeAll(): Promise<void> {
    const runtimes = [...this.runtimes.values()];
    await Promise.all(
      runtimes.map(async (runtime) => {
        runtime.closing = true;
        const client = runtime.client;
        runtime.client = undefined;
        if (client) await client.close().catch(() => undefined);
        runtime.rawTools = [];
        runtime.tools = [];
        runtime.status.state = 'disabled';
        runtime.status.toolCount = 0;
        runtime.status.tools = [];
        runtime.status.error = undefined;
      }),
    );
  }
}
