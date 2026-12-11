import path from 'node:path';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type GetPromptResult,
  type Prompt,
  type PromptMessage,
  type ReadResourceResult,
  type Resource,
  type ResourceTemplate,
  type Tool as McpSdkTool,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  McpPromptInfo,
  McpPromptMessage,
  McpPromptResult,
  McpResourceContent,
  McpResourceInfo,
  McpResourceReadResult,
  McpResourceTemplateInfo,
  McpServerSettings,
  McpServerStatus,
  McpSettings,
  McpToolDescriptor,
  McpTransport,
} from '../types.js';
import { DEFAULT_MCP_OAUTH_REDIRECT_URL, McpAuthStore, McpOAuthLogin } from './mcp-auth.js';
import { ToolError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import { truncate } from '../util/text.js';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TOOL_RESULT_CHARS = 120_000;
const MAX_DESCRIPTION_CHARS = 2_000;

export interface McpOAuthLoginRequest {
  redirectUrl?: string;
  scope?: string;
  interactive?: boolean;
}

export interface McpManagerOptions {
  workspace: string;
  logger: Logger;
  /** Effective environment used to expand `${VAR}` placeholders in server config. */
  env?: NodeJS.ProcessEnv;
  /** Persistent OAuth credentials for remote servers. */
  authStore?: McpAuthStore;
  /** Loopback redirect URL used by the OAuth authorization-code flow. */
  oauthRedirectUrl?: string;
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
  rawResources: Resource[];
  resources: McpResourceInfo[];
  rawResourceTemplates: ResourceTemplate[];
  resourceTemplates: McpResourceTemplateInfo[];
  rawPrompts: Prompt[];
  prompts: McpPromptInfo[];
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

/** Expand `${VAR}` placeholders in MCP server settings. */
export function expandMcpValue(value: string, env: NodeJS.ProcessEnv, server: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
    const replacement = env[key];
    if (replacement === undefined || replacement === '') {
      throw new Error(`Missing environment variable ${key} for MCP server "${server}".`);
    }
    return replacement;
  });
}

