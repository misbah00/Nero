import type { ToolDefinition, UIToolInfo } from '../types.js';
import { ToolError } from '../util/errors.js';
import { createFileTools } from './fs-tools.js';
import { createShellTools } from './shell-tools.js';
import { createMetaTools } from './meta-tools.js';
import type { Tool, ToolContext, ToolResult } from './types.js';

export * from './types.js';
export * from './fs-tools.js';
export * from './shell-tools.js';
export * from './meta-tools.js';
export * from './mcp-tools.js';
export * from './browser-tools.js';
export * from './search-tools.js';
export * from './args.js';

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: Tool[] = createDefaultTools()) {
    for (const tool of tools) {
      const existing = this.tools.get(tool.definition.name);
      if (existing) {
        throw new Error(`Duplicate tool name: ${tool.definition.name}`);
      }
      this.tools.set(tool.definition.name, tool);
    }
  }

  /** Register a runtime tool; throws if the name is already taken. */
  add(tool: Tool): void {
    if (this.tools.has(tool.definition.name)) {
      throw new Error(`Duplicate tool name: ${tool.definition.name}`);
    }
    this.tools.set(tool.definition.name, tool);
  }

  /** Register or replace a runtime tool (MCP tool lists can change server-side). */
  set(tool: Tool): void {
    this.tools.set(tool.definition.name, tool);
  }

  remove(name: string): boolean {
    return this.tools.delete(name);
  }

  definitions(): ToolDefinition[] {
    return [...this.tools.values()].map((tool) => tool.definition);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): UIToolInfo[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.definition.name,
      description: tool.definition.description,
      readOnly: tool.readOnly,
    }));
  }

  async execute(
    name: string,
    args: unknown,
    context: ToolContext,
  ): Promise<ToolResult & { isError: boolean }> {
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        content: `Unknown tool "${name}". Available tools: ${[...this.tools.keys()].join(', ')}`,
        isError: true,
      };
    }
    try {
      const result = await tool.execute(args, context);
      return typeof result === 'string'
        ? { content: result, isError: false }
        : { ...result, isError: false };
    } catch (error) {
      if (error instanceof ToolError) {
        return { content: error.message, isError: true };
      }
      return {
        content: error instanceof Error ? error.message : String(error),
        isError: true,
      };
    }
  }
}

export function createDefaultTools(): Tool[] {
  return [...createFileTools(), ...createShellTools(), ...createMetaTools()];
}
