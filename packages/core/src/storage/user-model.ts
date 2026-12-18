import fs from 'node:fs';
import type { ModelNote, UserModel } from '../types.js';
import type { NeroDatabase } from './database.js';

export function emptyUserModel(): UserModel {
  return {
    version: 1,
    communication: [],
    codingPreferences: [],
    techStack: [],
    goals: [],
    habits: [],
    facts: [],
    updatedAt: new Date(0).toISOString(),
  };
}

interface UserModelRow {
  data: string;
  updated_at: string;
}

type NoteKey = 'communication' | 'codingPreferences' | 'techStack' | 'goals' | 'habits' | 'facts';

const NOTE_KEYS: NoteKey[] = [
  'communication',
  'codingPreferences',
  'techStack',
  'goals',
  'habits',
  'facts',
];

const SECTION_HEADINGS: Record<NoteKey, string> = {
  communication: 'Communication style',
  codingPreferences: 'Coding preferences',
  techStack: 'Tech stack',
  goals: 'Recurring goals',
  habits: 'Habits',
  facts: 'Facts',
};

export class UserModelStore {
  constructor(
    private readonly db: NeroDatabase,
    private readonly markdownFile: string,
  ) {}

  get(): UserModel {
    return this.syncFromMarkdown(this.readStored());
  }

  save(model: UserModel): UserModel {
    const updated = normalizeUserModel({ ...model, updatedAt: new Date().toISOString() });
    this.persist(updated);
    return updated;
  }

  private readStored(): UserModel {
    const row = this.db.get<UserModelRow>('SELECT data, updated_at FROM user_model WHERE id = 1');
    if (!row) return emptyUserModel();
    try {
      return normalizeUserModel(JSON.parse(row.data) as Partial<UserModel>);
    } catch {
      return emptyUserModel();
    }
  }

  /**
   * USER.md is editable: if its content no longer matches the rendered DB model,
   * parse it back into the structured model before returning it. Nero-originated
   * saves render the file again, so both sides stay in sync.
   */
  private syncFromMarkdown(stored: UserModel): UserModel {
    let raw: string;
    try {
      raw = fs.readFileSync(this.markdownFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (!isEmptyUserModel(stored)) this.writeMarkdown(stored);
      }
      return stored;
    }

    if (raw === renderUserModelMarkdown(stored)) return stored;

    const parsed = parseUserModelMarkdown(raw, stored);
    if (sameModelContent(parsed, stored)) {
      // Formatting/header-only edits: normalize the file without touching history.
      this.writeMarkdown(stored);
      return stored;
    }

    const next = normalizeUserModel({ ...parsed, updatedAt: new Date().toISOString() });
    this.persist(next);
    return next;
  }

  private persist(updated: UserModel): void {
    const json = JSON.stringify(updated);
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO user_model (id, data, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
        json,
        updated.updatedAt,
      );
      this.db.run(
        'INSERT INTO user_model_history (data, created_at) VALUES (?, ?)',
        json,
        updated.updatedAt,
      );
      const count = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM user_model_history');
      if (Number(count?.count ?? 0) > 30) {
        this.db.run(
          `DELETE FROM user_model_history WHERE id NOT IN
           (SELECT id FROM user_model_history ORDER BY id DESC LIMIT 30)`,
        );
      }
    });
    this.writeMarkdown(updated);
  }

  history(): Array<{ data: UserModel; createdAt: string }> {
    const rows = this.db.all<{ data: string; created_at: string }>(
      'SELECT data, created_at FROM user_model_history ORDER BY id DESC LIMIT 20',
    );
    return rows
      .map((row) => {
        try {
          return { data: normalizeUserModel(JSON.parse(row.data) as Partial<UserModel>), createdAt: row.created_at };
        } catch {
          return undefined;
        }
      })
      .filter((entry): entry is { data: UserModel; createdAt: string } => Boolean(entry));
  }

  private writeMarkdown(model: UserModel): void {
    try {
      fs.writeFileSync(this.markdownFile, renderUserModelMarkdown(model), 'utf8');
    } catch {
      // best-effort mirror for transparency
    }
  }
}

