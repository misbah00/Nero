import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

export type DbParam = null | number | bigint | string | Uint8Array;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  workspace TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'build',
  profile TEXT,
  skill_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  attachments TEXT,
  tool_calls TEXT,
  tool_call_id TEXT,
  name TEXT,
  reasoning TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'fact',
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  source_session TEXT,
  profile TEXT NOT NULL DEFAULT 'shared',
  importance REAL NOT NULL DEFAULT 0.5,
  embedding TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(kind, created_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  memory_id UNINDEXED,
  content,
  tags
);

CREATE TABLE IF NOT EXISTS user_model (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_model_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL,
  path TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  enabled INTEGER NOT NULL DEFAULT 1,
  origin TEXT,
  profile TEXT NOT NULL DEFAULT 'shared',
  embedding TEXT,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skills_name ON skills(name);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  prompt TEXT NOT NULL,
  channel TEXT NOT NULL,
  target TEXT,
  workspace TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'plan',
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run TEXT,
  last_run TEXT,
  last_status TEXT,
  last_result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  provider TEXT,
  model TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  workspace TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  backup_path TEXT,
  existed INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  UNIQUE(run_id, file_path)
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_session ON checkpoints(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS approval_rules (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  rule_key TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(scope, subject, rule_key)
);
CREATE INDEX IF NOT EXISTS idx_approval_rules_subject ON approval_rules(scope, subject);
`;

export class NeroDatabase {
  readonly db: DatabaseSync;
  private readonly statementCache = new Map<string, StatementSync>();

  constructor(readonly file: string) {
    if (file !== ':memory:') {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.migrate();
    this.db.exec('PRAGMA user_version = 1;');
  }

  /** Idempotent column additions for databases created before a feature landed. */
  private migrate(): void {
    const addColumn = (table: string, column: string, definition: string) => {
      const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!rows.some((row) => row.name === column)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };
    addColumn('sessions', 'skill_ids', `TEXT NOT NULL DEFAULT '[]'`);
    addColumn('sessions', 'profile', 'TEXT');
    addColumn('messages', 'attachments', 'TEXT');
    addColumn('skills', 'enabled', 'INTEGER NOT NULL DEFAULT 1');
    addColumn('skills', 'origin', 'TEXT');
    addColumn('memories', 'profile', `TEXT NOT NULL DEFAULT 'shared'`);
    addColumn('skills', 'profile', `TEXT NOT NULL DEFAULT 'shared'`);
    addColumn('checkpoints', 'workspace', `TEXT NOT NULL DEFAULT ''`);
  }

  private statement(sql: string): StatementSync {
    let stmt = this.statementCache.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.statementCache.set(sql, stmt);
    }
    return stmt;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  run(sql: string, ...params: DbParam[]): { changes: number; lastInsertRowid: number | bigint } {
    const result = this.statement(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  get<T>(sql: string, ...params: DbParam[]): T | undefined {
    return this.statement(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: DbParam[]): T[] {
    return this.statement(sql).all(...params) as T[];
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failures
      }
      throw error;
    }
  }

  close(): void {
    this.statementCache.clear();
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }
}
