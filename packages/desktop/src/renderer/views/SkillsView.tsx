import React, { useCallback, useEffect, useState } from 'react';
import type { Skill } from '@nero/core';
import { Markdown } from '../components/Markdown';

export function SkillsView(props: {
  onChanged: () => void;
  currentSkillIds: string[];
  onTogglePin: (skill: Skill) => Promise<void>;
}): React.ReactElement {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Skill | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<'all' | 'imported' | 'manual' | 'auto'>('all');
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', tags: '', content: '' });
  const [saving, setSaving] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importForm, setImportForm] = useState({ url: '', file: '' });
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');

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
    props.onChanged();
  }

  async function refresh(): Promise<void> {
    await window.nero.skills.refresh();
    await load();
    props.onChanged();
  }

  async function toggleEnabled(skill: Skill): Promise<void> {
    try {
      const updated = await window.nero.skills.setEnabled(skill.name, !skill.enabled);
      setNotice(updated?.enabled ? `Enabled “${updated.name}”.` : `Disabled “${skill.name}”.`);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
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
      props.onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  async function runImport(): Promise<void> {
    if (!importForm.url.trim() && !importForm.file.trim()) {
      setError('Provide a URL or a local path to a SKILL.md file or directory.');
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const imported = await window.nero.skills.import({
        url: importForm.url.trim() || undefined,
        file: importForm.file.trim() || undefined,
        overwrite: true,
      });
      setNotice(`Imported ${imported.length} skill${imported.length === 1 ? '' : 's'}: ${imported.map((s) => s.name).join(', ')}`);
      setImportForm({ url: '', file: '' });
      setShowImport(false);
      await load();
      props.onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>Skills</h1>
          <p>
            Reusable Markdown guides Nero writes or imports. Any number can be installed; enabled skills compete for relevance,
            while pinned skills are always injected into the current conversation.
          </p>
        </div>
        <div className="head-actions">
          <button className="button" onClick={() => void refresh()} disabled={loading}>
            Re-index
          </button>
          <button className="button" onClick={() => { setShowImport((value) => !value); setShowCreate(false); }}>
            {showImport ? 'Cancel import' : 'Import skill'}
          </button>
          <button className="button primary" onClick={() => { setShowCreate((value) => !value); setShowImport(false); }}>
            {showCreate ? 'Cancel' : 'New skill'}
          </button>
        </div>
      </header>

      {error ? <div className="alert error">{error}</div> : null}
      {notice ? <div className="card-note" role="status">{notice}</div> : null}

      {showImport ? (
        <section className="card">
          <div className="card-title">Import someone else’s skill</div>
          <p className="card-note">
            Paste a raw Markdown/SKILL.md URL, or a local file/directory path from a cloned skills repo. Nero copies the guide
            into your own skills folder, so it keeps working offline. Front matter (<code>name</code>, <code>description</code>,
            <code>tags</code>) is respected.
          </p>
          <div className="form-grid">
            <label>
              URL
              <input
                value={importForm.url}
                onChange={(event) => setImportForm((form) => ({ ...form, url: event.target.value }))}
                placeholder="https://raw.githubusercontent.com/…/SKILL.md"
              />
            </label>
            <label>
              Local file or directory
              <input
                value={importForm.file}
                onChange={(event) => setImportForm((form) => ({ ...form, file: event.target.value }))}
                placeholder="~/code/awesome-skills/deploy-fly"
              />
            </label>
          </div>
          <div className="form-row end">
            <button className="button primary" disabled={importing} onClick={() => void runImport()}>
              {importing ? 'Importing…' : 'Import'}
            </button>
          </div>
        </section>
      ) : null}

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
          <select value={category} onChange={(event) => setCategory(event.target.value as any)}>
            <option value="all">All categories</option>
            <option value="imported">Imported</option>
            <option value="manual">Manual</option>
            <option value="auto">Auto</option>
          </select>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search skills…" />
          <button className="button" onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        <p className="card-note">
          Pinned to this conversation: {props.currentSkillIds.length === 0 ? 'none' : `${props.currentSkillIds.length} skill(s)`}.
          Pin/unpin with the ◉ button; disabled skills stay installed but are never injected.
        </p>
      </section>

      <div className={`split ${selected ? 'with-detail' : ''}`}>
        <section className="card">
          <div className="card-title">
            Installed <span className="count">{skills.filter(s => category === 'all' || s.source === category).length}</span>
          </div>
          {skills.filter(s => category === 'all' || s.source === category).length === 0 && !loading ? (
            <div className="empty-note">No skills yet. Nero creates them automatically after reusable multi-step tasks, or import one above.</div>
          ) : (
            <ul className="list selectable">
              {skills.filter(s => category === 'all' || s.source === category).map((skill) => {
                const pinned = props.currentSkillIds.includes(skill.id);
                return (
                  <li
                    key={skill.id}
                    className={`list-item ${selected?.id === skill.id ? 'active' : ''} ${skill.enabled ? '' : 'disabled'}`}
                    onClick={() => void open(skill)}
                  >
                    <span className={`tag source-${skill.source}`}>{skill.source}</span>
                    <div className="list-main">
                      <div className="skill-name">
                        {skill.name}
                        {pinned ? <span className="pin-badge" title="Pinned to this session">◉ pinned</span> : null}
                        {skill.enabled ? null : <span className="off-badge">disabled</span>}
                        {skill.available ? null : (
                          <span className="off-badge" title={`Only applies in the ${skill.profile} profile`}>
                            {skill.profile} only
                          </span>
                        )}
                      </div>
                      <div className="skill-desc">{skill.description}</div>
                      <div className="list-meta">
                        {skill.tags.length ? `${skill.tags.join(', ')} · ` : ''}
                        {skill.uses} use{skill.uses === 1 ? '' : 's'}
                        {skill.origin ? ` · imported` : ''}
                      </div>
                    </div>
                    <button
                      className={`icon-button ${pinned ? 'pinned' : ''}`}
                      title={pinned ? 'Unpin from current conversation' : 'Pin to current conversation'}
                      disabled={!skill.enabled}
                      onClick={(event) => {
                        event.stopPropagation();
                        void props.onTogglePin(skill);
                      }}
                    >
                      ◉
                    </button>
                    <button
                      className="icon-button"
                      title={skill.enabled ? 'Disable skill' : 'Enable skill'}
                      onClick={(event) => {
                        event.stopPropagation();
                        void toggleEnabled(skill);
                      }}
                    >
                      {skill.enabled ? '◼' : '▷'}
                    </button>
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
                );
              })}
            </ul>
          )}
        </section>

        {selected ? (
          <section className="card detail">
            <div className="detail-head">
              <div>
                <div className="card-title">{selected.name}</div>
                <div className="list-meta">
                  {selected.path}
                  {selected.origin ? ` · imported from ${selected.origin}` : ''}
                </div>
              </div>
              <button className="icon-button" onClick={() => setSelected(null)} title="Close">
                ×
              </button>
            </div>
            <div className="form-row">
              <button className="button small ghost" onClick={() => void toggleEnabled(selected)}>
                {selected.enabled ? 'Disable' : 'Enable'}
              </button>
              <button
                className="button small ghost"
                disabled={!selected.enabled}
                onClick={() => void props.onTogglePin(selected)}
              >
                {props.currentSkillIds.includes(selected.id) ? 'Unpin from session' : 'Pin to session'}
              </button>
            </div>
            <Markdown text={selected.content} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
