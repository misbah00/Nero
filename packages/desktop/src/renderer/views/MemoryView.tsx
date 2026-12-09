import React, { useCallback, useEffect, useState } from 'react';
import type { MemoryEntry, MemoryKind } from '@nero/core';

const KINDS: MemoryKind[] = ['fact', 'preference', 'episode', 'project', 'goal'];

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function MemoryView({ onChanged }: { onChanged: () => void }): React.ReactElement {
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [userText, setUserText] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<MemoryKind | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [newKind, setNewKind] = useState<MemoryKind>('fact');
  const [tags, setTags] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, model] = await Promise.all([
        query.trim()
          ? window.nero.memory.search(query.trim(), 50)
          : window.nero.memory.list({ limit: 100, kind: kind || undefined }),
        window.nero.memory.userModelText(),
      ]);
      setEntries(list);
      setUserText(model);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, [query, kind]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(): Promise<void> {
    if (!content.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await window.nero.memory.add(content.trim(), {
        kind: newKind,
        tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      });
      setContent('');
      setTags('');
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: MemoryEntry): Promise<void> {
    await window.nero.memory.delete(entry.id);
    await load();
    onChanged();
  }

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>Memory</h1>
          <p>Durable facts, preferences and project decisions retrieved across sessions. Stored locally in SQLite with full-text and optional semantic search.</p>
        </div>
      </header>

      {error ? <div className="alert error">{error}</div> : null}

      <section className="card">
        <div className="card-title">Add a memory</div>
        <textarea
          className="input-area"
          rows={2}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          placeholder="e.g. The user prefers pnpm workspaces and Vitest for new TypeScript projects."
        />
        <div className="form-row">
          <label>
            Kind
            <select value={newKind} onChange={(event) => setNewKind(event.target.value as MemoryKind)}>
              {KINDS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tags
            <input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="typescript, workflow" />
          </label>
          <button className="button primary" onClick={() => void add()} disabled={saving || !content.trim()}>
            {saving ? 'Saving…' : 'Remember'}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-title">Search</div>
        <div className="form-row">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search memories semantically or by keyword…"
          />
          <select value={kind} onChange={(event) => setKind(event.target.value as MemoryKind | '')} disabled={Boolean(query.trim())}>
            <option value="">All kinds</option>
            {KINDS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <button className="button" onClick={() => void load()} disabled={loading}>
            {loading ? 'Searching…' : 'Refresh'}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-title">
          {query ? `Results for “${query}”` : 'Stored memories'} <span className="count">{entries.length}</span>
        </div>
        {entries.length === 0 && !loading ? (
          <div className="empty-note">Nothing here yet. Nero learns automatically from conversations.</div>
        ) : (
          <ul className="list">
            {entries.map((entry) => (
              <li key={entry.id} className="list-item">
                <span className={`tag kind-${entry.kind}`}>{entry.kind}</span>
                <div className="list-main">
                  <div>{entry.content}</div>
                  <div className="list-meta">
                    {entry.tags.length ? `tags: ${entry.tags.join(', ')} · ` : ''}
                    {formatDate(entry.createdAt)}
                    {typeof entry.score === 'number' ? ` · score ${entry.score.toFixed(2)}` : ''}
                  </div>
                </div>
                <button className="icon-button danger" title="Delete memory" onClick={() => void remove(entry)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="card-title">User model</div>
        <p className="card-note">
          A structured profile Nero maintains and injects into context. Mirrored to <code>USER.md</code> in the Nero home directory.
        </p>
        <pre className="user-model">{userText || 'The user model is empty so far.'}</pre>
      </section>
    </div>
  );
}
