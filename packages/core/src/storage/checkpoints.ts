import type { NeroDatabase } from './database.js';

export interface CheckpointRow {
  id: string;
  session_id: string;
  run_id: string;
  workspace: string;
  file_path: string;
  relative_path: string;
  backup_path: string | null;
  existed: number;
  created_at: string;
  undone_at: string | null;
}

export interface AddCheckpointInput {
  id: string;
  sessionId: string;
  runId: string;
  workspace: string;
  filePath: string;
  relativePath: string;
  backupPath?: string;
  existed: boolean;
  createdAt: string;
}

export class CheckpointStore {
  constructor(private readonly db: NeroDatabase) {}

  has(runId: string, filePath: string): boolean {
    const row = this.db.get<{ id: string }>(
      'SELECT id FROM checkpoints WHERE run_id = ? AND file_path = ? LIMIT 1',
      runId,
      filePath,
    );
    return Boolean(row);
  }

  add(input: AddCheckpointInput): void {
    this.db.run(
      `INSERT OR IGNORE INTO checkpoints
        (id, session_id, run_id, workspace, file_path, relative_path, backup_path, existed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.sessionId,
      input.runId,
      input.workspace,
      input.filePath,
      input.relativePath,
      input.backupPath ?? null,
      input.existed ? 1 : 0,
      input.createdAt,
    );
  }

  latestRun(sessionId: string): string | undefined {
    const row = this.db.get<{ run_id: string }>(
      `SELECT run_id FROM checkpoints
       WHERE session_id = ? AND undone_at IS NULL
       GROUP BY run_id
       ORDER BY MIN(created_at) DESC
       LIMIT 1`,
      sessionId,
    );
    return row?.run_id;
  }

  listRun(runId: string): CheckpointRow[] {
    return this.db.all<CheckpointRow>(
      'SELECT * FROM checkpoints WHERE run_id = ? ORDER BY created_at ASC',
      runId,
    );
  }

  runExists(runId: string): boolean {
    const row = this.db.get<{ id: string }>('SELECT id FROM checkpoints WHERE run_id = ? LIMIT 1', runId);
    return Boolean(row);
  }

  markRunUndone(runId: string, when: string): void {
    this.db.run('UPDATE checkpoints SET undone_at = ? WHERE run_id = ?', when, runId);
  }

  runsBeyond(sessionId: string, keep: number): string[] {
    const rows = this.db.all<{ run_id: string }>(
      `SELECT run_id FROM checkpoints
       WHERE session_id = ?
       GROUP BY run_id
       ORDER BY MIN(created_at) DESC
       LIMIT -1 OFFSET ?`,
      sessionId,
      keep,
    );
    return rows.map((row) => row.run_id);
  }

  runsForSession(sessionId: string): string[] {
    const rows = this.db.all<{ run_id: string }>(
      'SELECT DISTINCT run_id FROM checkpoints WHERE session_id = ?',
      sessionId,
    );
    return rows.map((row) => row.run_id);
  }

  deleteSession(sessionId: string): void {
    this.db.run('DELETE FROM checkpoints WHERE session_id = ?', sessionId);
  }

  deleteRun(runId: string): void {
    this.db.run('DELETE FROM checkpoints WHERE run_id = ?', runId);
  }
}
