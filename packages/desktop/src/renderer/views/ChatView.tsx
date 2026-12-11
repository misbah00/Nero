import React, { useEffect, useRef, useState } from 'react';
import type { Mode } from '@nero/core';
import type { UiMessage } from '../App';
import { Markdown } from '../components/Markdown';

const SUGGESTIONS = [
  {
    title: 'Understand this repo',
    prompt: 'Give me a concise architecture overview of this workspace: entry points, main modules, data flow and where I should start reading.',
  },
  {
    title: 'Fix a failing test',
    prompt: 'Find the failing tests in this workspace, diagnose the root cause and fix them. Run the tests again to verify.',
  },
  {
    title: 'Build a feature',
    prompt: 'Look at the repository structure and conventions, then propose and implement the next most useful improvement. Keep it focused and verify it.',
  },
];

const COMMANDS: Array<{ name: string; description: string }> = [
  { name: '/new', description: 'Start a new conversation' },
  { name: '/plan', description: 'Switch to Plan mode (read-only until approved)' },
  { name: '/build', description: 'Switch to Build mode (full autonomy)' },
  { name: '/skills', description: 'Open the Skills manager' },
  { name: '/memory', description: 'Open the Memory explorer' },
  { name: '/schedules', description: 'Open scheduled tasks' },
  { name: '/settings', description: 'Open settings' },
  { name: '/model', description: 'Set model, e.g. /model 9router/auto' },
  { name: '/pin', description: 'Pin a skill to this session, e.g. /pin Deploy to Fly' },
  { name: '/unpin', description: 'Unpin a skill from this session' },
  { name: '/help', description: 'Show available commands' },
];

function ToolCard({ message }: { message: UiMessage }): React.ReactElement {
  const preview = message.content.split('\n')[0]?.slice(0, 140) ?? '';
  const output = message.content.length > 14_000 ? `${message.content.slice(0, 14_000)}\n… truncated in UI` : message.content;
  return (
    <details className={`tool-card ${message.isError ? 'failed' : ''}`} open={Boolean(message.isError)}>
      <summary>
        <span className="tool-icon">{message.isError ? '✖' : '⏺'}</span>
        <span className="tool-name">{message.name ?? 'tool'}</span>
        {message.args ? <span className="tool-args">{message.args}</span> : null}
        {message.content === 'running…' ? <span className="tool-running">running…</span> : null}
        {message.isError ? <span className="tool-failed">failed</span> : null}
      </summary>
      <pre className="tool-output">{output || preview}</pre>
    </details>
  );
}

function MessageItem({ message }: { message: UiMessage }): React.ReactElement {
  if (message.role === 'user') {
    return (
      <div className="message user">
        <div className="avatar user-avatar">❯</div>
        <div className="bubble">{message.content}</div>
      </div>
    );
  }
  if (message.role === 'assistant') {
    return (
      <div className="message assistant">
        <div className="avatar nero-avatar">◆</div>
        <div className="assistant-body">
          <Markdown text={message.content} />
          {message.streaming ? <span className="cursor">▌</span> : null}
        </div>
      </div>
    );
  }
  if (message.role === 'reasoning') {
    return (
      <div className="message assistant">
        <div className="avatar nero-avatar thinking">✳</div>
        <div className="assistant-body">
          <details className="reasoning-card" open={Boolean(message.streaming)}>
            <summary>
              Thinking{message.streaming ? '…' : ''}
              <span className="reasoning-hint">{message.streaming ? 'live' : 'click to expand'}</span>
            </summary>
            <div className="reasoning-body">{message.content}</div>
          </details>
        </div>
      </div>
    );
  }
  if (message.role === 'plan') {
    const steps = message.content.split('\n').filter(Boolean);
    return (
      <div className="message plan-message">
        <div className="plan-card">
          <div className="plan-card-title">Plan</div>
          <ol className="plan-steps">
            {steps.map((step, index) => (
              <li key={index}>{step.replace(/^\d+\.\s*/, '')}</li>
            ))}
          </ol>
        </div>
      </div>
    );
  }
  if (message.role === 'tool') {
    return (
      <div className="message tool">
        <div className="tool-indent">
          <ToolCard message={message} />
        </div>
      </div>
    );
  }
  if (message.role === 'error') {
    return <div className="notice error">✖ {message.content}</div>;
  }
  return <div className="notice">{message.content}</div>;
}

