import type { StoredMessage } from '../types.js';
import type { MemoryService } from '../memory/memory-service.js';
import type { UserModelService } from '../memory/user-model-service.js';
import type { SkillsService } from '../skills/skills-service.js';
import type { Logger } from '../util/logger.js';
import type { LLMProvider, NeroConfig } from '../types.js';
import { completeText } from '../providers/collect.js';
import { extractJson, truncate } from '../util/text.js';
import { MEMORY_EXTRACTION_SYSTEM, SKILL_EXTRACTION_SYSTEM } from '../agent/prompts.js';

interface ExtractedMemory {
  content?: string;
  kind?: string;
  tags?: string[];
  importance?: number;
}

interface ExtractionResponse {
  memories?: ExtractedMemory[];
  user?: {
    name?: string | null;
    summary?: string | null;
    communication?: string[];
    coding?: string[];
    techStack?: string[];
    goals?: string[];
    habits?: string[];
    facts?: string[];
  };
}

interface SkillExtraction {
  create?: boolean;
  name?: string;
  description?: string;
  tags?: string[];
  content?: string;
  profile?: string;
  reason?: string;
}

const SKILL_PROFILES = new Set(['dev', 'offensive', 'defensive']);

const VALID_KINDS = new Set(['fact', 'preference', 'episode', 'project', 'goal']);

export interface LearningInput {
  sessionId: string;
  messages: StoredMessage[];
  provider: LLMProvider;
  toolCount: number;
  successful: boolean;
}

export interface LearningDependencies {
  memory: MemoryService;
  userModel: UserModelService;
  skills: SkillsService;
  config: NeroConfig;
  logger: Logger;
}

/** Normalize text so near-duplicate memories compare equal. */
function normalizeMemoryText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/g, '').trim();
}

function formatTranscript(messages: StoredMessage[], options: { includeTools: boolean }): string {
  const selected: string[] = [];
  let budget = 22_000;

  // Walk newest -> oldest so the most recent turns (where the user's current
  // preferences live) always survive truncation, then restore chronological order.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === 'tool' && !options.includeTools) continue;

    let text: string;
    if (message.role === 'tool') {
      text = `TOOL ${message.name ?? ''} RESULT: ${truncate(message.content, 600)}`;
    } else if (message.role === 'assistant') {
      const toolSummary = message.toolCalls?.map((call) => call.name).join(', ');
      text = `ASSISTANT: ${truncate(message.content || '(tool calls only)', 3000)}${
        message.toolCalls?.length ? `\n[requested tools: ${toolSummary}]` : ''
      }`;
    } else {
      text = `USER: ${truncate(message.content, 2500)}`;
    }

    if (selected.length >= 40) break;
    if (text.length > budget) {
      // Keep a clipped tail of this message instead of dropping the transcript.
      const clipped = truncate(text, budget);
      if (clipped.trim()) selected.push(clipped);
      break;
    }
    selected.push(text);
    budget -= text.length;
    if (budget <= 0) break;
  }

  return selected.reverse().join('\n\n');
}

export class LearningService {
  constructor(private readonly deps: LearningDependencies) {}

