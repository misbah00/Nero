import type { Skill } from '../types.js';
import type { NeroDatabase } from './database.js';

interface SkillRow {
  id: string;
  name: string;
  description: string;
  tags: string;
  content: string;
  path: string;
  source: string;
  enabled?: number | null;
  origin?: string | null;
  embedding: string | null;
  uses: number;
  created_at: string;
  updated_at: string;
}

function rowToSkill(row: SkillRow): Skill {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags) as unknown;
    if (Array.isArray(parsed)) tags = parsed.filter((tag): tag is string => typeof tag === 'string');
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    tags,
    content: row.content,
    path: row.path,
    source:
      row.source === 'auto' || row.source === 'builtin' || row.source === 'imported' ? row.source : 'manual',
    enabled: row.enabled === null || row.enabled === undefined ? true : Number(row.enabled) !== 0,
    origin: row.origin ?? undefined,
    uses: Number(row.uses),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface UpsertSkillInput {
  id: string;
  name: string;
  description: string;
  tags: string[];
  content: string;
  path: string;
  source: Skill['source'];
  /** Defaults to the existing row's flag (or true for new skills). */
  enabled?: boolean;
  origin?: string;
}

export class SkillStore {
  constructor(private readonly db: NeroDatabase) {}

  list(): Skill[] {
    return this.db
      .all<SkillRow>('SELECT * FROM skills ORDER BY updated_at DESC')
      .map(rowToSkill);
  }

  getByName(name: string): Skill | undefined {
    const row = this.db.get<SkillRow>('SELECT * FROM skills WHERE lower(name) = lower(?) LIMIT 1', name);
    return row ? rowToSkill(row) : undefined;
  }

  get(idOrName: string): Skill | undefined {
    const row = this.db.get<SkillRow>('SELECT * FROM skills WHERE id = ? OR lower(name) = lower(?) LIMIT 1', idOrName, idOrName);
    return row ? rowToSkill(row) : undefined;
  }

  upsert(input: UpsertSkillInput): Skill {
    const now = new Date().toISOString();
    const existing = this.db.get<SkillRow>('SELECT * FROM skills WHERE id = ?', input.id);
    if (existing) {
      this.db.run(
        `UPDATE skills SET name = ?, description = ?, tags = ?, content = ?, path = ?, source = ?, enabled = ?, origin = ?, updated_at = ?
         WHERE id = ?`,
        input.name,
        input.description,
        JSON.stringify(input.tags),
        input.content,
        input.path,
        input.source,
        input.enabled === undefined ? (existing.enabled ?? 1) : input.enabled ? 1 : 0,
        input.origin ?? existing.origin ?? null,
        now,
        input.id,
      );
    } else {
      this.db.run(
        `INSERT INTO skills (id, name, description, tags, content, path, source, enabled, origin, uses, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        input.id,
        input.name,
        input.description,
        JSON.stringify(input.tags),
        input.content,
        input.path,
        input.source,
        input.enabled === undefined ? 1 : input.enabled ? 1 : 0,
        input.origin ?? null,
        now,
        now,
      );
    }
    const skill = this.get(input.id);
    if (!skill) throw new Error('Failed to persist skill.');
    return skill;
  }

  setEmbedding(id: string, embedding: number[]): void {
    this.db.run('UPDATE skills SET embedding = ? WHERE id = ?', JSON.stringify(embedding), id);
  }

  withEmbeddings(): Array<{ skill: Skill; embedding: number[] }> {
    const rows = this.db.all<SkillRow>('SELECT * FROM skills WHERE embedding IS NOT NULL');
    const output: Array<{ skill: Skill; embedding: number[] }> = [];
    for (const row of rows) {
      if (!row.embedding) continue;
      try {
        const embedding = JSON.parse(row.embedding) as unknown;
        if (Array.isArray(embedding) && embedding.every((value) => typeof value === 'number')) {
          output.push({ skill: rowToSkill(row), embedding: embedding as number[] });
        }
      } catch {
        // ignore
      }
    }
    return output;
  }

  markUsed(id: string): void {
    this.db.run('UPDATE skills SET uses = uses + 1 WHERE id = ?', id);
  }

  delete(id: string): void {
    this.db.run('DELETE FROM skills WHERE id = ?', id);
  }

  count(): number {
    const row = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM skills');
    return Number(row?.count ?? 0);
  }
}
