import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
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

server.registerResource(
  'readme',
  'echo://readme',
  {
    title: 'Echo README',
    description: 'A static resource exposed by the echo fixture.',
    mimeType: 'text/markdown',
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'text/markdown',
        text: '# Echo fixture\n\nThis resource proves resource discovery and reads work.',
      },
    ],
  }),
);

server.registerResource(
  'note',
  new ResourceTemplate('echo://notes/{id}', { list: undefined }),
  {
    title: 'Echo note',
    description: 'A templated note resource.',
    mimeType: 'text/plain',
  },
  async (uri, variables) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'text/plain',
        text: `note:${String(variables.id ?? '')}`,
      },
    ],
  }),
);

server.registerPrompt(
  'summarize',
  {
    title: 'Summarize text',
    description: 'Ask the model to summarize the given text.',
    argsSchema: { text: z.string() },
  },
  async ({ text }) => ({
    description: 'Summarize the provided text.',
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Please summarize this text in three bullet points:\n\n${text}`,
        },
      },
    ],
  }),
);

server.registerPrompt(
  'empty',
  {
    description: 'A prompt without arguments.',
  },
  async () => ({
    messages: [
      {
        role: 'user',
        content: { type: 'text', text: 'Say hello.' },
      },
    ],
  }),
);

await server.connect(new StdioServerTransport());
