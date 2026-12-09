import React, { useCallback, useEffect, useState } from 'react';
import type { Skill } from '@nero/core';
import { Markdown } from '../components/Markdown';

export function SkillsView({ onChanged }: { onChanged: () => void }): React.ReactElement {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Skill | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', tags: '', content: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = query.trim() ? await window.nero.skills.search(query.trim(), 50) : await window.nero.skills.list();
      setSkills(list);
      if (selected) {
        const refreshed = await window.nero.skills.get(selected.name);
        setSelected(refreshed ?? null);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, [query, selected?.name]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  async function open(skill: Skill): Promise<void> {
    const full = await window.nero.skills.get(skill.name);
    setSelected(full ?? skill);
  }

  async function remove(skill: Skill): Promise<void> {
    await window.nero.skills.delete(skill.name);
    if (selected?.name === skill.name) setSelected(null);
    await load();
    onChanged();
  }

  async function refresh(): Promise<void> {
    await window.nero.skills.refresh();
    await load();
    onChanged();
  }

  async function create(): Promise<void> {
    if (!form.name.trim() || !form.description.trim() || !form.content.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await window.nero.skills.create({
        name: form.name.trim(),
        description: form.description.trim(),
        content: form.content.trim(),
        tags: form.tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      });
      setForm({ name: '', description: '', tags: '', content: '' });
      setShowCreate(false);
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>Skills</h1>
          <p>
            Reusable Markdown guides Nero writes after complex workflows and loads automatically when relevant. Every skill is a
            <code> SKILL.md</code> file in your Nero home.
          </p>
        </div>
        <div className="head-actions">
          <button className="button" onClick={() => void refresh()} disabled={loading}>
            Re-index
          </button>
          <button className="button primary" onClick={() => setShowCreate((value) => !value)}>
            {showCreate ? 'Cancel' : 'New skill'}
          </button>
        </div>
      </header>

      {error ? <div className="alert error">{error}</div> : null}

      {showCreate ? (
        <section className="card">
          <div className="card-title">Create a skill</div>
          <div className="form-grid">
            <label>
              Name
              <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Deploy a Node service to Fly.io" />
            </label>
            <label>
              Tags
              <input value={form.tags} onChange={(event) => setForm({ ...form, tags: event.target.value })} placeholder="deploy, node, fly" />
            </label>
          </div>
          <label className="stack">
            When to use
            <input
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="Use when deploying or updating a Node.js service on Fly.io."
            />
          </label>
          <label className="stack">
            Markdown guide
            <textarea
              className="input-area code"
              rows={12}
              value={form.content}
              onChange={(event) => setForm({ ...form, content: event.target.value })}
              placeholder={'## When to use\n…\n\n## Prerequisites\n…\n\n## Steps\n1. …\n\n## Verification\n…\n\n## Pitfalls\n…'}
            />
          </label>
          <div className="form-row end">
            <button className="button primary" disabled={saving} onClick={() => void create()}>
              {saving ? 'Creating…' : 'Create skill'}
            </button>
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="form-row">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search skills…" />
          <button className="button" onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </section>

      <div className={`split ${selected ? 'with-detail' : ''}`}>
        <section className="card">
          <div className="card-title">
            Installed <span className="count">{skills.length}</span>
          </div>
          {skills.length === 0 && !loading ? (
            <div className="empty-note">No skills yet. Nero creates them automatically after reusable multi-step tasks.</div>
          ) : (
            <ul className="list selectable">
              {skills.map((skill) => (
                <li
                  key={skill.id}
                  className={`list-item ${selected?.id === skill.id ? 'active' : ''}`}
                  onClick={() => void open(skill)}
                >
                  <span className={`tag source-${skill.source}`}>{skill.source}</span>
                  <div className="list-main">
                    <div className="skill-name">{skill.name}</div>
                    <div className="skill-desc">{skill.description}</div>
                    <div className="list-meta">
                      {skill.tags.length ? `${skill.tags.join(', ')} · ` : ''}
                      {skill.uses} use{skill.uses === 1 ? '' : 's'}
                    </div>
                  </div>
                  <button
                    className="icon-button danger"
                    title="Delete skill"
                    onClick={(event) => {
                      event.stopPropagation();
                      void remove(skill);
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {selected ? (
          <section className="card detail">
            <div className="detail-head">
              <div>
                <div className="card-title">{selected.name}</div>
                <div className="list-meta">{selected.path}</div>
              </div>
              <button className="icon-button" onClick={() => setSelected(null)} title="Close">
                ×
              </button>
            </div>
            <Markdown text={selected.content} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
