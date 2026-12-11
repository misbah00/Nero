import React, { useEffect, useState } from 'react';
import type { AgentUsage, EngineStatus, Mode, Session, Skill } from '@nero/core';

/**
 * Right-hand context rail for the chat view: what the agent is doing right now,
 * which skills are pinned to this session, and the token budget in play.
 */
export function ContextPanel(props: {
  session: Session | null;
  mode: Mode;
  busy: boolean;
  usage: AgentUsage | null;
  status: EngineStatus;
  onUnpin: (skillId: string) => void;
  onOpenSkills: () => void;
}): React.ReactElement {
  const [skills, setSkills] = useState<Skill[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await window.nero.skills.list();
        if (!cancelled) setSkills(list);
      } catch {
        // The rail is best-effort; never block chat on it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.session?.id, props.session?.skillIds?.join(',')]);

  const pinned = (props.session?.skillIds ?? [])
    .map((id) => skills.find((skill) => skill.id === id || skill.name.toLowerCase() === id.toLowerCase()))
    .filter((skill): skill is Skill => Boolean(skill));

  const status = props.busy ? (props.usage?.steps ? 'executing' : 'thinking') : 'idle';

  return (
    <aside className="context-panel">
      <div className="context-card">
        <div className="context-title">Agent</div>
        <div className={`agent-state ${status}`}>
          <span className="agent-dot" />
          <span>{status === 'idle' ? 'Idle' : status === 'thinking' ? 'Thinking…' : `Executing · step ${props.usage?.steps ?? 1}`}</span>
        </div>
        <div className="context-row">
          <span>Mode</span>
          <span className={`mode-pill ${props.mode}`}>{props.mode}</span>
        </div>
        {props.usage ? (
          <>
            <div className="context-row">
              <span>Tokens</span>
              <span>{props.usage.totalTokens.toLocaleString()}</span>
            </div>
            <div className="context-row">
              <span>Steps</span>
              <span>{props.usage.steps}</span>
            </div>
          </>
        ) : null}
      </div>

      <div className="context-card">
        <div className="context-title">
          Pinned skills <span className="count">{pinned.length}</span>
        </div>
        {pinned.length === 0 ? (
          <p className="context-hint">
            No pinned skills. Pin from the Skills page or type <code>/pin &lt;name&gt;</code>; pinned skills are always injected
            into this conversation.
          </p>
        ) : (
          <ul className="context-list">
            {pinned.map((skill) => (
              <li key={skill.id}>
                <span className="context-skill" title={skill.description}>{skill.name}</span>
                <button
                  className="icon-button"
                  title="Unpin from this session"
                  onClick={() => props.onUnpin(skill.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <button className="button small ghost" onClick={props.onOpenSkills}>
          Manage skills
        </button>
      </div>

      <div className="context-card">
        <div className="context-title">Session</div>
        <div className="context-row">
          <span>Messages</span>
          <span>{props.session?.messageCount ?? 0}</span>
        </div>
        <div className="context-row">
          <span>Memories</span>
          <span>{props.status.memories}</span>
        </div>
        <div className="context-row">
          <span>Skills</span>
          <span>{props.status.skills}</span>
        </div>
      </div>
    </aside>
  );
}
