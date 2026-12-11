import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
      expect(status).toMatchObject({ name: 'echo', transport: 'stdio', state: 'ready', toolCount: 3 });
      expect(status?.tools).toEqual(['echo', 'delete_thing', 'unannotated']);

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
        expect.objectContaining({ name: 'echo', state: 'ready', toolCount: 3 }),
      ]);
      expect(engine.tools.has('mcp__echo__echo')).toBe(true);
      expect(engine.listMcpTools().map((tool) => tool.exposedName)).toContain('mcp__echo__delete_thing');
      expect(engine.listSkills()).toHaveLength(0);
    } finally {
      await engine.dispose();
    }
  });
});
