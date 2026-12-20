import type { ChatMessage, Mode, Profile, Session, StoredMessage } from '../types.js';
import { newId, newSessionId } from '../util/ids.js';
import type { NeroDatabase } from './database.js';

interface SessionRow {
  id: string;
  title: string;
  workspace: string;
  mode: string;
  profile: string | null;
  skill_ids: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
  preview?: string | null;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  attachments: string | null;
  tool_calls: string | null;
  tool_call_id: string | null;
  name: string | null;
  reasoning: string | null;
  created_at: string;
}

function rowToProfile(value: string | null | undefined): Profile | undefined {
  return value === 'dev' || value === 'offensive' || value === 'defensive' ? value : undefined;
}

function rowToSession(row: SessionRow): Session {
  let skillIds: string[] = [];
  try {
    const parsed = JSON.parse(row.skill_ids) as unknown;
    if (Array.isArray(parsed)) skillIds = parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    skillIds = [];
  }
  return {
    id: row.id,
    title: row.title,
    workspace: row.workspace,
    mode: (row.mode === 'plan' ? 'plan' : 'build') as Mode,
    profile: rowToProfile(row.profile),
    skillIds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: row.message_count,
    preview: row.preview?.replace(/\s+/g, ' ').trim() || undefined,
  };
}

function rowToMessage(row: MessageRow): StoredMessage {
  let toolCalls: StoredMessage['toolCalls'];
  if (row.tool_calls) {
    try {
      toolCalls = JSON.parse(row.tool_calls) as StoredMessage['toolCalls'];
    } catch {
      toolCalls = undefined;
    }
  }
  let attachments: StoredMessage['attachments'];
  if (row.attachments) {
    try {
      const parsed = JSON.parse(row.attachments) as unknown;
      if (Array.isArray(parsed)) attachments = parsed as StoredMessage['attachments'];
    } catch {
      attachments = undefined;
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role as StoredMessage['role'],
    content: row.content,
    attachments,
    toolCalls,
    toolCallId: row.tool_call_id ?? undefined,
    name: row.name ?? undefined,
    reasoning: row.reasoning ?? undefined,
    createdAt: row.created_at,
  };
}

export interface CreateSessionInput {
  title?: string;
  workspace: string;
  mode?: Mode;
  /** Profile active when the session starts; defaults to `dev`. */
  profile?: Profile;
  id?: string;
}

export class SessionStore {
  constructor(private readonly db: NeroDatabase) {}

  create(input: CreateSessionInput): Session {
    const now = new Date().toISOString();
    const session: Session = {
      id: input.id ?? newSessionId(),
      title: input.title?.trim() || 'New conversation',
      workspace: input.workspace,
      mode: input.mode ?? 'build',
      profile: input.profile,
      skillIds: [],
      createdAt: now,
      updatedAt: now,
    };
    this.db.run(
      `INSERT INTO sessions (id, title, workspace, mode, profile, skill_ids, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      session.id,
      session.title,
      session.workspace,
      session.mode,
      session.profile ?? null,
      JSON.stringify(session.skillIds),
      session.createdAt,
      session.updatedAt,
    );
    return session;
  }

  get(id: string): Session | undefined {
    const row = this.db.get<SessionRow>(
      `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        (SELECT substr(m.content, 1, 140) FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.rowid DESC LIMIT 1) AS preview
       FROM sessions s WHERE s.id = ?`,
      id,
    );
    return row ? rowToSession(row) : undefined;
  }

  latest(workspace?: string): Session | undefined {
    const row = workspace
      ? this.db.get<SessionRow>(
          `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        (SELECT substr(m.content, 1, 140) FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.rowid DESC LIMIT 1) AS preview
           FROM sessions s WHERE s.workspace = ? ORDER BY s.updated_at DESC LIMIT 1`,
          workspace,
        )
      : this.db.get<SessionRow>(
          `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        (SELECT substr(m.content, 1, 140) FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.rowid DESC LIMIT 1) AS preview
           FROM sessions s ORDER BY s.updated_at DESC LIMIT 1`,
        );
    return row ? rowToSession(row) : undefined;
  }

  list(options: { workspace?: string; limit?: number } = {}): Session[] {
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
    const rows = options.workspace
      ? this.db.all<SessionRow>(
          `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        (SELECT substr(m.content, 1, 140) FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.rowid DESC LIMIT 1) AS preview
           FROM sessions s WHERE s.workspace = ? ORDER BY s.updated_at DESC LIMIT ?`,
          options.workspace,
          limit,
        )
      : this.db.all<SessionRow>(
          `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        (SELECT substr(m.content, 1, 140) FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.rowid DESC LIMIT 1) AS preview
           FROM sessions s ORDER BY s.updated_at DESC LIMIT ?`,
          limit,
        );
    return rows.map(rowToSession);
  }

  /** Search session titles and message bodies, showing the matched message as the preview. */
  search(query: string, options: { limit?: number; workspace?: string } = {}): Session[] {
    const needle = query.trim();
    if (!needle) return [];
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const whereWorkspace = options.workspace ? 'AND s.workspace = ?' : '';
    const params: Array<string | number> = [needle, needle, needle];
    if (options.workspace) params.push(options.workspace);
    params.push(limit);

    const rows = this.db.all<SessionRow>(
      `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        COALESCE(
          (SELECT substr(m.content, 1, 160) FROM messages m
            WHERE m.session_id = s.id AND instr(lower(m.content), lower(?)) > 0
            ORDER BY m.rowid DESC LIMIT 1),
          (SELECT substr(m.content, 1, 140) FROM messages m
            WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.rowid DESC LIMIT 1)
        ) AS preview
       FROM sessions s
       WHERE (instr(lower(s.title), lower(?)) > 0
         OR EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND instr(lower(m.content), lower(?)) > 0))
         ${whereWorkspace}
       ORDER BY s.updated_at DESC LIMIT ?`,
      ...params,
    );
    return rows.map(rowToSession);
  }

  update(id: string, patch: { title?: string; mode?: Mode; workspace?: string; skillIds?: string[] }): void {
    const now = new Date().toISOString();
    if (patch.title !== undefined) {
      this.db.run('UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?', patch.title, now, id);
    }
    if (patch.mode !== undefined) {
      this.db.run('UPDATE sessions SET mode = ?, updated_at = ? WHERE id = ?', patch.mode, now, id);
    }
    if (patch.workspace !== undefined) {
      this.db.run('UPDATE sessions SET workspace = ?, updated_at = ? WHERE id = ?', patch.workspace, now, id);
    }
    if (patch.skillIds !== undefined) {
      this.db.run(
        'UPDATE sessions SET skill_ids = ?, updated_at = ? WHERE id = ?',
        JSON.stringify(patch.skillIds),
        now,
        id,
      );
    }
  }

  touch(id: string): void {
    this.db.run('UPDATE sessions SET updated_at = ? WHERE id = ?', new Date().toISOString(), id);
  }

  delete(id: string): void {
    this.db.run('DELETE FROM sessions WHERE id = ?', id);
  }

  appendMessage(sessionId: string, message: ChatMessage): StoredMessage {
    const stored: StoredMessage = {
      ...message,
      id: newId(),
      sessionId,
      createdAt: new Date().toISOString(),
    };
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO messages (id, session_id, role, content, attachments, tool_calls, tool_call_id, name, reasoning, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        stored.id,
        sessionId,
        stored.role,
        stored.content,
        stored.attachments ? JSON.stringify(stored.attachments) : null,
        stored.toolCalls ? JSON.stringify(stored.toolCalls) : null,
        stored.toolCallId ?? null,
        stored.name ?? null,
        stored.reasoning ?? null,
        stored.createdAt,
      );
      this.db.run('UPDATE sessions SET updated_at = ? WHERE id = ?', stored.createdAt, sessionId);
    });
    return stored;
  }

  getMessages(sessionId: string, limit = 400): StoredMessage[] {
    const rows = this.db.all<MessageRow>(
      `SELECT * FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?`,
      sessionId,
      Math.min(Math.max(limit, 1), 5000),
    );
    return rows.reverse().map(rowToMessage);
  }

  countMessages(sessionId: string): number {
    const row = this.db.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM messages WHERE session_id = ?',
      sessionId,
    );
    return Number(row?.count ?? 0);
  }

  deleteEmptySessions(): void {
    this.db.run(
      `DELETE FROM sessions WHERE id NOT IN (SELECT DISTINCT session_id FROM messages)`,
    );
  }
}
