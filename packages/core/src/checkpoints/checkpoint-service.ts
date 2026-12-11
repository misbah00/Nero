import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CheckpointSummary, UndoResult } from '../types.js';
import { newId } from '../util/ids.js';
import type { CheckpointStore } from '../storage/checkpoints.js';

const KEEP_RUNS = 30;

/**
 * File-level snapshots taken immediately before the agent writes a file.
 * Grouped by run so a whole agent turn can be undone as one unit.
 */
export class CheckpointService {
  constructor(
    private readonly store: CheckpointStore,
    private readonly checkpointsDir: string,
    private readonly workspace: string,
  ) {}

  async capture(sessionId: string, runId: string, absolutePath: string, workspace = this.workspace): Promise<void> {
    if (this.store.has(runId, absolutePath)) return;
    const relative = path.relative(workspace, absolutePath) || path.basename(absolutePath);
    const isNewRun = !this.store.runExists(runId);
    let existed = false;
    let backupPath: string | undefined;

    const stat = await fs.promises.stat(absolutePath).catch(() => undefined);
    if (stat?.isFile()) {
      existed = true;
      const runDir = path.join(this.checkpointsDir, runId);
      await fs.promises.mkdir(runDir, { recursive: true });
      const digest = createHash('sha1').update(absolutePath).digest('hex').slice(0, 16);
      backupPath = path.join(runDir, `${digest}.bak`);
      await fs.promises.copyFile(absolutePath, backupPath);
    }

    this.store.add({
      id: newId(),
      sessionId,
      runId,
      workspace,
      filePath: absolutePath,
      relativePath: relative,
      backupPath,
      existed,
      createdAt: new Date().toISOString(),
    });

    if (isNewRun) await this.prune(sessionId);
  }

  lastRun(sessionId: string): CheckpointSummary | undefined {
    const runId = this.store.latestRun(sessionId);
    if (!runId) return undefined;
    const rows = this.store.listRun(runId);
    if (rows.length === 0) return undefined;
    return {
      runId,
      sessionId,
      createdAt: rows.reduce(
        (earliest, row) => (row.created_at < earliest ? row.created_at : earliest),
        rows[0]!.created_at,
      ),
      files: rows.map((row) => row.relative_path),
    };
  }

  async undoLastRun(sessionId: string): Promise<UndoResult | undefined> {
    const summary = this.lastRun(sessionId);
    if (!summary) return undefined;
    const rows = this.store.listRun(summary.runId);
    const restored: string[] = [];
    const failed: Array<{ path: string; error: string }> = [];

    for (const row of rows) {
      try {
        if (row.existed) {
          if (!row.backup_path || !fs.existsSync(row.backup_path)) {
            throw new Error('Backup file is missing.');
          }
          await fs.promises.mkdir(path.dirname(row.file_path), { recursive: true });
          await fs.promises.copyFile(row.backup_path, row.file_path);
        } else {
          await fs.promises.rm(row.file_path, { force: true });
          await this.removeEmptyParents(path.dirname(row.file_path), row.workspace || this.workspace);
        }
        restored.push(row.relative_path);
      } catch (error) {
        failed.push({
          path: row.relative_path,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (failed.length === 0) {
      this.store.markRunUndone(summary.runId, new Date().toISOString());
      await fs.promises.rm(path.join(this.checkpointsDir, summary.runId), { recursive: true, force: true });
    }

    return { runId: summary.runId, files: restored, failed };
  }

  private async prune(sessionId: string): Promise<void> {
    const stale = this.store.runsBeyond(sessionId, KEEP_RUNS);
    for (const runId of stale) {
      this.store.deleteRun(runId);
      await fs.promises.rm(path.join(this.checkpointsDir, runId), { recursive: true, force: true });
    }
  }

  /** Drop checkpoints and backups when a session is deleted. */
  async clearSession(sessionId: string): Promise<void> {
    const runIds = this.store.runsForSession(sessionId);
    this.store.deleteSession(sessionId);
    for (const runId of runIds) {
      await fs.promises.rm(path.join(this.checkpointsDir, runId), { recursive: true, force: true });
    }
  }

  private async removeEmptyParents(start: string, workspace: string): Promise<void> {
    let current = start;
    while (current.startsWith(workspace) && current !== workspace) {
      try {
        const entries = await fs.promises.readdir(current);
        if (entries.length > 0) return;
        await fs.promises.rmdir(current);
      } catch {
        return;
      }
      current = path.dirname(current);
    }
  }
}
