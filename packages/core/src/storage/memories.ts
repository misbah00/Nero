import type { MemoryEntry, MemoryKind } from '../types.js';
import { newMemoryId } from '../util/ids.js';
import type { NeroDatabase } from './database.js';

interface MemoryRow {
  id: string;
  kind: string;
  content: string;
  tags: string;
  source_session: string | null;
  importance: number;
  embedding: string | null;
  created_at: string;
  last_used_at: string | null;
  use_count: number;
  rank?: number;
}

const KINDS = new Set<MemoryKind>(['fact', 'preference', 'episode', 'project', 'goal']);

function rowToMemory(row: MemoryRow): MemoryEntry {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags) as unknown;
    if (Array.isArray(parsed)) tags = parsed.filter((tag): tag is string => typeof tag === 'string');
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    kind: KINDS.has(row.kind as MemoryKind) ? (row.kind as MemoryKind) : 'fact',
    content: row.content,
    tags,
    sourceSession: row.source_session ?? undefined,
    importance: Number(row.importance),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? undefined,
    useCount: Number(row.use_count),
    score: row.rank !== undefined ? Math.max(0, -Number(row.rank)) : undefined,
  };
}

export interface NewMemoryInput {
  content: string;
  kind?: MemoryKind;
  tags?: string[];
  sourceSession?: string;
  importance?: number;
}

/** Build a safe FTS5 boolean query from arbitrary user input. */
export function ftsQuery(query: string): string {
  const tokens = query
    .toLowerCase()
    .match(/[\p{L}\p{N}_-]{2,}/gu)
    ?.filter((token) => !['the', 'and', 'that', 'with', 'from', 'this', 'what', 'have'].includes(token))
    .slice(0, 12);
  if (!tokens || tokens.length === 0) return '';
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"*`).join(' OR ');
}

export class MemoryStore {
  constructor(private readonly db: NeroDatabase) {}

