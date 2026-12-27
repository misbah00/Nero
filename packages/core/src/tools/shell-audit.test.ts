import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDestructiveCommand } from './shell-hygiene.js';

describe('destructive command audit', () => {
  it('snapshots referenced workspace files and appends rollback to CHANGES.md', async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), 'nero-shell-audit-'));
    try {
      writeFileSync(path.join(workspace, 'config.php'), '<?php $db="orig";');
      const audit = await recordDestructiveCommand({
        workspace,
        command: 'rm -rf config.php',
        reason: 'recursive/forced delete',
      });
      expect(audit.snapshots).toHaveLength(1);
      expect(audit.snapshots[0]!.file).toBe('config.php');
      const backup = path.join(workspace, 'loot', audit.target, audit.snapshots[0]!.backup);
      expect(existsSync(backup)).toBe(true);
      expect(readFileSync(backup, 'utf8')).toBe('<?php $db="orig";');
      const changes = readFileSync(path.join(workspace, 'loot', audit.target, 'CHANGES.md'), 'utf8');
      expect(changes).toContain('Cara balik');
      expect(changes).toContain('rm -rf config.php');
      expect(changes).toContain(backup.split(path.sep).slice(-2).join('/'));
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