export function ChatView(props: {
  messages: UiMessage[];
  busy: boolean;
  mode: Mode;
  onSend: (value: string) => void;
  onStop: () => void;
  onCommand: (value: string) => void;
  sessionId?: string;
  hasSession: boolean;
  draft?: { id: number; text: string };
}): React.ReactElement {
  const [input, setInput] = useState('');
  const [highlight, setHighlight] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!props.busy) textareaRef.current?.focus();
  }, [props.busy, props.sessionId]);

  useEffect(() => {
    if (!props.draft) return;
    setInput(props.draft.text);
    setHighlight(0);
    const timer = window.setTimeout(() => textareaRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [props.draft?.id]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const paletteOpen = input.startsWith('/') && !input.includes('\n');
  const commandQuery = input.split(/\s+/)[0]?.toLowerCase() ?? '';
  const matches = paletteOpen
    ? COMMANDS.filter((command) => command.name.startsWith(commandQuery) || commandQuery === '/')
    : [];
  const activeIndex = Math.min(highlight, Math.max(matches.length - 1, 0));

  useEffect(() => {
    setHighlight(0);
  }, [input]);

  function submit(): void {
    const value = input.trim();
    if (!value || props.busy) return;
    setInput('');
    if (value.startsWith('/')) {
      props.onCommand(value);
      return;
    }
    props.onSend(value);
  }

  function applyCommand(): void {
    const chosen = matches[activeIndex];
    if (!chosen) return;
    if (input.trim() === chosen.name) {
      setInput('');
      props.onCommand(chosen.name);
    } else {
      setInput(`${chosen.name} `);
    }
  }

  return (
    <div className="chat">
      {props.messages.length === 0 ? (
        <div className="welcome">
          <div className="welcome-mark">◆</div>
          <h1>What are we building today?</h1>
          <p className="welcome-sub">
            Nero reads the workspace, remembers across sessions and writes real code.
            {props.mode === 'plan' ? ' Plan mode is read-only until you approve a change.' : ' Build mode has full autonomy.'}
          </p>
          <div className="suggestions">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion.title}
                className="suggestion"
                onClick={() => props.onSend(suggestion.prompt)}
                disabled={props.busy}
              >
                <span className="suggestion-title">{suggestion.title}</span>
                <span className="suggestion-text">{suggestion.prompt}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="messages">
          {props.messages.map((message) => (
            <MessageItem key={message.id} message={message} />
          ))}
        </div>
      )}

      <div className={`composer ${props.busy ? 'busy' : ''}`}>
        {matches.length > 0 ? (
          <div className="command-palette">
            {matches.map((command, index) => (
              <button
                key={command.name}
                className={`command-item ${index === activeIndex ? 'active' : ''}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  setInput(command.name === '/model' || command.name === '/pin' || command.name === '/unpin' ? `${command.name} ` : command.name);
                }}
                onClick={() => {
                  if (command.name === '/model' || command.name === '/pin' || command.name === '/unpin') return;
                  setInput('');
                  props.onCommand(command.name);
                }}
              >
                <span className="command-name">{command.name}</span>
                <span className="command-desc">{command.description}</span>
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          value={input}
          rows={1}
          placeholder={props.busy ? 'Nero is working…' : 'Ask Nero to build, fix, explain or schedule something… (type / for commands)'}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && matches.length > 0) {
              event.preventDefault();
              setHighlight((value) => (value + 1) % matches.length);
              return;
            }
            if (event.key === 'ArrowUp' && matches.length > 0) {
              event.preventDefault();
              setHighlight((value) => (value - 1 + matches.length) % matches.length);
              return;
            }
            if (event.key === 'Escape' && matches.length > 0) {
              event.preventDefault();
              setInput('');
              return;
            }
            if (event.key === 'Tab' && matches.length > 0) {
              event.preventDefault();
              applyCommand();
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (matches.length > 0 && input.trim() === matches[activeIndex]?.name) {
                setInput('');
                props.onCommand(matches[activeIndex]!.name);
                return;
              }
              if (matches.length > 0 && !input.includes(' ')) {
                applyCommand();
                return;
              }
              submit();
            }
          }}
          disabled={props.busy}
        />
        <div className="composer-bar">
          <div className="composer-meta">
            <span className={`mode-pill ${props.mode}`}>{props.mode}</span>
            <span className="hint">
              {props.busy ? 'esc? use Stop to cancel' : 'enter send · shift+enter newline'}
            </span>
          </div>
          {props.busy ? (
            <button className="button danger" onClick={props.onStop}>
              ■ Stop
            </button>
          ) : (
            <button className="button primary" onClick={submit} disabled={!input.trim()}>
              Send ↵
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