  insert(input: NewMemoryInput): MemoryEntry {
    const id = newMemoryId();
    const now = new Date().toISOString();
    const tags = input.tags ?? [];
    const kind = input.kind ?? 'fact';
    const importance = Math.min(Math.max(input.importance ?? 0.5, 0), 1);
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO memories (id, kind, content, tags, source_session, importance, created_at, use_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        id,
        kind,
        input.content,
        JSON.stringify(tags),
        input.sourceSession ?? null,
        importance,
        now,
      );
      this.db.run(
        'INSERT INTO memories_fts (memory_id, content, tags) VALUES (?, ?, ?)',
        id,
        input.content,
        tags.join(' '),
      );
    });
    return {
      id,
      kind,
      content: input.content,
      tags,
      sourceSession: input.sourceSession,
      importance,
      createdAt: now,
      useCount: 0,
    };
  }

  setEmbedding(id: string, embedding: number[]): void {
    this.db.run('UPDATE memories SET embedding = ? WHERE id = ?', JSON.stringify(embedding), id);
  }

  get(id: string): MemoryEntry | undefined {
    const row = this.db.get<MemoryRow>('SELECT * FROM memories WHERE id = ?', id);
    return row ? rowToMemory(row) : undefined;
  }

  getMany(ids: string[]): MemoryEntry[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db.all<MemoryRow>(`SELECT * FROM memories WHERE id IN (${placeholders})`, ...ids);
    const byId = new Map(rows.map((row) => [row.id, rowToMemory(row)]));
    return ids.map((id) => byId.get(id)).filter((entry): entry is MemoryEntry => Boolean(entry));
  }

  list(options: { kind?: MemoryKind; limit?: number; offset?: number } = {}): MemoryEntry[] {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const offset = Math.max(options.offset ?? 0, 0);
    const rows = options.kind
      ? this.db.all<MemoryRow>(
          'SELECT * FROM memories WHERE kind = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
          options.kind,
          limit,
          offset,
        )
      : this.db.all<MemoryRow>(
          'SELECT * FROM memories ORDER BY created_at DESC LIMIT ? OFFSET ?',
          limit,
          offset,
        );
    return rows.map(rowToMemory);
  }

  searchKeyword(query: string, limit = 20): MemoryEntry[] {
    const match = ftsQuery(query);
    if (!match) return this.listLike(query, limit);
    try {
      const rows = this.db.all<MemoryRow>(
        `SELECT m.*, bm25(memories_fts) AS rank
         FROM memories_fts f JOIN memories m ON m.id = f.memory_id
         WHERE memories_fts MATCH ?
         ORDER BY rank LIMIT ?`,
        match,
        limit,
      );
      return rows.map(rowToMemory);
    } catch {
      return this.listLike(query, limit);
    }
  }

  private listLike(query: string, limit: number): MemoryEntry[] {
    const cleaned = query.trim();
    if (cleaned.length < 2) return [];
    const rows = this.db.all<MemoryRow>(
      `SELECT * FROM memories WHERE content LIKE ? COLLATE NOCASE OR tags LIKE ? COLLATE NOCASE
       ORDER BY importance DESC, created_at DESC LIMIT ?`,
      `%${cleaned}%`,
      `%${cleaned}%`,
      limit,
    );
    return rows.map((row) => ({ ...rowToMemory(row), score: 0.25 }));
  }

  withEmbeddings(limit = 2000): Array<{ entry: MemoryEntry; embedding: number[] }> {
    const rows = this.db.all<MemoryRow>(
      'SELECT * FROM memories WHERE embedding IS NOT NULL ORDER BY created_at DESC LIMIT ?',
      limit,
    );
    const output: Array<{ entry: MemoryEntry; embedding: number[] }> = [];
    for (const row of rows) {
      if (!row.embedding) continue;
      try {
        const embedding = JSON.parse(row.embedding) as unknown;
        if (Array.isArray(embedding) && embedding.every((value) => typeof value === 'number')) {
          output.push({ entry: rowToMemory(row), embedding: embedding as number[] });
        }
      } catch {
        // skip corrupt embeddings
      }
    }
    return output;
  }

  markUsed(ids: string[]): void {
    if (ids.length === 0) return;
    const now = new Date().toISOString();
    const placeholders = ids.map(() => '?').join(',');
    this.db.run(
      `UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id IN (${placeholders})`,
      now,
      ...ids,
    );
  }

  update(id: string, patch: { content?: string; tags?: string[] }): MemoryEntry | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    const content = patch.content !== undefined ? patch.content.trim() : existing.content;
    const tags = patch.tags !== undefined ? patch.tags : existing.tags;
    this.db.transaction(() => {
      this.db.run(
        'UPDATE memories SET content = ?, tags = ? WHERE id = ?',
        content,
        JSON.stringify(tags),
        id,
      );
      this.db.run('DELETE FROM memories_fts WHERE memory_id = ?', id);
      this.db.run(
        'INSERT INTO memories_fts (memory_id, content, tags) VALUES (?, ?, ?)',
        id,
        content,
        tags.join(' '),
      );
    });
    return this.get(id);
  }

  getTags(): string[] {
    const rows = this.db.all<{ tags: string }>('SELECT tags FROM memories');
    const tagSet = new Set<string>();
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.tags) as unknown;
        if (Array.isArray(parsed)) {
          for (const t of parsed) {
            if (typeof t === 'string' && t.trim()) tagSet.add(t.trim());
          }
        }
      } catch {
        // ignore
      }
    }
    return [...tagSet].sort();
  }

  delete(id: string): boolean {
    return this.db.transaction(() => {
      this.db.run('DELETE FROM memories_fts WHERE memory_id = ?', id);
      const result = this.db.run('DELETE FROM memories WHERE id = ?', id);
      return result.changes > 0;
    });
  }

  count(): number {
    const row = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM memories');
    return Number(row?.count ?? 0);
  }
}
