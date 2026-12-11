import React, { useCallback, useEffect, useState } from 'react';
import type { MemoryEntry, MemoryKind } from '@nero/core';

const KINDS: MemoryKind[] = ['fact', 'preference', 'episode', 'project', 'goal'];

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function MemoryView({ onChanged }: { onChanged: () => void }): React.ReactElement {
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [activeTag, setActiveTag] = useState('');
  const [userText, setUserText] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<MemoryKind | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [newKind, setNewKind] = useState<MemoryKind>('fact');
  const [tagsInput, setTagsInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editTags, setEditTags] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, model, allTags] = await Promise.all([
        query.trim()
          ? window.nero.memory.search(query.trim(), 50)
          : window.nero.memory.list({ limit: 100, kind: kind || undefined }),
        window.nero.memory.userModelText(),
        window.nero.memory.getTags(),
      ]);
      setEntries(list);
      setUserText(model);
      setTags(allTags);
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
        tags: tagsInput.split(',').map((tag) => tag.trim()).filter(Boolean),
      });
      setContent('');
      setTagsInput('');
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  function startEdit(entry: MemoryEntry): void {
    setEditingId(entry.id);
    setEditContent(entry.content);
    setEditTags(entry.tags.join(', '));
  }

  async function saveEdit(entry: MemoryEntry): Promise<void> {
    if (!editContent.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await window.nero.memory.update(entry.id, {
        content: editContent.trim(),
        tags: editTags.split(',').map((tag) => tag.trim()).filter(Boolean),
      });
      setEditingId('');
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  const visible = activeTag ? entries.filter((entry) => entry.tags.includes(activeTag)) : entries;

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
            <input value={tagsInput} onChange={(event) => setTagsInput(event.target.value)} placeholder="typescript, workflow" />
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
        {tags.length > 0 ? (
          <div className="tag-cloud">
            <button className={`chip ${activeTag ? '' : 'active'}`} onClick={() => setActiveTag('')}>
              all
            </button>
            {tags.slice(0, 40).map((tag) => (
              <button
                key={tag}
                className={`chip ${activeTag === tag ? 'active' : ''}`}
                onClick={() => setActiveTag(activeTag === tag ? '' : tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="card-title">
          {query ? `Results for “${query}”` : activeTag ? `Memories tagged “${activeTag}”` : 'Stored memories'}{' '}
          <span className="count">{visible.length}</span>
        </div>
        {visible.length === 0 && !loading ? (
          <div className="empty-note">Nothing here yet. Nero learns automatically from conversations.</div>
        ) : (
          <ul className="list">
            {visible.map((entry) => (
              <li key={entry.id} className="list-item memory-item">
                <span className={`tag kind-${entry.kind}`}>{entry.kind}</span>
                <div className="list-main">
                  {editingId === entry.id ? (
                    <div className="memory-edit">
                      <textarea
                        className="input-area"
                        rows={3}
                        value={editContent}
                        onChange={(event) => setEditContent(event.target.value)}
                      />
                      <input
                        value={editTags}
                        onChange={(event) => setEditTags(event.target.value)}
                        placeholder="tags, comma separated"
                      />
                      <div className="form-row end">
                        <button className="button small ghost" onClick={() => setEditingId('')}>
                          Cancel
                        </button>
                        <button className="button small primary" disabled={saving} onClick={() => void saveEdit(entry)}>
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div>{entry.content}</div>
                      <div className="list-meta">
                        {entry.tags.length ? `tags: ${entry.tags.join(', ')} · ` : ''}
                        {formatDate(entry.createdAt)}
                        {typeof entry.score === 'number' ? ` · score ${entry.score.toFixed(2)}` : ''}
                      </div>
                    </>
                  )}
                </div>
                {editingId === entry.id ? null : (
                  <button className="icon-button" title="Edit memory" onClick={() => startEdit(entry)}>
                    ✎
                  </button>
                )}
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
