import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/index.js';
import { NeroEngine } from '../engine/engine.js';
import { McpTool } from '../tools/mcp-tools.js';
import type { ToolContext } from '../tools/types.js';
import type { ApprovalRequest } from '../types.js';
import { createLogger } from '../util/logger.js';
import { McpManager } from './mcp-manager.js';

const fixture = fileURLToPath(new URL('./fixtures/echo-server.mjs', import.meta.url));
const tempDirs: string[] = [];

function tempDir(prefix = 'nero-mcp-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function logger() {
  return createLogger({ level: 'error' });
}

function managerFor(workspace: string): McpManager {
  return new McpManager(
    {
      enabled: true,
      servers: {
        echo: { command: process.execPath, args: [fixture] },
      },
    },
    { workspace, logger: logger(), env: process.env },
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('McpManager', () => {
  it('connects over stdio, discovers tools and calls them', async () => {
    const manager = managerFor(tempDir('nero-mcp-ws-'));
    try {
      await manager.start();
      const status = manager.statuses()[0];
      expect(status).toMatchObject({
        name: 'echo',
        transport: 'stdio',
        state: 'ready',
        toolCount: 3,
        resourceCount: 1,
        resourceTemplateCount: 1,
        promptCount: 2,
        auth: 'none',
      });
      expect(status?.tools).toEqual(['echo', 'delete_thing', 'unannotated']);
      expect(status?.prompts).toEqual(['summarize', 'empty']);

      const tools = manager.tools();
      const echo = tools.find((tool) => tool.name === 'echo');
      expect(echo?.exposedName).toBe('mcp__echo__echo');
      expect(echo?.readOnly).toBe(true);
      expect(echo?.definition.parameters).toMatchObject({ type: 'object' });

      const deleted = tools.find((tool) => tool.name === 'delete_thing');
      expect(deleted?.readOnly).toBe(false);
      expect(deleted?.destructive).toBe(true);

      const plain = tools.find((tool) => tool.name === 'unannotated');
      expect(plain?.readOnly).toBe(false);
      expect(plain?.destructive).toBe(true);

      await expect(manager.callTool('echo', 'echo', { text: 'hello' })).resolves.toBe('echo:hello');
      await expect(manager.callTool('echo', 'delete_thing', { id: '42' })).resolves.toBe('deleted:42');
    } finally {
      await manager.close();
    }
  });

  it('discovers resources, resource templates and prompts', async () => {
    const manager = managerFor(tempDir('nero-mcp-ws-'));
    try {
      await manager.start();

      expect(manager.resources()).toEqual([
        expect.objectContaining({
          server: 'echo',
          uri: 'echo://readme',
          name: 'readme',
          title: 'Echo README',
          mimeType: 'text/markdown',
        }),
      ]);
      expect(manager.resourceTemplates()).toEqual([
        expect.objectContaining({
          server: 'echo',
          uriTemplate: 'echo://notes/{id}',
          name: 'note',
          title: 'Echo note',
          mimeType: 'text/plain',
        }),
      ]);
      expect(manager.prompts()).toEqual([
        expect.objectContaining({
          server: 'echo',
          name: 'summarize',
          title: 'Summarize text',
          arguments: [expect.objectContaining({ name: 'text', required: true })],
        }),
        expect.objectContaining({ server: 'echo', name: 'empty', arguments: [] }),
      ]);

      const readme = await manager.readResource('echo', 'echo://readme');
      expect(readme.contents).toEqual([
        expect.objectContaining({ uri: 'echo://readme', mimeType: 'text/markdown' }),
      ]);
      expect(readme.text).toContain('This resource proves resource discovery');

      const note = await manager.readResource('echo', 'echo://notes/42');
      expect(note.text).toContain('note:42');

      const prompt = await manager.getPrompt('echo', 'summarize', { text: 'Nero is an agent.' });
      expect(prompt.messages).toEqual([{ role: 'user', text: expect.stringContaining('Nero is an agent.') }]);
      expect(prompt.text).toContain('Please summarize this text');

      const empty = await manager.getPrompt('echo', 'empty');
      expect(empty.messages).toEqual([{ role: 'user', text: 'Say hello.' }]);
    } finally {
      await manager.close();
    }
  });

  it('marks HTTP servers that require OAuth as auth-required without opening a browser', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(401, {
        'content-type': 'application/json',
        'www-authenticate': 'Bearer error="unauthorized"',
      });
      response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Unauthorized' }, id: null }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const manager = new McpManager(
      {
        enabled: true,
        servers: { remote: { url: `http://127.0.0.1:${port}/mcp` } },
      },
      { workspace: tempDir('nero-mcp-ws-'), logger: logger(), env: process.env },
    );
    try {
      await manager.start();
      const status = manager.statuses()[0];
      expect(status?.state).toBe('auth-required');
      expect(status?.auth).toBe('required');
      expect(status?.error).toContain('nero mcp login remote');
      expect(() => manager.createOAuthLogin('missing')).toThrow(/not found/);
    } finally {
      await manager.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('approves non-read-only MCP tools in plan mode', async () => {
    const manager = managerFor(tempDir('nero-mcp-ws-'));
    try {
      await manager.start();
      const descriptor = manager.tools().find((tool) => tool.name === 'delete_thing');
      expect(descriptor).toBeTruthy();

      const approvals: ApprovalRequest[] = [];
      const context = {
        mode: 'plan',
        signal: new AbortController().signal,
        approve: async (request: ApprovalRequest) => {
          approvals.push(request);
          return true;
        },
      } as unknown as ToolContext;

      const output = await new McpTool(descriptor!, manager).execute({ id: '7' }, context);
      expect(output).toBe('deleted:7');
      expect(approvals).toHaveLength(1);
      expect(approvals[0]).toMatchObject({ action: 'mcp', key: 'mcp:echo:delete_thing', risk: 'high' });

      const readOnly = manager.tools().find((tool) => tool.name === 'echo');
      await new McpTool(readOnly!, manager).execute({ text: 'quiet' }, context);
      expect(approvals).toHaveLength(1);
    } finally {
      await manager.close();
    }
  });

  it('wires discovered tools into a full engine', async () => {
    const home = tempDir();
    const workspace = tempDir('nero-mcp-ws-');
    const loaded = loadConfig({ home, workspace, env: {}, loadEnvFiles: false });
    loaded.config.mcp.servers.echo = { command: process.execPath, args: [fixture] };
    writeFileSync(loaded.paths.configFile, `${JSON.stringify(loaded.config, null, 2)}\n`);

    const engine = await NeroEngine.create({ home, workspace, env: {}, loadEnvFiles: false });
    try {
      expect(engine.getStatus().mcp).toEqual([
        expect.objectContaining({
          name: 'echo',
          state: 'ready',
          toolCount: 3,
          resourceCount: 1,
          resourceTemplateCount: 1,
          promptCount: 2,
        }),
      ]);
      expect(engine.tools.has('mcp__echo__echo')).toBe(true);
      expect(engine.listMcpTools().map((tool) => tool.exposedName)).toContain('mcp__echo__delete_thing');
      expect(engine.tools.has('mcp_list_resources')).toBe(true);
      expect(engine.tools.has('mcp_read_resource')).toBe(true);
      expect(engine.listMcpResources('echo')).toHaveLength(1);
      expect(engine.listMcpResourceTemplates()).toHaveLength(1);
      expect(engine.listMcpPrompts().map((prompt) => prompt.name)).toEqual(['summarize', 'empty']);
      const toolContext = {
        mode: 'build',
        signal: new AbortController().signal,
        approve: async () => true,
      } as unknown as ToolContext;
      const listed = await engine.tools.execute('mcp_list_resources', { server: 'echo' }, toolContext);
      expect(listed.isError).toBe(false);
      expect(listed.content).toContain('echo://readme');
      const read = await engine.tools.execute(
        'mcp_read_resource',
        { server: 'echo', uri: 'echo://readme' },
        toolContext,
      );
      expect(read.isError).toBe(false);
      expect(read.content).toContain('This resource proves resource discovery');
      expect(engine.listSkills()).toHaveLength(0);
    } finally {
      await engine.dispose();
    }
  });
});
