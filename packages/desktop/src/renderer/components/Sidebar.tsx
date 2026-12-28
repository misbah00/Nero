import React from 'react';
import type { EngineStatus, Profile, Session } from '@nero/core';
import { BRAND_ART } from './brand';

export type View = 'chat' | 'memory' | 'skills' | 'schedules' | 'mcp' | 'settings' | 'about';

const NAV: Array<{ id: View; label: string; glyph: string }> = [
  { id: 'chat', label: 'Chat', glyph: '◇' },
  { id: 'memory', label: 'Memory', glyph: '◈' },
  { id: 'skills', label: 'Skills', glyph: '✦' },
  { id: 'schedules', label: 'Schedules', glyph: '◷' },
  { id: 'mcp', label: 'MCP', glyph: '⬡' },
  { id: 'settings', label: 'Settings', glyph: '⚙' },
  { id: 'about', label: 'About', glyph: 'ⓘ' },
];

function relativeTime(iso: string): string {
  const date = new Date(iso);
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return date.toLocaleDateString();
}

function groupSessions(sessions: Session[]): Array<{ label: string; items: Session[] }> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 7 * 86_400_000;
  const buckets: Array<{ label: string; items: Session[] }> = [
    { label: 'Today', items: [] },
    { label: 'Yesterday', items: [] },
    { label: 'Previous 7 days', items: [] },
    { label: 'Older', items: [] },
  ];
  for (const session of sessions) {
    const time = new Date(session.updatedAt).getTime();
    if (time >= startOfToday) buckets[0]!.items.push(session);
    else if (time >= startOfYesterday) buckets[1]!.items.push(session);
    else if (time >= startOfWeek) buckets[2]!.items.push(session);
    else buckets[3]!.items.push(session);
  }
  return buckets.filter((bucket) => bucket.items.length > 0);
}

export function Sidebar(props: {
  view: View;
  onView: (view: View) => void;
  sessions: Session[];
  currentSessionId?: string;
  runningSessionId?: string | null;
  onSelect: (session: Session) => void;
  onNew: () => void;
  onDelete: (session: Session) => void;
  status: EngineStatus;
  profile: Profile;
}): React.ReactElement {
  const counts: Record<View, string | undefined> = {
    chat: String(props.sessions.length),
    memory: String(props.status.memories),
    skills: String(props.status.skills),
    schedules: String(props.status.schedules),
    mcp: String(props.status.mcp.length),
    settings: undefined,
    about: undefined,
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <span
          className={`brand-mark brand-mark-${props.profile}`}
          role="img"
          aria-label={`Nero ${props.profile} crest`}
          style={{ backgroundImage: `url(${BRAND_ART[props.profile]})` }}
        />
        <div>
          <div className="brand-name">NERO</div>
          <div className="brand-sub">self-improving agent</div>
        </div>
      </div>

      <button className="new-chat" onClick={props.onNew}>
        <span className="new-chat-plus">＋</span> New conversation
      </button>

      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${props.view === item.id ? 'active' : ''}`}
            onClick={() => props.onView(item.id)}
          >
            <span className="nav-glyph">{item.glyph}</span>
            <span>{item.label}</span>
            {counts[item.id] ? <span className="nav-count">{counts[item.id]}</span> : null}
          </button>
        ))}
      </nav>

      <div className="sidebar-section-title">
        Conversations <span>{props.sessions.length}</span>
      </div>
      <div className="session-list">
        {props.sessions.length === 0 ? (
          <div className="empty-note">No conversations yet.</div>
        ) : (
          groupSessions(props.sessions).map((group) => (
            <div key={group.label} className="session-group">
              <div className="session-group-title">{group.label}</div>
              {group.items.map((session) => (
                <div
                  key={session.id}
                  className={`session-row ${props.currentSessionId === session.id ? 'active' : ''} ${props.runningSessionId === session.id ? 'running' : ''}`}
                  onClick={() => props.onSelect(session)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') props.onSelect(session);
                  }}
                >
                  <span
                    className={`mode-dot ${session.mode} profile-${session.profile ?? props.profile}`}
                    title={
                      session.profile
                        ? `${session.profile} profile · ${session.mode} mode`
                        : `${session.mode} mode · profile not recorded`
                    }
                  />
                  <div className="session-main">
                    <div className="session-title">{session.title || 'New conversation'}</div>
                    {session.preview ? <div className="session-preview">{session.preview}</div> : null}
                    <div className="session-meta">
                      {session.mode.toUpperCase()} · {relativeTime(session.updatedAt)}
                      {session.messageCount ? ` · ${session.messageCount} msgs` : ''}
                      {session.skillIds?.length ? ` · ◉${session.skillIds.length}` : ''}
                      {props.runningSessionId === session.id ? ' · running…' : ''}
                    </div>
                  </div>
                  <span className="session-running-indicator" title="Task running in background">◔</span>
                  <button
                    className="session-delete"
                    title="Delete session"
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onDelete(session);
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      <div className="sidebar-footer">
        <div className="provider-dots">
          {props.status.providers
            .filter((provider) => provider.configured)
            .slice(0, 6)
            .map((provider) => (
              <span key={provider.id} className="provider-dot" title={`${provider.label} configured`}>
                {provider.id.slice(0, 1).toUpperCase()}
              </span>
            ))}
          {props.status.providers.some((provider) => provider.configured) ? null : (
            <span className="empty-note">No provider configured</span>
          )}
        </div>
        <div className="version">v{props.status.version}</div>
      </div>
    </aside>
  );
}
