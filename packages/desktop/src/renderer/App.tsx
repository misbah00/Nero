import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentUsage,
  ApprovalRequest,
  EngineStatus,
  MemoryKind,
  Mode,
  NeroConfig,
  Session,
  StoredMessage,
} from '@nero/core';
import type { ApprovalEnvelope, ChatEventEnvelope, ProviderList } from '../shared/ipc';
import { Sidebar, type View } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { ContextPanel } from './components/ContextPanel';
import { ChatView } from './views/ChatView';
import { MemoryView } from './views/MemoryView';
import { SkillsView } from './views/SkillsView';
import { SchedulesView } from './views/SchedulesView';
import { SettingsView } from './views/SettingsView';
import { ApprovalModal } from './components/ApprovalModal';

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'notice' | 'error' | 'reasoning' | 'plan';
  content: string;
  name?: string;
  args?: string;
  isError?: boolean;
  streaming?: boolean;
  createdAt?: string;
}

function mapStoredMessages(messages: StoredMessage[]): UiMessage[] {
  const argsById = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      argsById.set(call.id, summarizeArgs(call.arguments));
    }
  }
  const items: UiMessage[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      items.push({ id: message.id, role: 'user', content: message.content, createdAt: message.createdAt });
    } else if (message.role === 'assistant') {
      if (message.reasoning?.trim()) {
        items.push({
          id: `${message.id}-reasoning`,
          role: 'reasoning',
          content: message.reasoning,
          createdAt: message.createdAt,
        });
      }
      if (message.content.trim()) {
        items.push({ id: message.id, role: 'assistant', content: message.content, createdAt: message.createdAt });
      }
    } else if (message.role === 'tool') {
      items.push({
        id: message.id,
        role: 'tool',
        content: message.content,
        name: message.name ?? 'tool',
        args: message.toolCallId ? argsById.get(message.toolCallId) ?? '' : '',
        createdAt: message.createdAt,
      });
    }
  }
  return items;
}

export function summarizeArgs(raw: unknown): string {
  if (!raw) return '';
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return raw.slice(0, 140);
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  for (const key of ['command', 'path', 'pattern', 'query', 'name', 'id', 'url']) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.replace(/\s+/g, ' ').trim().slice(0, 160);
    }
  }
  return '';
}