export function normalizeUserModel(input: Partial<UserModel>): UserModel {
  const notes = (value: unknown) =>
    Array.isArray(value)
      ? value
          .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
          .map((entry) => ({
            text: String(entry.text ?? '').trim(),
            confidence: Math.min(Math.max(Number(entry.confidence ?? 0.7), 0), 1),
            updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString(),
          }))
          .filter((entry) => entry.text.length > 0)
      : [];

  return {
    version: 1,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : undefined,
    summary: typeof input.summary === 'string' && input.summary.trim() ? input.summary.trim() : undefined,
    communication: notes(input.communication),
    codingPreferences: notes(input.codingPreferences),
    techStack: notes(input.techStack),
    goals: notes(input.goals),
    habits: notes(input.habits),
    facts: notes(input.facts),
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : new Date().toISOString(),
  };
}

function normalizeNoteKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/g, '').trim();
}

function normalizeHeading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SECTION_ALIASES: Record<string, NoteKey> = {
  'communication style': 'communication',
  'communication styles': 'communication',
  communication: 'communication',
  'communication preferences': 'communication',
  'coding preferences': 'codingPreferences',
  'coding preference': 'codingPreferences',
  coding: 'codingPreferences',
  'coding style': 'codingPreferences',
  'developer preferences': 'codingPreferences',
  preferences: 'codingPreferences',
  'tech stack': 'techStack',
  'tech stacks': 'techStack',
  techstack: 'techStack',
  technologies: 'techStack',
  technology: 'techStack',
  tools: 'techStack',
  'recurring goals': 'goals',
  goals: 'goals',
  goal: 'goals',
  habits: 'habits',
  habit: 'habits',
  facts: 'facts',
  fact: 'facts',
  'known facts': 'facts',
  notes: 'facts',
  other: 'facts',
};

interface ParsedNote {
  text: string;
  confidence?: number;
}

function parseNoteLine(raw: string): ParsedNote {
  const match = raw.match(/\s*_?\(\s*confidence\s*:?\s*(\d{1,3})\s*%\s*\)_?\s*$/i);
  if (!match || match.index === undefined) return { text: raw.trim() };
  const percent = Number.parseInt(match[1] ?? '', 10);
  if (!Number.isFinite(percent)) return { text: raw.trim() };
  return {
    text: raw.slice(0, match.index).trim(),
    confidence: Math.min(Math.max(percent, 0), 100) / 100,
  };
}

function baseNoteMap(notes: ModelNote[] | undefined): Map<string, ModelNote> {
  return new Map((notes ?? []).map((note) => [normalizeNoteKey(note.text), { ...note }]));
}

/**
 * Parse a human-edited USER.md back into the structured model. Known sections
 * and bullet lists are recognized; unknown sections are folded into facts so
 * hand-written additions are not silently dropped.
 */
