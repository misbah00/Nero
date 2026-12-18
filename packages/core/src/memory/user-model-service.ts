import type { ModelNote, UserModel } from '../types.js';
import {
  normalizeUserModel,
  parseUserModelMarkdown,
  renderUserModelMarkdown,
  type UserModelStore,
} from '../storage/user-model.js';

export interface UserExtraction {
  name?: string | null;
  summary?: string | null;
  communication?: string[];
  coding?: string[];
  techStack?: string[];
  goals?: string[];
  habits?: string[];
  facts?: string[];
}

const LIMITS = {
  communication: 20,
  codingPreferences: 30,
  techStack: 30,
  goals: 25,
  habits: 25,
  facts: 80,
} as const;

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/g, '').trim();
}

function mergeNotes(
  existing: ModelNote[],
  additions: string[] | undefined,
  limit: number,
  confidence = 0.7,
): ModelNote[] {
  const now = new Date().toISOString();
  const map = new Map(existing.map((note) => [normalizeText(note.text), { ...note }]));
  for (const raw of additions ?? []) {
    const text = raw.trim();
    if (text.length < 3) continue;
    const key = normalizeText(text);
    if (!key) continue;
    const previous = map.get(key);
    if (previous) {
      previous.confidence = Math.min(1, Math.max(previous.confidence, confidence) + 0.02);
      previous.updatedAt = now;
    } else {
      map.set(key, { text, confidence, updatedAt: now });
    }
  }
  return [...map.values()]
    .sort((a, b) => b.confidence - a.confidence || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export class UserModelService {
  constructor(private readonly store: UserModelStore) {}

  get(): UserModel {
    return this.store.get();
  }

  applyExtraction(extraction: UserExtraction): UserModel {
    const current = this.store.get();
    const next = normalizeUserModel({
      ...current,
      name: extraction.name?.trim() || current.name,
      summary: extraction.summary?.trim() || current.summary,
      communication: mergeNotes(current.communication, extraction.communication, LIMITS.communication),
      codingPreferences: mergeNotes(current.codingPreferences, extraction.coding, LIMITS.codingPreferences),
      techStack: mergeNotes(current.techStack, extraction.techStack, LIMITS.techStack),
      goals: mergeNotes(current.goals, extraction.goals, LIMITS.goals),
      habits: mergeNotes(current.habits, extraction.habits, LIMITS.habits),
      facts: mergeNotes(current.facts, extraction.facts, LIMITS.facts),
      updatedAt: new Date().toISOString(),
    });
    return this.store.save(next);
  }

  rememberFact(text: string): UserModel {
    const current = this.store.get();
    const next = { ...current, facts: mergeNotes(current.facts, [text], LIMITS.facts, 0.95) };
    return this.store.save(next);
  }

  save(model: UserModel): UserModel {
    return this.store.save(normalizeUserModel(model));
  }

  /** Import an edited USER.md body and persist it back to SQLite and disk. */
  saveMarkdown(markdown: string): UserModel {
    const current = this.store.get();
    const normalized = markdown.replace(/\r\n?/g, '\n');
    if (normalized === renderUserModelMarkdown(current)) return current;
    return this.save(parseUserModelMarkdown(normalized, current));
  }

  history(): Array<{ data: UserModel; createdAt: string }> {
    return this.store.history();
  }

  markdown(): string {
    return renderUserModelMarkdown(this.store.get());
  }

  renderForPrompt(maxChars = 5000): string {
    const model = this.store.get();
    const blocks: string[] = [];
    if (model.name) blocks.push(`Name: ${model.name}`);
    if (model.summary) blocks.push(model.summary);

    const list = (label: string, notes: ModelNote[], max = 10) => {
      if (notes.length === 0) return;
      blocks.push(`${label}: ${notes.slice(0, max).map((note) => note.text).join('; ')}`);
    };

    list('Communication style', model.communication);
    list('Coding preferences', model.codingPreferences);
    list('Tech stack', model.techStack, 15);
    list('Recurring goals', model.goals, 8);
    list('Habits', model.habits, 8);
    list('Known facts', model.facts, 20);

    if (blocks.length === 0) return '';
    const text = `## What Nero knows about the user\n\n${blocks.join('\n')}`;
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n…` : text;
  }

  isEmpty(): boolean {
    const model = this.store.get();
    return (
      !model.name &&
      !model.summary &&
      model.communication.length === 0 &&
      model.codingPreferences.length === 0 &&
      model.techStack.length === 0 &&
      model.goals.length === 0 &&
      model.habits.length === 0 &&
      model.facts.length === 0
    );
  }
}