export function App(): React.ReactElement {
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [config, setConfig] = useState<NeroConfig | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentSession, setCurrentSession] = useState<Session | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [mode, setModeState] = useState<Mode>('build');
  const [model, setModelState] = useState('');
  const [view, setView] = useState<View>('chat');
  const [busy, setBusyState] = useState(false);
  const [usage, setUsage] = useState<AgentUsage | null>(null);
  const [approvals, setApprovals] = useState<Array<{ approvalId: string; request: ApprovalRequest }>>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const currentSessionRef = useRef<Session | null>(null);
  const modeRef = useRef<Mode>('build');
  const modelRef = useRef('');
  const busyRef = useRef(false);
  const activeRequestRef = useRef<string | null>(null);
  const streamingIdRef = useRef<string | null>(null);
  const reasoningIdRef = useRef<string | null>(null);
  const hadAssistantTextRef = useRef(false);
  const messageCounter = useRef(0);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const noticeTimer = useRef<number | null>(null);

  const setBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusyState(value);
  }, []);

  const toast = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 4200);
  }, []);

  const refreshStatus = useCallback(async () => {
    const next = await window.nero.status();
    setStatus(next);
    try {
      setConfig(await window.nero.config());
    } catch {
      // Config refresh is best-effort; status is the source of truth for chips.
    }
    setModelState(next.model);
    modelRef.current = next.model;
  }, []);

  const refreshSessions = useCallback(async () => {
    const list = await window.nero.sessions.list(80);
    setSessions(list);
    return list;
  }, []);

  const openSession = useCallback(
    async (session: Session) => {
      if (busyRef.current) {
        const requestId = activeRequestRef.current;
        if (requestId) await window.nero.chat.cancel(requestId);
        setBusy(false);
        activeRequestRef.current = null;
        streamingIdRef.current = null;
        reasoningIdRef.current = null;
      }
      const loaded = await window.nero.sessions.messages(session.id, 500);
      currentSessionRef.current = loaded.session;
      setCurrentSession(loaded.session);
      setMessages(mapStoredMessages(loaded.messages));
      setModeState(loaded.session.mode);
      modeRef.current = loaded.session.mode;
      setUsage(null);
      setView('chat');
    },
    [setBusy],
  );

  const newSession = useCallback(async () => {
    if (busyRef.current) {
      const requestId = activeRequestRef.current;
      if (requestId) await window.nero.chat.cancel(requestId);
      setBusy(false);
      activeRequestRef.current = null;
      streamingIdRef.current = null;
      reasoningIdRef.current = null;
    }
    const session = await window.nero.sessions.create({ mode: modeRef.current });
    currentSessionRef.current = session;
    setCurrentSession(session);
    setMessages([]);
    setUsage(null);
    setModeState(session.mode);
    modeRef.current = session.mode;
    setView('chat');
    await refreshSessions();
  }, [refreshSessions, setBusy]);

  const deleteSession = useCallback(
    async (session: Session) => {
      await window.nero.sessions.delete(session.id);
      const list = await refreshSessions();
      if (currentSessionRef.current?.id === session.id) {
        const next = list[0];
        if (next) await openSession(next);
        else {
          currentSessionRef.current = null;
          setCurrentSession(null);
          setMessages([]);
        }
      }
      toast('Session deleted.');
    },
    [openSession, refreshSessions, toast],
  );

  // Initial boot
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [nextStatus, nextConfig, list] = await Promise.all([
          window.nero.status(),
          window.nero.config(),
          window.nero.sessions.list(80),
        ]);
        if (cancelled) return;
        setStatus(nextStatus);
        setConfig(nextConfig);
        setSessions(list);
        setModelState(nextStatus.model);
        modelRef.current = nextStatus.model;
        const initialMode = list[0]?.mode ?? nextStatus.mode;
        setModeState(initialMode);
        modeRef.current = initialMode;
        if (list[0]) {
          const loaded = await window.nero.sessions.messages(list[0].id, 500);
          if (cancelled) return;
          currentSessionRef.current = loaded.session;
          setCurrentSession(loaded.session);
          setMessages(mapStoredMessages(loaded.messages));
          setModeState(loaded.session.mode);
          modeRef.current = loaded.session.mode;
        }
        setBooted(true);
      } catch (error) {
        if (!cancelled) setBootError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Chat event subscription
  useEffect(() => {
    const unsubscribe = window.nero.chat.onEvent((envelope: ChatEventEnvelope) => {
      if (envelope.requestId !== activeRequestRef.current) return;
      const event = envelope.event;
      switch (event.type) {
        case 'session':
          setCurrentSession((previous) => {
            if (!previous) return previous;
            const next = { ...previous, title: event.title, mode: event.mode };
            currentSessionRef.current = next;
            return next;
          });
          break;
        case 'title':
          setCurrentSession((previous) => {
            if (!previous) return previous;
            const next = { ...previous, title: event.title };
            currentSessionRef.current = next;
            return next;
          });
          break;
        case 'text-delta': {
          hadAssistantTextRef.current = true;
          if (reasoningIdRef.current) {
            const reasoningId = reasoningIdRef.current;
            reasoningIdRef.current = null;
            setMessages((previous) =>
              previous.map((message) =>
                message.id === reasoningId ? { ...message, streaming: false } : message,
              ),
            );
          }
          setMessages((previous) => {
            let streamingId = streamingIdRef.current;
            if (!streamingId) {
              messageCounter.current += 1;
              streamingId = `stream-${messageCounter.current}`;
              streamingIdRef.current = streamingId;
              return [
                ...previous,
                {
                  id: streamingId,
                  role: 'assistant' as const,
                  content: event.text,
                  streaming: true,
                  createdAt: new Date().toISOString(),
                },
              ];
            }
            return previous.map((message) =>
              message.id === streamingId ? { ...message, content: message.content + event.text } : message,
            );
          });
          break;
        }
        case 'reasoning-delta': {
          setMessages((previous) => {
            let reasoningId = reasoningIdRef.current;
            if (!reasoningId) {
              messageCounter.current += 1;
              reasoningId = `reasoning-${messageCounter.current}`;
              reasoningIdRef.current = reasoningId;
              return [
                ...previous,
                {
                  id: reasoningId,
                  role: 'reasoning' as const,
                  content: event.text,
                  streaming: true,
                  createdAt: new Date().toISOString(),
                },
              ];
            }
            return previous.map((message) =>
              message.id === reasoningId ? { ...message, content: message.content + event.text } : message,
            );
          });
          break;
        }
        case 'plan': {
          const steps = event.steps.length
            ? event.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')
            : 'No explicit plan was produced.';
          setMessages((previous) => [
            ...previous,
            {
              id: `plan-${Date.now()}`,
              role: 'plan' as const,
              content: steps,
              createdAt: new Date().toISOString(),
            },
          ]);
          break;
        }
        case 'tool-start': {
          streamingIdRef.current = null;
          reasoningIdRef.current = null;
          setMessages((previous) => [
            ...previous.map((message) => (message.streaming ? { ...message, streaming: false } : message)),
            {
              id: `tool-${event.id}`,
              role: 'tool',
              name: event.name,
              args: summarizeArgs(event.args),
              content: 'running…',
              createdAt: new Date().toISOString(),
            },
          ]);
          break;
        }
        case 'tool-result':
          setMessages((previous) =>
            previous.map((message) =>
              message.id === `tool-${event.id}`
                ? { ...message, content: event.content, isError: event.isError }
                : message,
            ),
          );
          break;
        case 'notice':
          setMessages((previous) => [
            ...previous,
            { id: `notice-${Date.now()}`, role: 'notice' as const, content: event.message },
          ]);
          break;
        case 'usage':
          setUsage(event.usage);
          break;
        case 'done': {
          setMessages((previous) => {
            const finished = previous.map((message) =>
              message.streaming ? { ...message, streaming: false } : message,
            );
            if (!hadAssistantTextRef.current && event.content.trim()) {
              return [
                ...finished,
                {
                  id: `final-${messageCounter.current}-${Date.now()}`,
                  role: 'assistant' as const,
                  content: event.content,
                  createdAt: new Date().toISOString(),
                },
              ];
            }
            return finished;
          });
          setUsage(event.usage);
          setBusy(false);
          activeRequestRef.current = null;
          streamingIdRef.current = null;
          reasoningIdRef.current = null;
          hadAssistantTextRef.current = false;
          void refreshSessions();
          void refreshStatus();
          break;
        }
        case 'error':
          setMessages((previous) => [
            ...previous.map((message) => (message.streaming ? { ...message, streaming: false } : message)),
            { id: `error-${Date.now()}`, role: 'error' as const, content: event.message },
          ]);
          setBusy(false);
          activeRequestRef.current = null;
          streamingIdRef.current = null;
          reasoningIdRef.current = null;
          hadAssistantTextRef.current = false;
          void refreshSessions();
          break;
        default:
          break;
      }
    });
    return unsubscribe;
  }, [refreshSessions, refreshStatus, setBusy]);

  useEffect(() => {
    const unsubscribe = window.nero.chat.onApproval((envelope: ApprovalEnvelope) => {
      setApprovals((previous) => [...previous, envelope]);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [messages]);

  const send = useCallback(
    async (prompt: string) => {
      const text = prompt.trim();
      if (!text || busyRef.current) return;
      let session = currentSessionRef.current;
      try {
        if (!session) {
          session = await window.nero.sessions.create({ mode: modeRef.current });
          currentSessionRef.current = session;
          setCurrentSession(session);
          setMessages([]);
          await refreshSessions();
        }
        const requestId = crypto.randomUUID();
        activeRequestRef.current = requestId;
        streamingIdRef.current = null;
        reasoningIdRef.current = null;
        hadAssistantTextRef.current = false;
        setBusy(true);
        setUsage(null);
        setView('chat');
        setMessages((previous) => [
          ...previous,
          { id: `user-${Date.now()}`, role: 'user', content: text, createdAt: new Date().toISOString() },
        ]);
        await window.nero.chat.start({
          requestId,
          prompt: text,
          sessionId: session.id,
          mode: modeRef.current,
          model: modelRef.current,
          title: session.title,
        });
      } catch (error) {
        setBusy(false);
        activeRequestRef.current = null;
        setMessages((previous) => [
          ...previous,
          {
            id: `error-${Date.now()}`,
            role: 'error',
            content: error instanceof Error ? error.message : String(error),
          },
        ]);
      }
    },
    [refreshSessions, setBusy],
  );

  const stop = useCallback(async () => {
    const requestId = activeRequestRef.current;
    if (!requestId) return;
    await window.nero.chat.cancel(requestId);
    setBusy(false);
    streamingIdRef.current = null;
    reasoningIdRef.current = null;
    hadAssistantTextRef.current = false;
    activeRequestRef.current = null;
  }, [setBusy]);

  const changeMode = useCallback(
    async (next: Mode) => {
      modeRef.current = next;
      setModeState(next);
      const session = currentSessionRef.current;
      if (session) {
        await window.nero.sessions.setMode(session.id, next);
        const updated = { ...session, mode: next };
        currentSessionRef.current = updated;
        setCurrentSession(updated);
      }
      await window.nero.setDefaultMode(next);
      setStatus((previous) => (previous ? { ...previous, mode: next } : previous));
    },
    [],
  );

  const changeModel = useCallback(async (selection: string) => {
    const selected = await window.nero.setModel(selection);
    const value = `${selected.provider}/${selected.model}`;
    modelRef.current = value;
    setModelState(value);
    setStatus((previous) => (previous ? { ...previous, model: value } : previous));
  }, []);

  const resolveApproval = useCallback(async (approvalId: string, approved: boolean) => {
    await window.nero.chat.resolveApproval(approvalId, approved);
    setApprovals((previous) => previous.filter((entry) => entry.approvalId !== approvalId));
  }, []);

  const setSessionSkills = useCallback(
    async (skillIds: string[]) => {
      const session = currentSessionRef.current;
      if (!session) return;
      await window.nero.sessions.setSkills(session.id, skillIds);
      const updated = { ...session, skillIds };
      currentSessionRef.current = updated;
      setCurrentSession(updated);
      await refreshSessions();
    },
    [refreshSessions],
  );

  const runCommand = useCallback(
    async (raw: string): Promise<void> => {
      const parts = raw.trim().split(/\s+/);
      const command = parts[0]?.toLowerCase() ?? '';
      const rest = parts.slice(1).join(' ');
      switch (command) {
        case '/new':
          await newSession();
          return;
        case '/plan':
          await changeMode('plan');
          toast('Plan mode: writes and commands need approval.');
          return;
        case '/build':
          await changeMode('build');
          toast('Build mode: full autonomy.');
          return;
        case '/skills':
          setView('skills');
          return;
        case '/memory':
          setView('memory');
          return;
        case '/schedules':
          setView('schedules');
          return;
        case '/settings':
          setView('settings');
          return;
        case '/model':
          if (!rest) {
            toast('Usage: /model provider/model');
            return;
          }
          try {
            await changeModel(rest);
            toast(`Model set to ${rest}.`);
          } catch (error) {
            toast(error instanceof Error ? error.message : String(error));
          }
          return;
        case '/pin': {
          if (!rest) {
            toast('Usage: /pin <skill name>');
            return;
          }
          const skills = await window.nero.skills.list();
          const match = skills.find(
            (skill) => skill.name.toLowerCase() === rest.toLowerCase() || skill.id === rest,
          );
          if (!match) {
            toast(`Skill not found: ${rest}`);
            return;
          }
          if (!match.enabled) {
            toast(`Skill “${match.name}” is disabled. Enable it first.`);
            return;
          }
          const session = currentSessionRef.current;
          if (!session) {
            toast('Start a conversation before pinning skills.');
            return;
          }
          const current = session.skillIds ?? [];
          if (!current.includes(match.id)) await setSessionSkills([...current, match.id]);
          toast(`Pinned “${match.name}” to this session.`);
          return;
        }
        case '/unpin': {
          const session = currentSessionRef.current;
          if (!session) return;
          const skills = await window.nero.skills.list();
          const current = session.skillIds ?? [];
          const match = skills.find(
            (skill) =>
              current.includes(skill.id) &&
              (skill.name.toLowerCase() === rest.toLowerCase() || skill.id === rest),
          );
          if (!match) {
            toast(rest ? `Not pinned: ${rest}` : 'Usage: /unpin <skill name>');
            return;
          }
          await setSessionSkills(current.filter((id) => id !== match.id));
          toast(`Unpinned “${match.name}”.`);
          return;
        }
        case '/help':
          toast('Commands: /new /plan /build /skills /memory /schedules /settings /model /pin /unpin');
          return;
        default:
          toast(`Unknown command: ${command}. Type /help.`);
      }
    },
    [changeMode, changeModel, newSession, setSessionSkills, toast],
  );

  if (bootError) {
    return (
      <div className="boot-error">
        <h1>Nero failed to start</h1>
        <pre>{bootError}</pre>
        <p>Check the logs in your Nero home directory and restart the app.</p>
      </div>
    );
  }

  if (!booted || !status) {
    return (
      <div className="boot">
        <div className="boot-mark">◆</div>
        <div>Starting Nero…</div>
      </div>
    );
  }

  const providers: ProviderList = { current: model, providers: status.providers };

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        onView={setView}
        sessions={sessions}
        currentSessionId={currentSession?.id}
        onSelect={(session) => void openSession(session)}
        onNew={() => void newSession()}
        onDelete={(session) => void deleteSession(session)}
        status={status}
      />
      <main className="main">
        <Topbar
          title={currentSession?.title ?? 'New conversation'}
          workspace={status.workspace}
          mode={mode}
          onMode={(next) => void changeMode(next)}
          model={model}
          providers={providers}
          onModel={(value) => void changeModel(value)}
          busy={busy}
          usage={usage}
          onOpenSettings={() => setView('settings')}
        />
        <div className="content" ref={scrollerRef}>
          {view === 'chat' ? (
            <div className="chat-layout">
              <ChatView
                messages={messages}
                busy={busy}
                mode={mode}
                onSend={(value) => void send(value)}
                onStop={() => void stop()}
                onCommand={(value) => void runCommand(value)}
                sessionId={currentSession?.id}
                hasSession={Boolean(currentSession)}
              />
              <ContextPanel
                session={currentSession}
                mode={mode}
                busy={busy}
                usage={usage}
                status={status}
                onUnpin={(skillId) =>
                  void setSessionSkills((currentSessionRef.current?.skillIds ?? []).filter((id) => id !== skillId))
                }
                onOpenSkills={() => setView('skills')}
              />
            </div>
          ) : null}
          {view === 'memory' ? <MemoryView onChanged={() => void refreshStatus()} /> : null}
          {view === 'skills' ? (
            <SkillsView
              onChanged={() => void refreshStatus()}
              currentSkillIds={currentSession?.skillIds ?? []}
              onTogglePin={async (skill) => {
                const current = currentSessionRef.current?.skillIds ?? [];
                if (!currentSessionRef.current) {
                  toast('Start a conversation before pinning skills.');
                  return;
                }
                const next = current.includes(skill.id)
                  ? current.filter((id) => id !== skill.id)
                  : [...current, skill.id];
                await setSessionSkills(next);
                toast(current.includes(skill.id) ? `Unpinned “${skill.name}”.` : `Pinned “${skill.name}”.`);
              }}
            />
          ) : null}
          {view === 'schedules' ? <SchedulesView onChanged={() => void refreshStatus()} /> : null}
          {view === 'settings' ? (
            <SettingsView
              status={status}
              config={config}
              onModel={(value) => void changeModel(value)}
              onReveal={(target) => void window.nero.revealPath(target)}
              onUpdateGeneral={async (patch) => {
                await window.nero.updateGeneralSettings(patch);
                await refreshStatus();
                if (patch.mode) {
                  setModeState(patch.mode);
                  modeRef.current = patch.mode;
                }
                toast('Settings saved.');
              }}
              onUpdateProvider={async (id, settings) => {
                await window.nero.updateProviderSettings(id, settings);
                await refreshStatus();
                toast(`Provider ${id} saved.`);
              }}
              onFetchModels={async (id, overrides) => {
                return window.nero.listProviderModels(id, overrides);
              }}
            />
          ) : null}
        </div>
      </main>

      {approvals[0] ? (
        <ApprovalModal
          request={approvals[0].request}
          onResolve={(approved) => void resolveApproval(approvals[0]!.approvalId, approved)}
        />
      ) : null}

      {notice ? <div className="toast">{notice}</div> : null}
      <div className="statusline">
        <span>{status.home}</span>
        <span>{status.sessions} sessions · {status.memories} memories · {status.skills} skills</span>
      </div>
    </div>
  );
}
