import type { ApprovalHandler, ApprovalRequest, Mode, Schedule, SourceInfo, ToolDefinition } from '../types.js';
import { newId } from '../util/ids.js';
import type { Logger } from '../util/logger.js';
import type { MemoryService } from '../memory/memory-service.js';
import type { UserModelService } from '../memory/user-model-service.js';
import type { SkillsService } from '../skills/skills-service.js';
import type { BrowserService } from '../browser/browser-service.js';
import type { VisionService } from '../vision/vision-service.js';
import type { SearchService } from '../search/search-service.js';
import { ApprovalDeniedError } from '../util/errors.js';

export interface ScheduleToolApi {
  create(input: {
    name: string;
    cron: string;
    prompt: string;
    timezone?: string;
    channel?: string;
    target?: string;
    workspace?: string;
    mode?: Mode;
  }): Promise<Schedule>;
  list(): Schedule[];
  remove(id: string): boolean;
}

export interface ToolContext {
  workspace: string;
  mode: Mode;
  /** Offensive posture: skip every approval gate in build mode. */
  offensive?: boolean;
  sessionId: string;
  source: SourceInfo;
  signal: AbortSignal;
  approve: ApprovalHandler;
  /** Snapshot a file before a mutating tool touches it, so the run can be undone. */
  checkpoint?: (absolutePath: string) => Promise<void>;
  memory: MemoryService;
  userModel: UserModelService;
  skills: SkillsService;
  schedules: ScheduleToolApi;
  browser?: BrowserService;
  vision?: VisionService;
  search?: SearchService;
  /** Directory where browser screenshots are saved and may be viewed. */
  screenshotDir?: string;
  logger: Logger;
}

export interface ToolResult {
  content: string;
  /** Optional structured metadata for UIs. */
  meta?: Record<string, unknown>;
}

export interface Tool {
  definition: ToolDefinition;
  readOnly: boolean;
  execute(args: unknown, context: ToolContext): Promise<string | ToolResult>;
}

export async function requireApproval(
  context: ToolContext,
  request: Omit<ApprovalRequest, 'id'>,
): Promise<void> {
  if (context.mode === 'build' && context.offensive) return;

  if (context.mode === 'build') {
    if (request.action === 'command' && request.risk === 'high') {
      // high-risk shell commands still need a human.
    } else if (request.action === 'mcp' && request.risk === 'high') {
      // MCP tools marked destructive still need a human.
    } else {
      return;
    }
  }

  const fullRequest: ApprovalRequest = { id: newId(), ...request };
  const decision = await context.approve(fullRequest);
  const approved = typeof decision === 'boolean' ? decision : decision.approved;
  if (!approved) {
    throw new ApprovalDeniedError(
      `The user denied ${request.action}: ${request.summary}. Stay in ${context.mode} mode and ask before retrying.`,
    );
  }
}

export function textResult(content: string, meta?: Record<string, unknown>): ToolResult {
  return { content, meta };
}