export function parseUserModelMarkdown(markdown: string, base?: UserModel): UserModel {
  const now = new Date().toISOString();
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const collected: Record<NoteKey, ParsedNote[]> = {
    communication: [],
    codingPreferences: [],
    techStack: [],
    goals: [],
    habits: [],
    facts: [],
  };
  const summaryLines: string[] = [];
  let name: string | undefined;
  let section: NoteKey | null = null;
  let current: { category: NoteKey; index: number } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      current = null;
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      current = null;
      continue;
    }
    if (/^>/.test(trimmed)) continue;
    if (/^<!--.*-->$/.test(trimmed)) continue;
    if (/^---+=*\s*$/.test(trimmed)) continue;
    if (/^_?updated\b.*_$/i.test(trimmed)) continue;

    if (/^##+\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^##+\s+/, '').replace(/\s+#+\s*$/, '');
      section = SECTION_ALIASES[normalizeHeading(heading)] ?? 'facts';
      current = null;
      continue;
    }

    const nameMatch =
      section === null ? trimmed.match(/^\*\*name:\*\*\s*(.+)$/i) ?? trimmed.match(/^name:\s*(.+)$/i) : null;
    if (nameMatch) {
      name = nameMatch[1]?.trim() || undefined;
      current = null;
      continue;
    }

    if (section === null) {
      summaryLines.push(trimmed);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const raw = line.replace(/^\s*[-*+]\s+/, '');
      const parsed = parseNoteLine(raw);
      if (parsed.text) {
        collected[section].push(parsed);
        current = { category: section, index: collected[section].length - 1 };
      }
      continue;
    }

    if (current && /^\s+/.test(line)) {
      const last = collected[current.category][current.index];
      if (last) last.text = `${last.text} ${trimmed}`.trim();
      continue;
    }

    const parsed = parseNoteLine(trimmed);
    if (parsed.text) {
      collected[section].push(parsed);
      current = { category: section, index: collected[section].length - 1 };
    }
  }

  const buildNotes = (category: NoteKey): ModelNote[] => {
    const seen = new Set<string>();
    const previousByKey = baseNoteMap(base?.[category]);
    const result: ModelNote[] = [];
    for (const item of collected[category]) {
      const key = normalizeNoteKey(item.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const previous = previousByKey.get(key);
      if (!previous) {
        result.push({
          text: item.text,
          confidence: item.confidence ?? 1,
          updatedAt: now,
        });
        continue;
      }
      const sameText = previous.text === item.text;
      const sameConfidence =
        item.confidence === undefined || Math.round(previous.confidence * 100) === Math.round(item.confidence * 100);
      result.push({
        text: item.text,
        confidence: sameConfidence ? previous.confidence : (item.confidence ?? previous.confidence),
        updatedAt: sameText && sameConfidence ? previous.updatedAt : now,
      });
    }
    return result;
  };

  const summary = summaryLines.join('\n').trim();
  return normalizeUserModel({
    version: 1,
    name,
    summary: summary || undefined,
    communication: buildNotes('communication'),
    codingPreferences: buildNotes('codingPreferences'),
    techStack: buildNotes('techStack'),
    goals: buildNotes('goals'),
    habits: buildNotes('habits'),
    facts: buildNotes('facts'),
    updatedAt: now,
  });
}

function sameModelContent(a: UserModel, b: UserModel): boolean {
  if ((a.name ?? '') !== (b.name ?? '') || (a.summary ?? '') !== (b.summary ?? '')) return false;
  return NOTE_KEYS.every((key) => {
    const left = a[key];
    const right = b[key];
    if (left.length !== right.length) return false;
    return left.every((note, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        note.text === other.text &&
        Math.round(note.confidence * 100) === Math.round(other.confidence * 100)
      );
    });
  });
}

function isEmptyUserModel(model: UserModel): boolean {
  return (
    !model.name &&
    !model.summary &&
    NOTE_KEYS.every((key) => model[key].length === 0)
  );
}

export function renderUserModelMarkdown(model: UserModel): string {
  const section = (title: string, notes: Array<{ text: string; confidence: number }>) => {
    if (notes.length === 0) return '';
    return `## ${title}\n\n${notes
      .map((note) => `- ${note.text} _(confidence ${Math.round(note.confidence * 100)}%)_`)
      .join('\n')}\n`;
  };

  const lines = [
    '# Nero · User Model',
    '',
    '> This file is a transparent, human-readable mirror of the structured user',
    '> model stored in `~/.nero/nero.db`. Edit it here or through Nero; changes are',
    '> synced both ways.',
    '',
    model.name ? `**Name:** ${model.name}\n` : '',
    model.summary ? `${model.summary}\n` : '',
    ...NOTE_KEYS.map((key) => section(SECTION_HEADINGS[key], model[key])),
    '',
    `_Updated ${model.updatedAt}_`,
    '',
  ];
  return lines.filter((line) => line !== null).join('\n');
}
