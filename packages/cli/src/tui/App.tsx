import React, { useEffect, useRef, useState } from 'react';
import { Box, Static, Text, useApp, useInput } from 'ink';
import {
  type AgentEvent,
  type ApprovalDecision,
  type ApprovalRequest,
  type AttachmentInput,
  type Mode,
  type NeroEngine,
  type Session,
  type StoredMessage,
  humanizeCron,
  tailLines,
} from '@nero/core';
import { Markdown, palette } from './Markdown.js';
import {
  ApprovalPanel,
  AssistantMessage,
  ErrorMessage,
  Header,
  HintBar,
  Notice,
  PromptInput,
  StaticItemView,
  UserMessage,
  StepProgress,
  Welcome,
  type StaticItem,
  type DistributiveOmit,
} from './components.js';
import { summarizeToolArgs } from '../format.js';
import { initializeNero } from '../init.js';
import { calculateStepProgress } from '../util/progress.js';

interface TuiProps {
  engine: NeroEngine;
  initialSessionId?: string;
  initialMode?: Mode;
  initialModel?: string;
}

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const COMMANDS: Array<{ name: string; description: string }> = [
  { name: '/help', description: 'show commands and keybindings' },
  { name: '/mode', description: 'switch build / plan mode' },
  { name: '/model', description: 'show or switch provider/model' },
  { name: '/new', description: 'start a fresh session' },
  { name: '/sessions', description: 'list recent sessions' },
  { name: '/search', description: 'search sessions and messages' },
  { name: '/undo', description: 'restore files changed by the last run' },
  { name: '/attach', description: 'attach a file to the next message' },
  { name: '/detach', description: 'remove staged attachments' },
  { name: '/resume', description: 'resume a session by id' },
  { name: '/remember', description: 'save a durable fact' },
  { name: '/memory', description: 'search or list memories' },
  { name: '/skills', description: 'list or search skills' },
  { name: '/pin', description: 'pin a skill to this session' },
  { name: '/unpin', description: 'unpin a skill from this session' },
  { name: '/schedule', description: 'create a scheduled task in natural language' },
  { name: '/schedules', description: 'list scheduled tasks' },
  { name: '/mcp', description: 'show MCP servers, tools, resources and prompts' },
  { name: '/status', description: 'show engine status' },
  { name: '/init', description: 'create NERO.md project instructions' },
  { name: '/clear', description: 'clear the transcript view' },
  { name: '/quit', description: 'exit Nero' },
];

function itemsFromMessages(engine: NeroEngine, sessionId: string): StaticItem[] {
  let messages: StoredMessage[];
  try {
    messages = engine.getMessages(sessionId, 160);
  } catch {
    return [];
  }
  const argsById = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      argsById.set(call.id, summarizeToolArgs(call.name, safeJson(call.arguments)));
    }
  }
  const items: StaticItem[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      const notes = message.attachments?.map((attachment) => `\n📎 ${attachment.name}`).join('') ?? '';
      items.push({ id: message.id, type: 'user', text: `${message.content}${notes}` });
    } else if (message.role === 'assistant' && message.content.trim()) {
      items.push({ id: message.id, type: 'assistant', text: message.content });
    } else if (message.role === 'tool') {
      items.push({
        id: message.id,
        type: 'tool',
        name: message.name ?? 'tool',
        args: message.toolCallId ? argsById.get(message.toolCallId) ?? '' : '',
        output: message.content,
        isError: false,
        durationMs: 0,
      });
    }
  }
  return items;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { _raw: raw };
  }
}

function now(): string {
  return new Date().toISOString();
}

