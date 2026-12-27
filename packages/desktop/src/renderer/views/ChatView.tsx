import React, { useEffect, useRef, useState } from 'react';
import type { Mode, Profile } from '@nero/core';
import type { PickedAttachment } from '../../shared/ipc';
import type { UiAttachment, UiMessage } from '../App';
import { Markdown } from '../components/Markdown';
import { BRAND_ART } from '../components/brand';
import { welcomeCopy } from '../welcome-copy';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentKind(name: string): PickedAttachment['kind'] {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(extension)) return 'image';
  if (extension === 'pdf') return 'pdf';
  if (extension === 'docx') return 'docx';
  if (extension === 'xlsx') return 'xlsx';
  return 'text';
}

const KIND_LABELS: Record<PickedAttachment['kind'], string> = {
  image: 'IMG',
  pdf: 'PDF',
  docx: 'DOC',
  xlsx: 'XLS',
  text: 'TXT',
};

function AttachmentChips(props: {
  attachments: UiAttachment[];
  onRemove?: (index: number) => void;
}): React.ReactElement {
  return (
    <div className="attachment-chips">
      {props.attachments.map((attachment, index) => (
        <span
          className="attachment-chip"
          key={`${attachment.path ?? attachment.name}-${index}`}
          title={attachment.path ?? attachment.name}
        >
          <span className={`attachment-kind ${attachment.kind}`}>
            {KIND_LABELS[attachment.kind] ?? 'TXT'}
          </span>
          <span className="attachment-name">{attachment.name}</span>
          {attachment.size ? <span className="attachment-size">{formatBytes(attachment.size)}</span> : null}
          {props.onRemove ? (
            <button
              type="button"
              className="attachment-remove"
              title={`Remove ${attachment.name}`}
              onClick={() => props.onRemove?.(index)}
            >
              ×
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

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
        <div className="bubble">
          {message.content ? <div className="bubble-text">{message.content}</div> : null}
          {message.attachments?.length ? <AttachmentChips attachments={message.attachments} /> : null}
        </div>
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
  profile: Profile;
  onSend: (value: string, attachments: PickedAttachment[]) => void;
  onStop: () => void;
  onCommand: (value: string) => void;
  sessionId?: string;
  hasSession: boolean;
  draft?: { id: number; text: string };
}): React.ReactElement {
  const [input, setInput] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [attachments, setAttachments] = useState<PickedAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copy = welcomeCopy(props.profile, props.mode);

  function addAttachments(incoming: PickedAttachment[]): void {
    setAttachError(null);
    setAttachments((previous) => {
      const known = new Set(previous.map((attachment) => attachment.path));
      const merged = [...previous];
      for (const attachment of incoming) {
        if (!attachment.path || known.has(attachment.path)) continue;
        if (merged.length >= 8) {
          setAttachError('At most 8 files per message.');
          break;
        }
        known.add(attachment.path);
        merged.push(attachment);
      }
      return merged;
    });
  }

  async function pickAttachments(): Promise<void> {
    try {
      addAttachments(await window.nero.pickAttachments());
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : String(error));
    }
  }

  function dropAttachments(event: React.DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(false);
    if (props.busy) return;
    const picked: PickedAttachment[] = [];
    for (const file of Array.from(event.dataTransfer.files)) {
      try {
        const filePath = window.nero.getPathForFile(file);
        if (!filePath) continue;
        picked.push({
          path: filePath,
          name: file.name,
          size: file.size,
          kind: attachmentKind(file.name),
        });
      } catch {
        // Ignore files Electron cannot resolve to a local path.
      }
    }
    addAttachments(picked);
  }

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
    if (props.busy) return;
    if (!value && attachments.length === 0) return;
    if (value.startsWith('/')) {
      setInput('');
      setAttachments([]);
      props.onCommand(value);
      return;
    }
    const pending = attachments;
    setInput('');
    setAttachments([]);
    setAttachError(null);
    props.onSend(value, pending);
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
          <div
            className={`welcome-mark ${props.mode === 'plan' ? 'plan' : 'build'}`}
            role="img"
            aria-label={`Nero ${props.profile} crest, ${props.mode} mode`}
            title={`${props.profile} profile · ${props.mode} mode`}
          >
            <span
              className="welcome-mark-glyph"
              style={{ backgroundImage: `url(${BRAND_ART[props.profile]})` }}
            />
            <span className="welcome-mark-mode" aria-hidden="true">
              {props.mode === 'plan' ? '◇' : '▲'}
            </span>
          </div>
          <div className="welcome-eyebrow">
            {copy.workspace} · {copy.eyebrow}
            <span className="welcome-policy" title="Instruction file and approval posture loaded by this profile">
              {copy.policy}
            </span>
          </div>
          <h1>{copy.title}</h1>
          <p className="welcome-sub">{copy.subtitle}</p>
          <div className="suggestions">
            {copy.suggestions.map((suggestion, index) => (
              <button
                key={suggestion.title}
                className="suggestion"
                onClick={() => props.onSend(suggestion.prompt, [])}
                disabled={props.busy}
              >
                <span className="suggestion-top">
                  <span className="suggestion-index">0{index + 1}</span>
                  <span className="suggestion-arrow">↗</span>
                </span>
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

      <div
        className={`composer ${props.busy ? 'busy' : ''} ${dragging ? 'dragging' : ''}`}
        onDragOver={(event) => {
          if (props.busy) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setDragging(false);
        }}
        onDrop={dropAttachments}
      >
        {dragging ? <div className="drop-hint">Drop images, PDFs, DOCX, XLSX or text files</div> : null}
        {attachments.length > 0 ? (
          <AttachmentChips
            attachments={attachments}
            onRemove={(index) =>
              setAttachments((previous) => previous.filter((_attachment, current) => current !== index))
            }
          />
        ) : null}
        {attachError ? <div className="composer-error">{attachError}</div> : null}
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
        <div className="composer-shell">
          <textarea
            ref={textareaRef}
            value={input}
            rows={1}
            placeholder={props.busy ? 'Nero is working…' : 'Ask Nero… drop files or use the paperclip to attach (type / for commands)'}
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
              <button
                type="button"
                className="attachment-button"
                onClick={() => void pickAttachments()}
                disabled={props.busy}
                title="Attach images, PDFs, DOCX, XLSX or text files"
              >
                <svg className="attach-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
                Attach
              </button>
              <span className="hint">
                {props.busy ? 'esc? use Stop to cancel' : 'enter send · shift+enter newline'}
              </span>
            </div>
            {props.busy ? (
              <button className="button danger" onClick={props.onStop}>
                ■ Stop
              </button>
            ) : (
              <button className="button primary" onClick={submit} disabled={!input.trim() && attachments.length === 0}>
                Send <span className="send-key">↵</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
