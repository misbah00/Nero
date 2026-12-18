import type { ProfileScope, Skill } from '../types.js';
import { normalizeScope, scopeClause } from './memories.js';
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
  profile?: string | null;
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
    profile: normalizeScope(row.profile),
    available: true,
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
  /** Profile this skill belongs to. Defaults to the existing row's scope or `shared`. */
  profile?: ProfileScope;
}

export class SkillStore {
  constructor(private readonly db: NeroDatabase) {}

  list(profile?: ProfileScope): Skill[] {
    const scope = scopeClause(profile);
    return this.db
      .all<SkillRow>(`SELECT * FROM skills WHERE 1 = 1${scope.sql} ORDER BY updated_at DESC`, ...scope.params)
      .map(rowToSkill);
  }

  /** Every skill regardless of scope, so callers can annotate the off-profile ones. */
  listAll(): Skill[] {
    return this.db.all<SkillRow>('SELECT * FROM skills ORDER BY updated_at DESC').map(rowToSkill);
  }

  getByName(name: string, profile?: ProfileScope): Skill | undefined {
    const scope = scopeClause(profile);
    const row = this.db.get<SkillRow>(
      `SELECT * FROM skills WHERE lower(name) = lower(?)${scope.sql} LIMIT 1`,
      name,
      ...scope.params,
    );
    return row ? rowToSkill(row) : undefined;
  }

  get(idOrName: string, profile?: ProfileScope): Skill | undefined {
    const scope = scopeClause(profile);
    const row = this.db.get<SkillRow>(
      `SELECT * FROM skills WHERE (id = ? OR lower(name) = lower(?))${scope.sql} LIMIT 1`,
      idOrName,
      idOrName,
      ...scope.params,
    );
    return row ? rowToSkill(row) : undefined;
  }

  upsert(input: UpsertSkillInput): Skill {
    const now = new Date().toISOString();
    const existing = this.db.get<SkillRow>('SELECT * FROM skills WHERE id = ?', input.id);
    if (existing) {
      this.db.run(
        `UPDATE skills SET name = ?, description = ?, tags = ?, content = ?, path = ?, source = ?, enabled = ?, origin = ?, profile = ?, updated_at = ?
         WHERE id = ?`,
        input.name,
        input.description,
        JSON.stringify(input.tags),
        input.content,
        input.path,
        input.source,
        input.enabled === undefined ? (existing.enabled ?? 1) : input.enabled ? 1 : 0,
        input.origin ?? existing.origin ?? null,
        input.profile ?? normalizeScope(existing.profile),
        now,
        input.id,
      );
    } else {
      this.db.run(
        `INSERT INTO skills (id, name, description, tags, content, path, source, enabled, origin, profile, uses, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        input.id,
        input.name,
        input.description,
        JSON.stringify(input.tags),
        input.content,
        input.path,
        input.source,
        input.enabled === undefined ? 1 : input.enabled ? 1 : 0,
        input.origin ?? null,
        normalizeScope(input.profile),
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

  withEmbeddings(profile?: ProfileScope): Array<{ skill: Skill; embedding: number[] }> {
    const scope = scopeClause(profile);
    const rows = this.db.all<SkillRow>(
      `SELECT * FROM skills WHERE embedding IS NOT NULL${scope.sql}`,
      ...scope.params,
    );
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

  count(profile?: ProfileScope): number {
    const scope = scopeClause(profile);
    const row = this.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM skills WHERE 1 = 1${scope.sql}`,
      ...scope.params,
    );
    return Number(row?.count ?? 0);
  }
}
