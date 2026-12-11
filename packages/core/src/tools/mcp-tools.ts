import type { McpToolDescriptor } from '../types.js';
import type { McpManager } from '../mcp/mcp-manager.js';
import type { ToolContext } from './types.js';
import { requireApproval, type Tool } from './types.js';

/**
 * Adapts one MCP tool into Nero's tool interface. Non-read-only MCP tools go
 * through the same approval pipeline as built-in mutating tools.
 */
export class McpTool implements Tool {
  readonly definition;
  readonly readOnly: boolean;

  constructor(
    private readonly descriptor: McpToolDescriptor,
    private readonly manager: Pick<McpManager, 'callTool'>,
  ) {
    this.definition = descriptor.definition;
    this.readOnly = descriptor.readOnly;
  }

  async execute(args: unknown, context: ToolContext): Promise<string> {
    if (!this.readOnly) {
      await requireApproval(context, {
        action: 'mcp',
        summary: `Run MCP tool ${this.descriptor.server}/${this.descriptor.name}`,
        detail: `Server: ${this.descriptor.server}\nTool: ${this.descriptor.name}\nArguments: ${JSON.stringify(args).slice(0, 2_000)}`,
        key: `mcp:${this.descriptor.server}:${this.descriptor.name}`,
        risk: this.descriptor.destructive ? 'high' : 'medium',
      });
    }
    return this.manager.callTool(this.descriptor.server, this.descriptor.name, args, context.signal);
  }
}