  /**
   * Runs memory/user-model extraction and, after complex successful tasks,
   * skill extraction. Never throws into the chat loop.
   */
  async learn(input: LearningInput): Promise<void> {
    const wantsMemory = this.deps.config.memory.enabled && this.deps.config.memory.autoCapture;
    const wantsUserModel = this.deps.config.userModel.enabled;
    const skillThreshold = this.deps.config.skills.autoCreateAfterTools;
    const wantsSkill =
      this.deps.config.skills.enabled &&
      this.deps.config.skills.autoCreate &&
      skillThreshold > 0 &&
      input.toolCount >= skillThreshold;

    // Skills-only configurations must still learn; the engine gate already allows them.
    if (!wantsMemory && !wantsUserModel && !wantsSkill) return;
    if (!input.successful) return;

    const tasks: Array<Promise<void>> = [];
    if (wantsMemory || wantsUserModel) {
      tasks.push(this.extractMemoriesAndUser(input));
    }
    if (wantsSkill) {
      tasks.push(this.extractSkill(input));
    }

    const results = await Promise.allSettled(tasks);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.deps.logger.debug('Background learning failed', {
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    }
  }

  private async extractMemoriesAndUser(input: LearningInput): Promise<void> {
    const transcript = formatTranscript(input.messages, { includeTools: false });
    if (!transcript.trim()) return;

    const knownModel = this.deps.userModel.renderForPrompt(2500) || '(empty)';
    const response = await completeText(input.provider, {
      system: MEMORY_EXTRACTION_SYSTEM,
      messages: [
        {
          role: 'user',
          content: `Known user model:\n${knownModel}\n\nConversation:\n${transcript}`,
        },
      ],
      maxTokens: 1400,
      temperature: 0,
    });

    const parsed = extractJson<ExtractionResponse>(response);
    if (!parsed) {
      this.deps.logger.debug('Memory extraction returned non-JSON', { preview: truncate(response, 200) });
      return;
    }

    if (this.deps.config.memory.enabled && this.deps.config.memory.autoCapture) {
      for (const raw of (parsed.memories ?? []).slice(0, 5)) {
        const content = typeof raw.content === 'string' ? raw.content.trim() : '';
        if (content.length < 8) continue;
        const kind = VALID_KINDS.has(raw.kind ?? '') ? (raw.kind as ExtractedMemory['kind']) : 'fact';
        const normalized = normalizeMemoryText(content);
        const existing = this.deps.memory.store.searchKeyword(content, 5, this.deps.memory.activeProfile);
        if (existing.some((entry) => normalizeMemoryText(entry.content) === normalized)) continue;
        try {
          await this.deps.memory.remember({
            content,
            kind: kind as 'fact' | 'preference' | 'episode' | 'project' | 'goal',
            tags: (raw.tags ?? []).map(String).slice(0, 6),
            sourceSession: input.sessionId,
            importance: Math.min(Math.max(Number(raw.importance ?? 0.55), 0), 1),
          });
        } catch (error) {
          this.deps.logger.debug('Could not persist extracted memory', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    if (this.deps.config.userModel.enabled && parsed.user) {
      this.deps.userModel.applyExtraction({
        name: parsed.user.name ?? undefined,
        summary: parsed.user.summary ?? undefined,
        communication: parsed.user.communication,
        coding: parsed.user.coding,
        techStack: parsed.user.techStack,
        goals: parsed.user.goals,
        habits: parsed.user.habits,
        facts: parsed.user.facts,
      });
    }
  }

  private async extractSkill(input: LearningInput): Promise<void> {
    const transcript = formatTranscript(input.messages, { includeTools: true });
    if (!transcript.trim()) return;

    const activeProfile = this.deps.skills.activeProfile;
    const response = await completeText(input.provider, {
      system: SKILL_EXTRACTION_SYSTEM,
      messages: [
        {
          role: 'user',
          content: `Active profile: ${activeProfile}\nTask transcript (${input.toolCount} tool calls):\n\n${transcript}`,
        },
      ],
      maxTokens: 3000,
      temperature: 0.2,
    });

    const parsed = extractJson<SkillExtraction>(response);
    if (!parsed?.create) {
      this.deps.logger.debug('No skill extracted', { reason: parsed?.reason });
      return;
    }

    const name = typeof parsed.name === 'string' ? parsed.name.trim().slice(0, 80) : '';
    const description = typeof parsed.description === 'string' ? parsed.description.trim() : '';
    const content = typeof parsed.content === 'string' ? parsed.content.trim() : '';
    if (!name || !description || content.length < 80) return;

    // A skill is only auto-created for the profile that is currently active.
    // Work that belongs to another profile is skipped instead of being filed
    // under the wrong scope.
    const skillProfile = typeof parsed.profile === 'string' ? parsed.profile.trim().toLowerCase() : '';
    if (SKILL_PROFILES.has(skillProfile) && skillProfile !== activeProfile) {
      this.deps.logger.info(
        `Skipping auto skill "${name}": it belongs to the ${skillProfile} profile, but the active profile is ${activeProfile}.`,
      );
      return;
    }

    const existing = this.deps.skills.get(name);
    if (existing && existing.source !== 'auto') {
      // Never let background extraction clobber a manual, imported or builtin skill.
      this.deps.logger.debug('Skipping auto skill that would overwrite a non-auto skill', {
        name,
        source: existing.source,
      });
      return;
    }

    try {
      const skill = await this.deps.skills.create({
        name,
        description,
        content,
        tags: (parsed.tags ?? []).map(String).slice(0, 8),
        source: 'auto',
        overwrite: true,
      });
      this.deps.logger.info(`Auto-created skill: ${skill.name}`, { path: skill.path });
    } catch (error) {
      this.deps.logger.debug('Could not create auto skill', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
