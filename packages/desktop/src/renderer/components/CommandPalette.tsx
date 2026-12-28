import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MemoryEntry, Session, Skill } from '@nero/core';
import type { View } from './Sidebar';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

const COMMANDS: Array<{ label: string; hint: string; command?: string; view?: View }> = [
  { label: 'New conversation', hint: '/new', command: '/new' },
  { label: 'Switch to Plan mode', hint: '/plan', command: '/plan' },
  { label: 'Switch to Build mode', hint: '/build', command: '/build' },
  { label: 'Open Skills', hint: '/skills', view: 'skills' },
  { label: 'Open Memory', hint: '/memory', view: 'memory' },
  { label: 'Open Schedules', hint: '/schedules', view: 'schedules' },
  { label: 'Open MCP servers', hint: '/mcp', view: 'mcp' },
  { label: 'Open Settings', hint: '/settings', view: 'settings' },
  { label: 'About Nero', hint: '/about', view: 'about' },
];

function oneLine(text: string, length = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > length ? `${clean.slice(0, length)}…` : clean;
}

/**
 * Global command palette (Ctrl/Cmd+K): jump to sessions, search across
 * memories and skills, or run a slash command without leaving the keyboard.
 */
export function CommandPalette(props: {
  open: boolean;
  recentSessions: Session[];
  currentSessionId?: string;
  onClose: () => void;
  onOpenSession: (session: Session) => void;
  onCommand: (command: string) => void;
  onNavigate: (view: View) => void;
  onUndo: () => void;
  canUndo: boolean;
}): React.ReactElement | null {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setQuery('');
    setHighlight(0);
    setSessions([]);
    setMemories([]);
    setSkills([]);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    const text = query.trim();
    if (!text) {
      setSessions([]);
      setMemories([]);
      setSkills([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const [sessionResults, memoryResults, skillResults] = await Promise.all([
            window.nero.sessions.search(text, 8),
            window.nero.memory.search(text, 5),
            window.nero.skills.search(text, 5),
          ]);
          if (cancelled) return;
          setSessions(sessionResults);
          setMemories(memoryResults);
          setSkills(skillResults);
        } catch {
          if (!cancelled) {
            setSessions([]);
            setMemories([]);
            setSkills([]);
          }
        }
      })();
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, props.open]);

  const items = useMemo<PaletteItem[]>(() => {
    const text = query.trim().toLowerCase();
    const commandItems: PaletteItem[] = [];
    if (!text) {
      commandItems.push({
        id: 'undo',
        group: 'Actions',
        label: 'Undo last run',
        hint: props.canUndo ? 'restore changed files' : 'nothing to undo',
        run: props.canUndo ? props.onUndo : () => undefined,
      });
      commandItems.push({
        id: 'settings',
        group: 'Actions',
        label: 'Open Settings',
        hint: '/settings',
        run: () => props.onNavigate('settings'),
      });
    }
    for (const command of COMMANDS) {
      if (text && !`${command.label} ${command.hint}`.toLowerCase().includes(text)) continue;
      commandItems.push({
        id: `command:${command.label}`,
        group: 'Commands',
        label: command.label,
        hint: command.hint,
        run: () => {
          if (command.command) props.onCommand(command.command);
          else if (command.view) props.onNavigate(command.view);
        },
      });
    }

    const recent = text ? sessions : props.recentSessions.slice(0, 6);
    const sessionItems: PaletteItem[] = recent.map((session) => ({
      id: `session:${session.id}`,
      group: text ? 'Sessions' : 'Recent sessions',
      label: session.title || 'New conversation',
      hint: `${session.mode} · ${session.preview ? oneLine(session.preview, 80) : `${session.messageCount ?? 0} messages`}`,
      run: () => props.onOpenSession(session),
    }));

    const memoryItems: PaletteItem[] = memories.map((memory) => ({
      id: `memory:${memory.id}`,
      group: 'Memories',
      label: oneLine(memory.content, 100),
      hint: `${memory.kind}${memory.tags.length ? ` · ${memory.tags.slice(0, 3).join(', ')}` : ''}`,
      run: () => props.onNavigate('memory'),
    }));

    const skillItems: PaletteItem[] = skills.map((skill) => ({
      id: `skill:${skill.id}`,
      group: 'Skills',
      label: skill.name,
      hint: oneLine(skill.description, 80),
      run: () => props.onNavigate('skills'),
    }));

    return [...commandItems, ...sessionItems, ...memoryItems, ...skillItems];
  }, [
    query,
    sessions,
    memories,
    skills,
    props.recentSessions,
    props.canUndo,
  ]);

  useEffect(() => {
    setHighlight((value) => Math.min(value, Math.max(items.length - 1, 0)));
  }, [items.length]);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('.palette-item.active');
    active?.scrollIntoView({ block: 'nearest' });
  }, [highlight, items.length]);

  if (!props.open) return null;

  const choose = (item: PaletteItem | undefined): void => {
    if (!item) return;
    props.onClose();
    item.run();
  };

  return (
    <div
      className="palette-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div className="palette">
        <div className="palette-search">
          <span className="palette-glyph">⌕</span>
          <input
            ref={inputRef}
            value={query}
            placeholder="Search sessions, memories, skills or type /…"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                props.onClose();
                return;
              }
              if (event.key === 'ArrowDown' && items.length > 0) {
                event.preventDefault();
                setHighlight((value) => (value + 1) % items.length);
                return;
              }
              if (event.key === 'ArrowUp' && items.length > 0) {
                event.preventDefault();
                setHighlight((value) => (value - 1 + items.length) % items.length);
                return;
              }
              if (event.key === 'Home' && items.length > 0) {
                event.preventDefault();
                setHighlight(0);
                return;
              }
              if (event.key === 'End' && items.length > 0) {
                event.preventDefault();
                setHighlight(items.length - 1);
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                choose(items[highlight]);
              }
            }}
          />
          <kbd>esc</kbd>
        </div>

        <div className="palette-list" ref={listRef}>
          {items.length === 0 ? (
            <div className="palette-empty">
              {query.trim() ? `No matches for “${query.trim()}”.` : 'Type to search Nero.'}
            </div>
          ) : (
            items.map((item, index) => {
              const isNewGroup = index === 0 || items[index - 1]?.group !== item.group;
              return (
                <React.Fragment key={item.id}>
                  {isNewGroup ? <div className="palette-group">{item.group}</div> : null}
                  <button
                    className={`palette-item ${index === highlight ? 'active' : ''}`}
                    onMouseEnter={() => setHighlight(index)}
                    onClick={() => choose(item)}
                  >
                    <span className="palette-label">{item.label}</span>
                    {item.hint ? <span className="palette-hint">{item.hint}</span> : null}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="palette-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
          {props.currentSessionId ? <span className="palette-session">session {props.currentSessionId.slice(-6)}</span> : null}
        </div>
      </div>
    </div>
  );
}
