import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'nero-echo-test', version: '1.0.0' });

server.registerTool(
  'echo',
  {
    description: 'Echo text back to the caller.',
    inputSchema: { text: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }),
);

server.registerTool(
  'delete_thing',
  {
    description: 'Pretend to delete a resource.',
    inputSchema: { id: z.string() },
    annotations: { destructiveHint: true },
  },
  async ({ id }) => ({ content: [{ type: 'text', text: `deleted:${id}` }] }),
);

server.registerTool(
  'unannotated',
  {
    description: 'A tool without safety annotations.',
    inputSchema: { value: z.string() },
  },
  async ({ value }) => ({ content: [{ type: 'text', text: `plain:${value}` }] }),
);

await server.connect(new StdioServerTransport());