export function Tui({ engine, initialSessionId, initialMode, initialModel }: TuiProps): React.ReactElement {
  const { exit } = useApp();
  const boot = useRef<{
    session: Session;
    items: StaticItem[];
    mode: Mode;
    model: string;
    createdSession: boolean;
  } | null>(null);

  if (!boot.current) {
    const existing = initialSessionId ? engine.getSession(initialSessionId) : undefined;
    const session =
      existing ??
      engine.createSession({
        title: 'New conversation',
        mode: initialMode ?? engine.config.mode,
        workspace: engine.paths.workspace,
      });
    boot.current = {
      session,
      items: existing ? itemsFromMessages(engine, existing.id) : [],
      mode: session.mode,
      model: initialModel ?? engine.currentModel,
      createdSession: !existing,
    };
  }

  const [session, setSession] = useState(boot.current.session);
  const [items, setItems] = useState<StaticItem[]>(boot.current.items);
  const [staticKey, setStaticKey] = useState(0);
  const [mode, setMode] = useState<Mode>(boot.current.mode);
  const [model, setModel] = useState(boot.current.model);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<AttachmentInput[]>([]);
  const [cursor, setCursor] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [busy, setBusyState] = useState(false);
  const [liveText, setLiveText] = useState('');
  const [liveReasoning, setLiveReasoning] = useState('');
  const [activeTool, setActiveTool] = useState<{ name: string; args: string } | null>(null);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [usage, setUsage] = useState<{ tokens: number; steps: number } | null>(null);
  const [exitArmed, setExitArmed] = useState(false);
  const [spinnerFrame, setSpinnerFrame] = useState(0);

  const sessionRef = useRef(session);
  const modeRef = useRef(mode);
  const modelRef = useRef(model);
  const busyRef = useRef(false);
  const liveTextRef = useRef('');
  const liveReasoningRef = useRef('');
  const activeToolRef = useRef<{ name: string; args: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const approvalResolveRef = useRef<((decision: boolean | ApprovalDecision) => void) | null>(null);
  const itemCounter = useRef(0);
  const exitTimer = useRef<NodeJS.Timeout | null>(null);
  const mountedRef = useRef(true);
  const createdSessionRef = useRef(boot.current.createdSession);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      approvalResolveRef.current?.(false);
      if (exitTimer.current) clearTimeout(exitTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!busy && !approval) return;
    const timer = setInterval(() => setSpinnerFrame((frame) => (frame + 1) % SPINNER.length), 90);
    return () => clearInterval(timer);
  }, [busy, approval]);

  function setBusy(value: boolean): void {
    busyRef.current = value;
    setBusyState(value);
  }

  function nextUiId(prefix = 'ui'): string {
    itemCounter.current += 1;
    return `${prefix}-${Date.now()}-${itemCounter.current}`;
  }

  function addItem(item: DistributiveOmit<StaticItem, 'id'>): void {
    if (!mountedRef.current) return;
    setItems((previous) => [...previous, { ...item, id: nextUiId() } as StaticItem]);
  }

  function setLive(text: string, reasoning: string): void {
    liveTextRef.current = text;
    liveReasoningRef.current = reasoning;
    setLiveText(text);
    setLiveReasoning(reasoning);
  }

  function appendLive(textDelta: string, reasoning = false): void {
    if (reasoning) {
      const next = liveReasoningRef.current + textDelta;
      liveReasoningRef.current = next;
      setLiveReasoning(next);
      return;
    }
    const next = liveTextRef.current + textDelta;
    liveTextRef.current = next;
    setLiveText(next);
  }

  function commitLive(): void {
    const text = liveTextRef.current.trim();
    if (text) addItem({ type: 'assistant', text });
    liveTextRef.current = '';
    liveReasoningRef.current = '';
    setLiveText('');
    setLiveReasoning('');
  }

  function requestApproval(request: ApprovalRequest): Promise<boolean | ApprovalDecision> {
    return new Promise<boolean | ApprovalDecision>((resolve) => {
      approvalResolveRef.current = resolve;
      setApproval(request);
    });
  }

  function resolveApproval(decision: boolean | ApprovalDecision): void {
    const resolve = approvalResolveRef.current;
    approvalResolveRef.current = null;
    setApproval(null);
    resolve?.(decision);
  }

  function armExit(): void {
    setExitArmed(true);
    if (exitTimer.current) clearTimeout(exitTimer.current);
    exitTimer.current = setTimeout(() => setExitArmed(false), 2200);
  }

  function exitApp(): void {
    abortRef.current?.abort();
    approvalResolveRef.current?.(false);
    approvalResolveRef.current = null;
    if (createdSessionRef.current) {
      const current = engine.getSession(sessionRef.current.id);
      if (current && (current.messageCount ?? 0) === 0) engine.deleteSession(current.id);
    }
    exit();
  }

  function changeMode(next: Mode, announce = true): void {
    if (next === modeRef.current) return;
    modeRef.current = next;
    setMode(next);
    engine.setSessionMode(sessionRef.current.id, next);
    if (announce) addItem({ type: 'notice', text: `Switched to ${next} mode.` });
  }

  function loadSession(next: Session): void {
    const loaded = itemsFromMessages(engine, next.id);
    setItems(loaded);
    setStaticKey((key) => key + 1);
    setSession(next);
    sessionRef.current = next;
    modeRef.current = next.mode;
    setMode(next.mode);
    setUsage(null);
    setLive('', '');
    setActiveTool(null);
    addItem({
      type: 'notice',
      text: `Resumed “${next.title}” (${next.id}) · ${loaded.filter((item) => item.type === 'user' || item.type === 'assistant').length} visible messages`,
    });
  }

  async function withBusy(fn: () => Promise<void>): Promise<void> {
    if (busyRef.current) return;
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      addItem({ type: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }

  async function handleSlash(raw: string): Promise<void> {
    const trimmed = raw.trim();
    const space = trimmed.indexOf(' ');
    const command = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
    const rest = space === -1 ? '' : trimmed.slice(space + 1).trim();

    switch (command) {
      case '/help':
        addItem({
          type: 'notice',
          text: [
            'Commands:',
            ...COMMANDS.map((entry) => `  ${entry.name.padEnd(12)} ${entry.description}`),
            '',
            'Keys: enter send · shift+enter newline · shift+tab or ctrl+t toggle mode · esc cancel · ctrl+c exit',
            'Attach files with /attach <path> (repeatable); /detach clears the staged list.',
            'Plan mode requires approval for every write or shell command. Build mode has full autonomy.',
          ].join('\n'),
        });
        return;
      case '/attach': {
        if (!rest) {
          addItem({ type: 'notice', text: 'Usage: /attach <path> (repeat for multiple files, max 8)' });
          return;
        }
        const name = rest.split(/[\\/]/).pop() || rest;
        if (attachments.some((attachment) => attachment.path === rest)) {
          addItem({ type: 'notice', text: `${name} is already staged.` });
          return;
        }
        if (attachments.length >= 8) {
          addItem({ type: 'error', text: 'At most 8 attachments per message.' });
          return;
        }
        setAttachments((previous) => [...previous, { path: rest, name }]);
        addItem({ type: 'notice', text: `Attached ${name}. It will be sent with your next message.` });
        return;
      }
      case '/detach':
        setAttachments([]);
        addItem({ type: 'notice', text: 'Staged attachments removed.' });
        return;
      case '/mode':
      case '/build':
      case '/plan': {
        const requested = command === '/plan' ? 'plan' : command === '/build' ? 'build' : rest.toLowerCase();
        if (!requested) {
          addItem({ type: 'notice', text: `Current mode: ${modeRef.current}. Use /mode build or /mode plan.` });
          return;
        }
        if (requested !== 'build' && requested !== 'plan') {
          addItem({ type: 'error', text: 'Mode must be "build" or "plan".' });
          return;
        }
        changeMode(requested);
        return;
      }
      case '/model': {
        if (!rest) {
          const providers = engine.listProviders();
          const lines = [
            `Current model: ${modelRef.current}`,
            '',
            ...providers.map((provider) => {
              const mark = provider.configured ? '●' : '○';
              const models = provider.suggestedModels.slice(0, 4).join(', ');
              return `${mark} ${provider.id.padEnd(11)} ${provider.configured ? '' : '(not configured) '}${models}`;
            }),
            '',
            'Switch with /model provider/model (e.g. /model anthropic/claude-sonnet-4-5).',
          ];
          addItem({ type: 'notice', text: lines.join('\n') });
          return;
        }
        await withBusy(async () => {
          const selection = await engine.setDefaultModel(rest);
          const next = `${selection.provider}/${selection.model}`;
          modelRef.current = next;
          setModel(next);
          addItem({ type: 'notice', text: `Model set to ${next}.` });
        });
        return;
      }
      case '/new': {
        abortRef.current?.abort();
        const next = engine.createSession({ title: 'New conversation', mode: modeRef.current, workspace: engine.paths.workspace });
        createdSessionRef.current = true;
        sessionRef.current = next;
        setSession(next);
        setItems([]);
        setStaticKey((key) => key + 1);
        setLive('', '');
        setUsage(null);
        addItem({ type: 'notice', text: `New session ${next.id}.` });
        return;
      }
      case '/sessions': {
        const sessions = engine.listSessions({ limit: 12 });
        if (sessions.length === 0) {
          addItem({ type: 'notice', text: 'No sessions yet.' });
          return;
        }
        addItem({
          type: 'notice',
          text: [
            'Recent sessions:',
            ...sessions.map(
              (entry) =>
                `  ${entry.id}  ${entry.mode.toUpperCase().padEnd(5)}  ${entry.title}  ${new Date(entry.updatedAt).toLocaleString()}`,
            ),
            '',
            'Use /resume <id> to continue one.',
          ].join('\n'),
        });
        return;
      }
      case '/search': {
        if (!rest) {
          addItem({ type: 'error', text: 'Usage: /search <text>' });
          return;
        }
        const matches = engine.searchSessions(rest, { limit: 12 });
        addItem({
          type: 'notice',
          text:
            matches.length === 0
              ? `No sessions matched “${rest}”.`
              : [
                  `Sessions matching “${rest}”:`,
                  ...matches.map(
                    (entry) =>
                      `  ${entry.id}  ${entry.mode.toUpperCase().padEnd(5)}  ${entry.title}${entry.preview ? `\n    ${entry.preview}` : ''}`,
                  ),
                  '',
                  'Use /resume <id> to continue one.',
                ].join('\n'),
        });
        return;
      }
      case '/undo': {
        await withBusy(async () => {
          const result = await engine.undoLastRun(sessionRef.current.id);
          if (!result) {
            addItem({ type: 'notice', text: 'Nothing to undo in this session.' });
            return;
          }
          const lines = [
            result.files.length > 0
              ? `Restored ${result.files.length} file${result.files.length === 1 ? '' : 's'} from the last run:`
              : 'No files were restored.',
            ...result.files.map((file) => `  ↶ ${file}`),
          ];
          if (result.failed.length > 0) {
            lines.push('', 'Failed:');
            for (const failure of result.failed) lines.push(`  ✖ ${failure.path} — ${failure.error}`);
          }
          addItem({ type: 'notice', text: lines.join('\n') });
        });
        return;
      }
      case '/resume': {
        if (!rest) {
          addItem({ type: 'error', text: 'Usage: /resume <session-id>' });
          return;
        }
        const match = engine
          .listSessions({ limit: 100 })
          .find((entry) => entry.id === rest || entry.id.startsWith(rest));
        if (!match) {
          addItem({ type: 'error', text: `No session matching ${rest}.` });
          return;
        }
        loadSession(match);
        return;
      }
      case '/remember': {
        if (!rest) {
          addItem({ type: 'error', text: 'Usage: /remember <fact or preference>' });
          return;
        }
        await withBusy(async () => {
          const entry = await engine.remember(rest, { kind: 'fact', sourceSession: sessionRef.current.id });
          addItem({ type: 'notice', text: `Remembered: ${entry.content}` });
        });
        return;
      }
      case '/memory': {
        await withBusy(async () => {
          if (rest) {
            const entries = await engine.searchMemory(rest, 10);
            if (entries.length === 0) {
              addItem({ type: 'notice', text: `No memories found for “${rest}”.` });
              return;
            }
            addItem({
              type: 'notice',
              text: ['Matching memories:', ...entries.map((entry) => `  [${entry.kind}] ${entry.content}`)].join('\n'),
            });
            return;
          }
          const entries = engine.listMemories({ limit: 10 });
          addItem({
            type: 'notice',
            text: [
              `${engine.memory.count()} memories stored in ${engine.paths.databaseFile}`,
              ...entries.map((entry) => `  [${entry.kind}] ${entry.content}`),
              '',
              'Search with /memory <query>. The user model lives in USER.md.',
            ].join('\n'),
          });
        });
        return;
      }
      case '/skills': {
        await withBusy(async () => {
          if (rest) {
            const matches = await engine.searchSkills(rest, 8);
            addItem({
              type: 'notice',
              text:
                matches.length === 0
                  ? `No skills matched “${rest}”.`
                  : ['Matching skills:', ...matches.map((skill) => `  ${skill.name} — ${skill.description}`)].join('\n'),
            });
            return;
          }
          const skills = engine.listSkills();
          const pinned = new Set(sessionRef.current.skillIds ?? []);
          addItem({
            type: 'notice',
            text:
              skills.length === 0
                ? 'No skills yet. Nero can create them automatically after complex tasks.'
                : [
                    'Skills:',
                    ...skills.map(
                      (skill) =>
                        `  ${pinned.has(skill.id) ? '◉' : '·'} ${skill.name}${skill.enabled ? '' : ' [disabled]'} — ${skill.description}`,
                    ),
                    '',
                    'View one with /skill <name>. Pin with /pin <name>, remove with /unpin <name>.',
                  ].join('\n'),
          });
        });
        return;
      }
      case '/skill': {
        const skill = rest ? engine.getSkill(rest) : undefined;
        if (!skill) {
          addItem({ type: 'error', text: rest ? `Skill not found: ${rest}` : 'Usage: /skill <name>' });
          return;
        }
        addItem({
          type: 'assistant',
          text: `### ${skill.name}\n\n${skill.description}\n\n${skill.content}\n\n_${skill.path}_`,
        });
        return;
      }
      case '/pin':
      case '/unpin': {
        const pinning = command === '/pin';
        if (!rest) {
          addItem({ type: 'error', text: `Usage: ${command} <skill name>` });
          return;
        }
        const skills = engine.listSkills();
        const current = sessionRef.current.skillIds ?? [];
        const match = skills.find(
          (skill) =>
            skill.name.toLowerCase() === rest.toLowerCase() ||
            skill.id === rest ||
            (skill.name.toLowerCase().startsWith(rest.toLowerCase()) && current.includes(skill.id)),
        );
        if (!match) {
          addItem({ type: 'error', text: `Skill not found: ${rest}` });
          return;
        }
        if (!match.enabled && pinning) {
          addItem({ type: 'error', text: `Skill “${match.name}” is disabled. Enable it first (Desktop → Skills, or \`nero skills enable\`).` });
          return;
        }
        const next = pinning
          ? current.includes(match.id)
            ? current
            : [...current, match.id]
          : current.filter((id) => id !== match.id);
        engine.setSessionSkills(sessionRef.current.id, next);
        const updated = { ...sessionRef.current, skillIds: next };
        sessionRef.current = updated;
        setSession(updated);
        addItem({
          type: 'notice',
          text: pinning
            ? current.includes(match.id)
              ? `“${match.name}” is already pinned to this session.`
              : `Pinned “${match.name}” to this session. Its guide is injected on every turn.`
            : `Unpinned “${match.name}”.`,
        });
        return;
      }
      case '/schedule': {
        if (!rest) {
          addItem({ type: 'error', text: 'Usage: /schedule send me a daily summary at 8am on Telegram' });
          return;
        }
        await withBusy(async () => {
          const { schedule, parsed } = await engine.createScheduleFromText(rest, {
            source: { channel: 'cli' },
            timezone: engine.config.scheduler.timezone,
          });
          addItem({
            type: 'notice',
            text: [
              `Scheduled ${schedule.id}: ${schedule.name}`,
              `  ${humanizeCron(schedule.cron)} (${schedule.cron}, ${schedule.timezone})`,
              `  next: ${schedule.nextRun ? new Date(schedule.nextRun).toLocaleString() : 'pending'}`,
              `  delivery: ${schedule.channel}${schedule.target ? ` → ${schedule.target}` : ''} · mode ${schedule.mode}`,
              parsed.explanation ? `  ${parsed.explanation}` : '',
              '',
              'Scheduled jobs run while a Nero host is active: `nero gateway` on your VPS or the Desktop app.',
            ]
              .filter(Boolean)
              .join('\n'),
          });
        });
        return;
      }
      case '/schedules': {
        const schedules = engine.listSchedules();
        addItem({
          type: 'notice',
          text:
            schedules.length === 0
              ? 'No scheduled tasks.'
              : [
                  'Scheduled tasks:',
                  ...schedules.map(
                    (schedule) =>
                      `  ${schedule.id}  ${schedule.enabled ? 'on ' : 'off'}  ${humanizeCron(schedule.cron)}  ${schedule.name}  → ${schedule.channel}`,
                  ),
                  '',
                  'Manage from the CLI with `nero schedule` or the Desktop app.',
                ].join('\n'),
        });
        return;
      }
      case '/unschedule': {
        if (!rest) {
          addItem({ type: 'error', text: 'Usage: /unschedule <schedule-id>' });
          return;
        }
        const removed = engine.deleteSchedule(rest);
        addItem({ type: 'notice', text: removed ? `Removed schedule ${rest}.` : `No schedule ${rest}.` });
        return;
      }
      case '/mcp': {
        const [sub, ...subRest] = rest.split(/\s+/).filter(Boolean);
        if (sub === 'reload') {
          await withBusy(async () => {
            const statuses = await engine.reloadMcp();
            addItem({
              type: 'notice',
              text: statuses.length === 0 ? 'No MCP servers configured.' : `Reloaded ${statuses.length} MCP server(s).`,
            });
          });
          return;
        }
        if (sub === 'tools') {
          const server = subRest.join(' ');
          const tools = engine.listMcpTools().filter((tool) => !server || tool.server === server);
          addItem({
            type: 'notice',
            text:
              tools.length === 0
                ? server
                  ? `No MCP tools from "${server}".`
                  : 'No MCP tools available.'
                : [
                    server ? `MCP tools from ${server}:` : 'MCP tools:',
                    ...tools.map(
                      (tool) =>
                        `  ${tool.exposedName}  ${tool.readOnly ? 'read-only' : tool.destructive ? 'destructive' : 'mutating'}\n    ${tool.description.split('\n')[0]}`,
                    ),
                    '',
                    'Add or edit servers with `nero mcp add`, then /mcp reload.',
                  ].join('\n'),
          });
          return;
        }
        if (sub === 'resources') {
          const server = subRest.join(' ') || undefined;
          const resources = engine.listMcpResources(server);
          const templates = engine.listMcpResourceTemplates(server);
          addItem({
            type: 'notice',
            text:
              resources.length === 0 && templates.length === 0
                ? server
                  ? `No MCP resources from "${server}".`
                  : 'No MCP resources available.'
                : [
                    ...(resources.length > 0
                      ? [
                          server ? `MCP resources from ${server}:` : 'MCP resources:',
                          ...resources.map(
                            (resource) =>
                              `  ${resource.uri}  ${resource.title ?? resource.name}${resource.mimeType ? ` (${resource.mimeType})` : ''}`,
                          ),
                        ]
                      : []),
                    ...(templates.length > 0
                      ? [
                          '',
                          'Resource templates:',
                          ...templates.map(
                            (template) => `  ${template.uriTemplate}  ${template.title ?? template.name}`,
                          ),
                        ]
                      : []),
                    '',
                    'Read one with /mcp read <server> <uri>.',
                  ].join('\n'),
          });
          return;
        }
        if (sub === 'read') {
          const [server, ...uriParts] = subRest;
          const uri = uriParts.join(' ');
          if (!server || !uri) {
            addItem({ type: 'error', text: 'Usage: /mcp read <server> <uri>' });
            return;
          }
          await withBusy(async () => {
            const result = await engine.readMcpResource(server, uri);
            addItem({ type: 'notice', text: result.text });
          });
          return;
        }
        if (sub === 'prompts') {
          const server = subRest.join(' ') || undefined;
          const prompts = engine.listMcpPrompts(server);
          addItem({
            type: 'notice',
            text:
              prompts.length === 0
                ? server
                  ? `No MCP prompts from "${server}".`
                  : 'No MCP prompts available.'
                : [
                    server ? `MCP prompts from ${server}:` : 'MCP prompts:',
                    ...prompts.map((prompt) => {
                      const args = prompt.arguments
                        .map((argument) => `${argument.name}${argument.required ? '*' : ''}`)
                        .join(', ');
                      return `  ${prompt.name}${args ? ` (${args})` : ''}\n    ${prompt.description?.split('\n')[0] ?? ''}`;
                    }),
                    '',
                    'Use one with /mcp prompt <server> <name> [key=value ...].',
                  ].join('\n'),
          });
          return;
        }
        if (sub === 'prompt') {
          const [server, name, ...argParts] = subRest;
          if (!server || !name) {
            addItem({ type: 'error', text: 'Usage: /mcp prompt <server> <name> [key=value ...]' });
            return;
          }
          const args: Record<string, string> = {};
          for (const part of argParts) {
            const index = part.indexOf('=');
            if (index <= 0) {
              addItem({ type: 'error', text: `Prompt arguments use key=value, got "${part}".` });
              return;
            }
            args[part.slice(0, index)] = part.slice(index + 1);
          }
          busyRef.current = true;
          setBusy(true);
          let promptText: string;
          try {
            const result = await engine.getMcpPrompt(server, name, args);
            promptText = result.text;
          } catch (error) {
            busyRef.current = false;
            setBusy(false);
            addItem({ type: 'error', text: error instanceof Error ? error.message : String(error) });
            return;
          }
          busyRef.current = false;
          setBusy(false);
          addItem({ type: 'user', text: promptText });
          void runChat(promptText);
          return;
        }
        if (sub === 'login') {
          const server = subRest.join(' ');
          addItem({
            type: 'notice',
            text: server
              ? `Run \`nero mcp login ${server}\` from a terminal to authorize this server, then /mcp reload.`
              : 'Usage: /mcp login <server> (run `nero mcp login <server>` in a terminal).',
          });
          return;
        }
        const statuses = engine.listMcpServers();
        addItem({
          type: 'notice',
          text:
            statuses.length === 0
              ? 'No MCP servers configured. Add one with `nero mcp add <name> --command <executable>`.'
              : [
                  'MCP servers:',
                  ...statuses.map((status) => {
                    const mark =
                      status.state === 'ready'
                        ? '●'
                        : status.state === 'auth-required'
                          ? '⚿'
                          : status.state === 'error'
                            ? '✖'
                            : status.state === 'connecting'
                              ? '◐'
                              : '○';
                    const line = `  ${mark} ${status.name}  ${status.transport}  ${status.state}  ${status.toolCount} tool(s) · ${status.resourceCount} resource(s) · ${status.promptCount} prompt(s)${status.auth === 'authorized' ? ' · oauth' : ''}`;
                    const login = status.state === 'auth-required' ? `\n    Run \`nero mcp login ${status.name}\`, then /mcp reload.` : '';
                    return status.error ? `${line}\n    ${status.error}${login}` : line;
                  }),
                  '',
                  '/mcp tools|resources|prompts [server] · /mcp read <server> <uri> · /mcp prompt <server> <name> [key=value] · /mcp reload',
                ].join('\n'),
        });
        return;
      }
      case '/status': {
        const status = engine.getStatus();
        addItem({
          type: 'notice',
          text: [
            `Nero v${status.version} · ${status.model} · ${status.mode} mode`,
            `Home: ${status.home}`,
            `Workspace: ${status.workspace}`,
            `Sessions: ${status.sessions} · memories: ${status.memories} · skills: ${status.skills} · schedules: ${status.schedules}`,
            `MCP: ${status.mcp.filter((server) => server.state === 'ready').length}/${status.mcp.length} server(s) ready`,
            `Browser: ${status.browser.enabled ? (status.browser.running ? `running · ${status.browser.sessions} page(s)` : 'ready (not launched)') : 'disabled'}`,
            `Vision: ${status.vision.enabled ? (status.vision.provider ? `${status.vision.provider}/${status.vision.model ?? 'default'}` : 'enabled · no provider') : 'disabled'}`,
            `Search: ${status.search.enabled ? `${status.search.provider}${status.search.configured ? '' : ' · not configured'}` : 'disabled'}`,
            `Providers: ${status.providers.filter((provider) => provider.configured).map((provider) => provider.id).join(', ') || 'none configured'}`,
          ].join('\n'),
        });
        return;
      }
      case '/init': {
        const result = initializeNero(engine.paths);
        addItem({
          type: 'notice',
          text: result.neroMd ? `Created ${result.neroMd}.` : `NERO.md already exists at ${engine.paths.workspace}/NERO.md.`,
        });
        return;
      }
      case '/clear': {
        setItems([]);
        setStaticKey((key) => key + 1);
        return;
      }
      case '/quit':
      case '/exit':
        exitApp();
        return;
      default:
        addItem({ type: 'error', text: `Unknown command ${command}. Type /help.` });
    }
  }

  async function runChat(prompt: string, files: AttachmentInput[] = []): Promise<void> {
    if (busyRef.current) return;
    setBusy(true);
    setActiveTool(null);
    activeToolRef.current = null;
    setLive('', '');
    const controller = new AbortController();
    abortRef.current = controller;
    let gotTerminalEvent = false;

    try {
      for await (const event of engine.chat(prompt, {
        sessionId: sessionRef.current.id,
        mode: modeRef.current,
        model: modelRef.current,
        source: { channel: 'cli', userId: process.env.USER, userName: process.env.USER },
        signal: controller.signal,
        approve: requestApproval,
        attachments: files,
      })) {
        if (!mountedRef.current) break;
        switch (event.type) {
          case 'session':
            setSession((previous) => ({ ...previous, title: event.title, mode: event.mode }));
            break;
          case 'title':
            setSession((previous) => ({ ...previous, title: event.title }));
            break;
          case 'text-delta':
            appendLive(event.text);
            break;
          case 'reasoning-delta':
            if (engine.config.ui.showReasoning) appendLive(event.text, true);
            break;
          case 'tool-start': {
            commitLive();
            const activity = { name: event.name, args: summarizeToolArgs(event.name, event.args) };
            activeToolRef.current = activity;
            setActiveTool(activity);
            break;
          }
          case 'tool-result': {
            const activity = activeToolRef.current;
            addItem({
              type: 'tool',
              name: event.name,
              args: activity?.name === event.name ? activity.args : '',
              output: event.content,
              isError: event.isError,
              durationMs: event.durationMs,
            });
            activeToolRef.current = null;
            setActiveTool(null);
            break;
          }
          case 'plan':
            addItem({ type: 'plan', steps: event.steps, mode: event.mode });
            break;
          case 'notice':
            addItem({ type: 'notice', text: event.message });
            break;
          case 'usage':
            setUsage({ tokens: event.usage.totalTokens, steps: event.usage.steps });
            break;
          case 'error': {
            commitLive();
            if (controller.signal.aborted) addItem({ type: 'notice', text: 'Run cancelled.' });
            else addItem({ type: 'error', text: event.message });
            setActiveTool(null);
            activeToolRef.current = null;
            gotTerminalEvent = true;
            break;
          }
          case 'done': {
            const hadLiveText = Boolean(liveTextRef.current.trim());
            commitLive();
            if (!hadLiveText && event.content.trim()) addItem({ type: 'assistant', text: event.content });
            setUsage({ tokens: event.usage.totalTokens, steps: event.usage.steps });
            const latest = engine.getSession(event.sessionId);
            if (latest) {
              sessionRef.current = latest;
              setSession(latest);
            }
            setActiveTool(null);
            activeToolRef.current = null;
            gotTerminalEvent = true;
            break;
          }
        }
      }
      if (!gotTerminalEvent && mountedRef.current) commitLive();
    } catch (error) {
      commitLive();
      if (mountedRef.current) {
        addItem({
          type: 'error',
          text: controller.signal.aborted ? 'Run cancelled.' : error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      abortRef.current = null;
      activeToolRef.current = null;
      if (mountedRef.current) {
        setActiveTool(null);
        setBusy(false);
        setLive('', '');
      } else {
        busyRef.current = false;
      }
    }
  }

  useEffect(() => {
    function onSigint(): void {
      abortRef.current?.abort();
      approvalResolveRef.current?.(false);
      if (createdSessionRef.current) {
        const current = engine.getSession(sessionRef.current.id);
        if (current && (current.messageCount ?? 0) === 0) engine.deleteSession(current.id);
      }
      exit();
    }
    process.once('SIGINT', onSigint);
    return () => {
      process.removeListener('SIGINT', onSigint);
    };
  }, [engine, exit]);

  useInput((inputValue, key) => {
    if (approval) {
      const answer = inputValue.toLowerCase();
      if (answer === 'y') {
        resolveApproval(true);
        return;
      }
      if (answer === 's' && approval.key) {
        resolveApproval({ approved: true, scope: 'session' });
        return;
      }
      if (answer === 'a' && approval.key) {
        resolveApproval({ approved: true, scope: 'project' });
        return;
      }
      if (answer === 'n' || key.escape) {
        resolveApproval(false);
        return;
      }
      if (key.ctrl && inputValue === 'c') {
        resolveApproval(false);
        abortRef.current?.abort();
      }
      return;
    }

    if (busyRef.current) {
      if (key.escape || (key.ctrl && inputValue === 'c')) {
        if (key.ctrl) {
          if (exitArmed) exitApp();
          else armExit();
        }
        abortRef.current?.abort();
      }
      return;
    }

    if (key.ctrl && inputValue === 'c') {
      if (exitArmed) {
        exitApp();
      } else {
        armExit();
      }
      return;
    }

    if (key.escape) {
      setExitArmed(false);
      return;
    }

    if (exitArmed) setExitArmed(false);

    if (key.tab && key.shift) {
      changeMode(modeRef.current === 'build' ? 'plan' : 'build');
      return;
    }

    if (key.ctrl && inputValue === 't') {
      changeMode(modeRef.current === 'build' ? 'plan' : 'build');
      return;
    }

    if (key.return) {
      if (key.shift) {
        const next = `${input.slice(0, cursor)}\n${input.slice(cursor)}`;
        setInput(next);
        setCursor(cursor + 1);
        return;
      }
      submit();
      return;
    }

    if (key.upArrow || key.downArrow) {
      if (history.length === 0) return;
      let nextIndex = historyIndex;
      if (key.upArrow) nextIndex = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
      else nextIndex = historyIndex === -1 ? -1 : Math.min(history.length - 1, historyIndex + 1);
      if (nextIndex === history.length - 1 && key.downArrow) nextIndex = -1;
      setHistoryIndex(nextIndex);
      const value = nextIndex === -1 ? '' : history[nextIndex] ?? '';
      setInput(value);
      setCursor(value.length);
      return;
    }

    if (key.leftArrow) {
      setCursor((value) => Math.max(0, value - 1));
      return;
    }
    if (key.rightArrow) {
      setCursor((value) => Math.min(input.length, value + 1));
      return;
    }
    if (key.home || (key.ctrl && inputValue === 'a')) {
      setCursor(0);
      return;
    }
    if (key.end || (key.ctrl && inputValue === 'e')) {
      setCursor(input.length);
      return;
    }
    if (key.ctrl && inputValue === 'u') {
      setInput('');
      setCursor(0);
      return;
    }
    if (key.ctrl && inputValue === 'w') {
      const before = input.slice(0, cursor);
      const trimmed = before.replace(/\S+\s*$/, '');
      const next = trimmed + input.slice(cursor);
      setInput(next);
      setCursor(trimmed.length);
      return;
    }
    if (key.backspace) {
      if (cursor === 0) return;
      setInput(input.slice(0, cursor - 1) + input.slice(cursor));
      setCursor(cursor - 1);
      return;
    }
    if (key.delete) {
      if (cursor >= input.length) return;
      setInput(input.slice(0, cursor) + input.slice(cursor + 1));
      return;
    }
    if (key.tab && input.startsWith('/') && !input.includes(' ')) {
      const match = COMMANDS.find((command) => command.name.startsWith(input));
      if (match) {
        setInput(`${match.name} `);
        setCursor(match.name.length + 1);
      }
      return;
    }
    if (key.ctrl || key.meta || key.tab) return;
    if (!inputValue) return;
    setInput(input.slice(0, cursor) + inputValue + input.slice(cursor));
    setCursor(cursor + inputValue.length);
  });

  function submit(): void {
    if (busyRef.current) return;
    const value = input.trim();
    if (!value && attachments.length === 0) return;
    setInput('');
    setCursor(0);
    if (value) {
      setHistory((previous) => [...previous, value]);
      setHistoryIndex(-1);
    }
    setExitArmed(false);

    if (value.startsWith('/')) {
      void handleSlash(value);
      return;
    }

    const pending = attachments;
    setAttachments([]);
    const notes = pending.map((attachment) => `\n📎 ${attachment.name ?? attachment.path}`).join('');
    addItem({ type: 'user', text: `${value}${notes}` });
    void runChat(value, pending);
  }

  const suggestions =
    !busy && input.startsWith('/') && !input.includes(' ')
      ? COMMANDS.filter((command) => command.name.startsWith(input.toLowerCase())).slice(0, 6)
      : [];
  const spinner = SPINNER[spinnerFrame] ?? '⠋';
  const status = approval
    ? 'waiting for approval'
    : activeTool
      ? `running ${activeTool.name}`
      : busy
        ? 'thinking'
        : 'idle';
  const reasoningTail = liveReasoning ? tailLines(liveReasoning, 6) : '';

  return (
    <Box flexDirection="column">
      <Header
        mode={mode}
        model={model}
        sessionId={session.id}
        workspace={session.workspace}
        busy={busy || Boolean(approval)}
        spinner={spinner}
        status={status}
      />

      <Static key={staticKey} items={items}>
        {(item) => <StaticItemView key={item.id} item={item} />}
      </Static>

      {items.length === 0 && !liveText && !busy && !approval ? (
        <Welcome workspace={session.workspace} />
      ) : null}

      {reasoningTail ? (
        <Box marginTop={1} flexDirection="column">
          <Text color={palette.faint}>thinking</Text>
          <Text dimColor italic>
            {reasoningTail}
          </Text>
        </Box>
      ) : null}

      {liveText ? (
        <Box marginTop={1} flexDirection="column">
          <Markdown text={liveText} streaming />
          <Text color={palette.accent} bold>
            ▌
          </Text>
        </Box>
      ) : null}

      {busy && !liveText && !approval ? (
        <Box marginTop={1}>
          <Text color={palette.accent}>{spinner} </Text>
          <Text dimColor>{activeTool ? `running ${activeTool.name}` : 'thinking'}</Text>
          {activeTool?.args ? <Text dimColor>{`  ${activeTool.args}`}</Text> : null}
        </Box>
      ) : null}

      {approval ? (
        <ApprovalPanel
          action={approval.action}
          summary={approval.summary}
          detail={approval.detail}
          diff={approval.diff}
          risk={approval.risk}
          canRemember={Boolean(approval.key)}
        />
      ) : busy ? (
        <Box marginTop={1}>
          <Text dimColor>esc to cancel · Nero is working…</Text>
        </Box>
      ) : (
        <>
          {attachments.length > 0 ? (
            <Box paddingLeft={2} marginTop={1}>
              <Text color={palette.accent}>📎 </Text>
              <Text dimColor>{attachments.map((attachment) => attachment.name ?? attachment.path).join(' · ')}</Text>
            </Box>
          ) : null}
          <PromptInput value={input} cursor={cursor} />
          {suggestions.length > 0 ? (
            <Box flexDirection="column" paddingLeft={2} marginTop={0}>
              {suggestions.map((command) => (
                <Text key={command.name} dimColor>
                  <Text color={palette.cyan}>{command.name.padEnd(12)}</Text> {command.description}
                </Text>
              ))}
            </Box>
          ) : null}
        </>
      )}

      {usage?.steps && usage.steps > 0 ? (
        <Box marginTop={1}>
          <StepProgress
            current={calculateStepProgress(usage.steps).current}
            total={calculateStepProgress(usage.steps).total}
            width={60}
          />
        </Box>
      ) : null}

      <HintBar mode={mode} tokens={usage?.tokens} exitArmed={exitArmed} />
    </Box>
  );
}