/** Expand every value in an MCP env/header map. */
export function expandMcpMap(
  values: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
  server: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    result[key] = expandMcpValue(value, env, server);
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAuthorizationError(error: unknown): boolean {
  if (error instanceof UnauthorizedError) return true;
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (code === 401 || code === '401') return true;
  }
  return /\b401\b/.test(errorMessage(error));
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

async function listAll<T>(
  load: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const result = await load(cursor);
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

function formatContentBlock(block: unknown): string {
  if (!block || typeof block !== 'object') return String(block);
  const record = block as Record<string, unknown>;
  switch (record.type) {
    case 'text':
      return typeof record.text === 'string' ? record.text : '';
    case 'image':
      return `[image ${String(record.mimeType ?? 'unknown')}, ${typeof record.data === 'string' ? approxBytes(record.data) : 0} bytes]`;
    case 'audio':
      return `[audio ${String(record.mimeType ?? 'unknown')}, ${typeof record.data === 'string' ? approxBytes(record.data) : 0} bytes]`;
    case 'resource': {
      const resource = record.resource && typeof record.resource === 'object' ? (record.resource as Record<string, unknown>) : {};
      const uri = String(resource.uri ?? '');
      const mime = resource.mimeType ? ` · ${String(resource.mimeType)}` : '';
      if (typeof resource.text === 'string') return `[resource ${uri}${mime}]\n${resource.text}`;
      if (typeof resource.blob === 'string') return `[resource ${uri}${mime}, ${approxBytes(resource.blob)} bytes]`;
      return `[resource ${uri}${mime}]`;
    }
    case 'resource_link': {
      const description = record.description ? ` — ${String(record.description)}` : '';
      return `[resource link ${String(record.name ?? record.uri ?? '')}] ${String(record.uri ?? '')}${description}`;
    }
    default:
      return JSON.stringify(block);
  }
}

function formatCallResult(result: CallToolResult): string {
  const parts: string[] = [];
  for (const block of result.content ?? []) {
    parts.push(formatContentBlock(block));
  }
  if (result.structuredContent) {
    parts.push(`Structured result:\n${JSON.stringify(result.structuredContent, null, 2)}`);
  }
  const content = parts.join('\n\n') || 'MCP tool completed with no content.';
  return truncate(content, MAX_TOOL_RESULT_CHARS);
}

function formatResourceRead(result: ReadResourceResult): { contents: McpResourceContent[]; text: string } {
  const contents = result.contents.map((content) => ({
    uri: content.uri,
    mimeType: content.mimeType,
    ...('text' in content ? { text: content.text } : { blob: content.blob }),
  }));
  const text = result.contents
    .map((content) => {
      const mime = content.mimeType ? ` · ${content.mimeType}` : '';
      if ('text' in content) return `[resource ${content.uri}${mime}]\n${content.text}`;
      return `[resource ${content.uri}${mime}, ${approxBytes(content.blob)} bytes]`;
    })
    .join('\n\n');
  return {
    contents,
    text: truncate(text || 'MCP resource returned no content.', MAX_TOOL_RESULT_CHARS),
  };
}

function formatPromptResult(result: GetPromptResult): { messages: McpPromptMessage[]; text: string } {
  const messages = result.messages.map((message: PromptMessage) => ({
    role: message.role,
    text: formatContentBlock(message.content),
  }));
  // A single user message is what most prompts contain; keep it clean when it is
  // inserted into a composer or sent as a chat turn.
  const body =
    messages.length === 1 && messages[0]?.role === 'user'
      ? messages[0].text
      : messages.map((message) => `## ${message.role}\n${message.text}`).join('\n\n');
  const description = result.description ? `${result.description}\n\n` : '';
  return {
    messages,
    text: truncate(`${description}${body}`.trim() || 'MCP prompt returned no messages.', MAX_TOOL_RESULT_CHARS),
  };
}

/**
 * Connects Nero to configured MCP servers and exposes their tools to the agent.
 * Connections are best-effort: a broken server never prevents Nero from booting.
 */
export class McpManager {
  private settings: McpSettings;
  private readonly runtimes = new Map<string, ServerRuntime>();
  private allTools: McpToolDescriptor[] = [];
  private allResources: McpResourceInfo[] = [];
  private allResourceTemplates: McpResourceTemplateInfo[] = [];
  private allPrompts: McpPromptInfo[] = [];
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
    this.rebuildResources();
    this.rebuildPrompts();
  }

  async reload(settings: McpSettings = this.settings, env: NodeJS.ProcessEnv = this.env): Promise<McpServerStatus[]> {
    await this.closeAll();
    this.settings = settings;
    this.env = env;
    this.runtimes.clear();
    this.rebuildTools();
    this.rebuildResources();
    this.rebuildPrompts();
    await this.start();
    return this.statuses();
  }

  statuses(): McpServerStatus[] {
    return [...this.runtimes.values()]
      .map((runtime): McpServerStatus => ({
        ...runtime.status,
        tools: [...runtime.status.tools],
        prompts: [...runtime.status.prompts],
        auth:
          runtime.transport === 'stdio'
            ? 'none'
            : runtime.status.state === 'auth-required'
              ? 'required'
              : this.options.authStore?.hasTokens(runtime.name)
                ? 'authorized'
                : 'none',
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  tools(): McpToolDescriptor[] {
    return this.allTools.map((tool) => ({ ...tool, definition: { ...tool.definition } }));
  }

  resources(server?: string): McpResourceInfo[] {
    return this.allResources
      .filter((resource) => !server || resource.server === server)
      .map((resource) => ({ ...resource }));
  }

  resourceTemplates(server?: string): McpResourceTemplateInfo[] {
    return this.allResourceTemplates
      .filter((template) => !server || template.server === server)
      .map((template) => ({ ...template }));
  }

  prompts(server?: string): McpPromptInfo[] {
    return this.allPrompts
      .filter((prompt) => !server || prompt.server === server)
      .map((prompt) => ({ ...prompt, arguments: prompt.arguments.map((argument) => ({ ...argument })) }));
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
    const runtime = this.readyRuntime(server);
    const result = await runtime.client!.callTool(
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

  async readResource(server: string, uri: string, signal?: AbortSignal): Promise<McpResourceReadResult> {
    const runtime = this.readyRuntime(server);
    const result = await runtime.client!.readResource(
      { uri },
      { signal, timeout: timeoutFor(runtime.settings) },
    );
    return { server, ...formatResourceRead(result) };
  }

  async getPrompt(
    server: string,
    name: string,
    args: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<McpPromptResult> {
    const runtime = this.readyRuntime(server);
    const result = await runtime.client!.getPrompt(
      { name, arguments: args },
      { signal, timeout: timeoutFor(runtime.settings) },
    );
    return {
      server,
      name,
      description: result.description,
      ...formatPromptResult(result),
    };
  }

  /** Build an OAuth login session for an http/sse server. */
  createOAuthLogin(serverName: string, options: McpOAuthLoginRequest = {}): McpOAuthLogin {
    const server = this.settings.servers[serverName];
    if (!server) throw new ToolError(`MCP server not found: ${serverName}`);
    const transport = inferTransport(server);
    if (transport === 'stdio' || !server.url) {
      throw new ToolError(`MCP server "${serverName}" is not an HTTP/SSE server.`);
    }
    const authStore = this.options.authStore;
    if (!authStore) throw new ToolError('MCP OAuth storage is not configured.');
    return new McpOAuthLogin({
      serverName,
      serverUrl: new URL(expandMcpValue(server.url, this.env, serverName)),
      store: authStore,
      redirectUrl: options.redirectUrl ?? this.options.oauthRedirectUrl ?? DEFAULT_MCP_OAUTH_REDIRECT_URL,
      scope: options.scope,
      interactive: options.interactive,
      logger: this.options.logger,
    });
  }

  hasOAuthTokens(serverName: string): boolean {
    return this.options.authStore?.hasTokens(serverName) ?? false;
  }

  clearOAuth(serverName: string): boolean {
    return this.options.authStore?.clear(serverName) ?? false;
  }

  async close(): Promise<void> {
    await this.closeAll();
    this.runtimes.clear();
    this.rebuildTools();
    this.rebuildResources();
    this.rebuildPrompts();
  }

  private readyRuntime(server: string): ServerRuntime {
    const runtime = this.runtimes.get(server);
    if (!runtime?.client || runtime.status.state !== 'ready') {
      throw new ToolError(
        `MCP server "${server}" is not connected (${runtime?.status.error ?? runtime?.status.state ?? 'missing'}).`,
      );
    }
    return runtime;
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
        resourceCount: 0,
        resourceTemplateCount: 0,
        promptCount: 0,
        prompts: [],
        auth: 'none',
      },
      rawTools: [],
      tools: [],
      rawResources: [],
      resources: [],
      rawResourceTemplates: [],
      resourceTemplates: [],
      rawPrompts: [],
      prompts: [],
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
    try {
      const built = this.createTransport(name, server, transportKind);
      client = new Client(
        { name: this.options.clientName ?? 'nero', version: this.options.clientVersion ?? '0.1.0' },
        { capabilities: {} },
      );
      client.onerror = (error) => this.handleRuntimeError(runtime, error);
      client.onclose = () => {
        if (!runtime.closing && runtime.status.state !== 'auth-required') {
          this.fail(runtime, new Error('Connection closed by the MCP server.'));
        }
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        await this.refreshTools(runtime);
      });
      client.setNotificationHandler(ResourceListChangedNotificationSchema, async () => {
        await this.refreshResources(runtime);
      });
      client.setNotificationHandler(PromptListChangedNotificationSchema, async () => {
        await this.refreshPrompts(runtime);
      });
      client.setNotificationHandler(ResourceUpdatedNotificationSchema, (notification) => {
        this.options.logger.debug('MCP resource updated', {
          server: name,
          uri: notification.params.uri,
        });
      });

      await withTimeout(
        client.connect(built.transport),
        timeoutFor(server),
        `Timed out connecting to MCP server "${name}".`,
      );

      runtime.rawTools = await this.fetchTools(runtime, client);
      const capabilities = client.getServerCapabilities();
      if (capabilities?.resources) {
        try {
          const loaded = await this.fetchResources(runtime, client);
          runtime.rawResources = loaded.resources;
          runtime.rawResourceTemplates = loaded.templates;
        } catch (error) {
          this.options.logger.warn('MCP resource discovery failed', {
            server: name,
            error: errorMessage(error),
          });
        }
      }
      if (capabilities?.prompts) {
        try {
          runtime.rawPrompts = await this.fetchPrompts(runtime, client);
        } catch (error) {
          this.options.logger.warn('MCP prompt discovery failed', {
            server: name,
            error: errorMessage(error),
          });
        }
      }

      runtime.client = client;
      runtime.instructions = client.getInstructions();
      runtime.status.state = 'ready';
      runtime.status.error = undefined;
      this.rebuildTools();
      this.rebuildResources();
      this.rebuildPrompts();
      this.options.logger.info('MCP server ready', {
        server: name,
        transport: transportKind,
        tools: runtime.rawTools.length,
        resources: runtime.rawResources.length,
        prompts: runtime.rawPrompts.length,
      });
    } catch (error) {
      runtime.closing = true;
      await client?.close().catch(() => undefined);
      runtime.closing = false;
      this.handleRuntimeError(runtime, error);
    }
  }

  private async fetchTools(runtime: ServerRuntime, client: Client): Promise<McpSdkTool[]> {
    const timeout = timeoutFor(runtime.settings);
    return listAll(async (cursor) => {
      const page = await withTimeout(
        client.listTools(cursor ? { cursor } : undefined, { timeout }),
        timeout,
        `Timed out listing tools from MCP server "${runtime.name}".`,
      );
      return { items: page.tools, nextCursor: page.nextCursor };
    });
  }

  private async fetchResources(
    runtime: ServerRuntime,
    client: Client,
  ): Promise<{ resources: Resource[]; templates: ResourceTemplate[] }> {
    const timeout = timeoutFor(runtime.settings);
    const [resources, templates] = await Promise.all([
      listAll(async (cursor) => {
        const page = await withTimeout(
          client.listResources(cursor ? { cursor } : undefined, { timeout }),
          timeout,
          `Timed out listing resources from MCP server "${runtime.name}".`,
        );
        return { items: page.resources, nextCursor: page.nextCursor };
      }),
      listAll(async (cursor) => {
        const page = await withTimeout(
          client.listResourceTemplates(cursor ? { cursor } : undefined, { timeout }),
          timeout,
          `Timed out listing resource templates from MCP server "${runtime.name}".`,
        );
        return { items: page.resourceTemplates, nextCursor: page.nextCursor };
      }),
    ]);
    return { resources, templates };
  }

  private async fetchPrompts(runtime: ServerRuntime, client: Client): Promise<Prompt[]> {
    const timeout = timeoutFor(runtime.settings);
    return listAll(async (cursor) => {
      const page = await withTimeout(
        client.listPrompts(cursor ? { cursor } : undefined, { timeout }),
        timeout,
        `Timed out listing prompts from MCP server "${runtime.name}".`,
      );
      return { items: page.prompts, nextCursor: page.nextCursor };
    });
  }

  private createTransport(
    name: string,
    server: McpServerSettings,
    transport: McpTransport,
  ): { transport: Transport } {
    const env = this.env;
    if (transport === 'stdio') {
      if (!server.command) throw new Error(`MCP server "${name}" is missing a command.`);
      const command = expandMcpValue(server.command, env, name);
      const args = (server.args ?? []).map((arg) => expandMcpValue(arg, env, name));
      const extraEnv = expandMcpMap(server.env, env, name);
      const cwd = server.cwd
        ? path.resolve(this.options.workspace, expandMcpValue(server.cwd, env, name))
        : this.options.workspace;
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
    const url = new URL(expandMcpValue(server.url, env, name));
    const headers = expandMcpMap(server.headers, env, name);
    const authProvider =
      server.oauth !== false && this.options.authStore?.hasTokens(name)
        ? this.options.authStore.provider(name, {
            redirectUrl: this.options.oauthRedirectUrl ?? DEFAULT_MCP_OAUTH_REDIRECT_URL,
          })
        : undefined;
    if (transport === 'sse') {
      const fetchWithHeaders: FetchLike = (input, init) => {
        const merged = new Headers(init?.headers);
        for (const [key, value] of Object.entries(headers)) merged.set(key, value);
        return fetch(input, { ...init, headers: merged });
      };
      return {
        transport: new SSEClientTransport(url, {
          authProvider,
          requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
          eventSourceInit: Object.keys(headers).length > 0 ? { fetch: fetchWithHeaders } : undefined,
        }),
      };
    }

    return {
      transport: new StreamableHTTPClientTransport(url, {
        authProvider,
        requestInit: Object.keys(headers).length > 0 ? { headers } : undefined,
      }),
    };
  }

  private async refreshTools(runtime: ServerRuntime): Promise<void> {
    if (!runtime.client || runtime.status.state !== 'ready' || runtime.closing) return;
    try {
      runtime.rawTools = await this.fetchTools(runtime, runtime.client);
      runtime.instructions = runtime.client.getInstructions() ?? runtime.instructions;
      this.rebuildTools();
      this.options.logger.info('MCP tool list refreshed', {
        server: runtime.name,
        tools: runtime.rawTools.length,
      });
    } catch (error) {
      this.options.logger.warn('MCP tool refresh failed', {
        server: runtime.name,
        error: errorMessage(error),
      });
    }
  }

  private async refreshResources(runtime: ServerRuntime): Promise<void> {
    if (!runtime.client || runtime.status.state !== 'ready' || runtime.closing) return;
    try {
      const loaded = await this.fetchResources(runtime, runtime.client);
      runtime.rawResources = loaded.resources;
      runtime.rawResourceTemplates = loaded.templates;
      this.rebuildResources();
      this.options.logger.info('MCP resource list refreshed', {
        server: runtime.name,
        resources: loaded.resources.length,
        templates: loaded.templates.length,
      });
    } catch (error) {
      this.options.logger.warn('MCP resource refresh failed', {
        server: runtime.name,
        error: errorMessage(error),
      });
    }
  }

  private async refreshPrompts(runtime: ServerRuntime): Promise<void> {
    if (!runtime.client || runtime.status.state !== 'ready' || runtime.closing) return;
    try {
      runtime.rawPrompts = await this.fetchPrompts(runtime, runtime.client);
      this.rebuildPrompts();
      this.options.logger.info('MCP prompt list refreshed', {
        server: runtime.name,
        prompts: runtime.rawPrompts.length,
      });
    } catch (error) {
      this.options.logger.warn('MCP prompt refresh failed', {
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

  private rebuildResources(): void {
    const resources: McpResourceInfo[] = [];
    const templates: McpResourceTemplateInfo[] = [];
    const servers = [...this.runtimes.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const runtime of servers) {
      runtime.resources = runtime.rawResources.map((resource) => ({
        server: runtime.name,
        uri: resource.uri,
        name: resource.name,
        title: resource.title,
        description: resource.description,
        mimeType: resource.mimeType,
        size: resource.size,
      }));
      runtime.resourceTemplates = runtime.rawResourceTemplates.map((template) => ({
        server: runtime.name,
        uriTemplate: template.uriTemplate,
        name: template.name,
        title: template.title,
        description: template.description,
        mimeType: template.mimeType,
      }));
      runtime.status.resourceCount = runtime.resources.length;
      runtime.status.resourceTemplateCount = runtime.resourceTemplates.length;
      resources.push(...runtime.resources);
      templates.push(...runtime.resourceTemplates);
    }
    this.allResources = resources;
    this.allResourceTemplates = templates;
  }

  private rebuildPrompts(): void {
    const prompts: McpPromptInfo[] = [];
    const servers = [...this.runtimes.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const runtime of servers) {
      runtime.prompts = runtime.rawPrompts.map((prompt) => ({
        server: runtime.name,
        name: prompt.name,
        title: prompt.title,
        description: prompt.description,
        arguments: (prompt.arguments ?? []).map((argument) => ({
          name: argument.name,
          description: argument.description,
          required: argument.required,
        })),
      }));
      runtime.status.promptCount = runtime.prompts.length;
      runtime.status.prompts = runtime.prompts.map((prompt) => prompt.name);
      prompts.push(...runtime.prompts);
    }
    this.allPrompts = prompts;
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

  private handleRuntimeError(runtime: ServerRuntime, error: unknown): void {
    if (isAuthorizationError(error)) {
      const hint =
        runtime.transport === 'stdio'
          ? 'The server rejected the connection.'
          : `Run \`nero mcp login ${runtime.name}\` to authorize it.`;
      this.fail(
        runtime,
        new Error(`OAuth authorization required for MCP server "${runtime.name}". ${hint}`),
        'auth-required',
      );
      return;
    }
    this.fail(runtime, error);
  }

  private fail(runtime: ServerRuntime, error: unknown, state: 'error' | 'auth-required' = 'error'): void {
    const message = errorMessage(error);
    runtime.status.state = state;
    runtime.status.error = truncate(message, 800);
    runtime.status.toolCount = 0;
    runtime.status.tools = [];
    runtime.status.resourceCount = 0;
    runtime.status.resourceTemplateCount = 0;
    runtime.status.promptCount = 0;
    runtime.status.prompts = [];
    runtime.client = undefined;
    runtime.rawTools = [];
    runtime.tools = [];
    runtime.rawResources = [];
    runtime.resources = [];
    runtime.rawResourceTemplates = [];
    runtime.resourceTemplates = [];
    runtime.rawPrompts = [];
    runtime.prompts = [];
    this.options.logger.warn('MCP server unavailable', { server: runtime.name, state, error: message });
    this.rebuildTools();
    this.rebuildResources();
    this.rebuildPrompts();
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
        runtime.rawResources = [];
        runtime.resources = [];
        runtime.rawResourceTemplates = [];
        runtime.resourceTemplates = [];
        runtime.rawPrompts = [];
        runtime.prompts = [];
        runtime.status.state = 'disabled';
        runtime.status.toolCount = 0;
        runtime.status.tools = [];
        runtime.status.resourceCount = 0;
        runtime.status.resourceTemplateCount = 0;
        runtime.status.promptCount = 0;
        runtime.status.prompts = [];
        runtime.status.error = undefined;
      }),
    );
  }
}
