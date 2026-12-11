import type { ApprovalAction, ApprovalRule } from '../types.js';
import type { NeroDatabase } from './database.js';

interface ApprovalRuleRow {
  id: string;
  scope: string;
  subject: string;
  rule_key: string;
  action: string;
  summary: string;
  created_at: string;
}

function rowToRule(row: ApprovalRuleRow): ApprovalRule {
  return {
    id: row.id,
    scope: row.scope === 'project' ? 'project' : 'session',
    subject: row.subject,
    key: row.rule_key,
    action: row.action as ApprovalAction,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

export class ApprovalRuleStore {
  constructor(private readonly db: NeroDatabase) {}

  match(scope: 'session' | 'project', subject: string, key: string): ApprovalRule | undefined {
    const row = this.db.get<ApprovalRuleRow>(
      'SELECT * FROM approval_rules WHERE scope = ? AND subject = ? AND rule_key = ? LIMIT 1',
      scope,
      subject,
      key,
    );
    return row ? rowToRule(row) : undefined;
  }

  add(rule: ApprovalRule): ApprovalRule {
    this.db.run(
      `INSERT INTO approval_rules (id, scope, subject, rule_key, action, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, subject, rule_key) DO UPDATE SET
         action = excluded.action,
         summary = excluded.summary,
         created_at = excluded.created_at`,
      rule.id,
      rule.scope,
      rule.subject,
      rule.key,
      rule.action,
      rule.summary,
      rule.createdAt,
    );
    return rule;
  }

  list(subject?: { scope: 'session' | 'project'; subject: string }): ApprovalRule[] {
    const rows = subject
      ? this.db.all<ApprovalRuleRow>(
          'SELECT * FROM approval_rules WHERE scope = ? AND subject = ? ORDER BY created_at DESC',
          subject.scope,
          subject.subject,
        )
      : this.db.all<ApprovalRuleRow>('SELECT * FROM approval_rules ORDER BY created_at DESC');
    return rows.map(rowToRule);
  }

  clear(idOrSubject: { id?: string; scope?: 'session' | 'project'; subject?: string }): number {
    if (idOrSubject.id) {
      return this.db.run('DELETE FROM approval_rules WHERE id = ?', idOrSubject.id).changes;
    }
    if (idOrSubject.scope && idOrSubject.subject) {
      return this.db.run(
        'DELETE FROM approval_rules WHERE scope = ? AND subject = ?',
        idOrSubject.scope,
        idOrSubject.subject,
      ).changes;
    }
    return this.db.run('DELETE FROM approval_rules').changes;
  }

  count(): number {
    const row = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM approval_rules');
    return Number(row?.count ?? 0);
  }
}
