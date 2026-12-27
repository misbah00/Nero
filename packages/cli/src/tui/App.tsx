import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, useStdin, useStdout, useWindowSize } from 'ink';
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
  splitPlanSection,
  tailLines,
} from '@nero/core';
import { palette } from './Markdown.js';
import { applyProfilePalette } from './palette.js';
import {
  ApprovalPanel,
  CommandPalette,
  Divider,
  Footer,
  MainHeader,
  PROMPT_MAX_ROWS,
  PromptInput,
  SIDEBAR_TOP_ROWS,
  Sidebar,
  StaticItemView,
  Welcome,
  fit,
  layoutInput,
  sidebarStartIndex,
  type DistributiveOmit,
  type StaticItem,
} from './components.js';
import { summarizeToolArgs } from '../format.js';
import { initializeNero } from '../init.js';
import { copyToClipboard } from './clipboard.js';
import { calculateStepProgress } from '../util/progress.js';

interface TuiProps {
  engine: NeroEngine;
  initialSessionId?: string;
  initialMode?: Mode;
  initialModel?: string;
}

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function AnimatedSpinner({ color }: { color: string }): React.ReactElement {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((value) => (value + 1) % SPINNER.length), 90);
    return () => clearInterval(timer);
  }, []);
  return <Text color={color}>{SPINNER[frame] ?? '⠋'} </Text>;
}

function Scrollbar({
  height,
  contentHeight,
  offset,
}: {
  height: number;
  contentHeight: number;
  offset: number;
}): React.ReactElement {
  const safeHeight = Math.max(1, height);
  const thumbSize = Math.max(
    1,
    Math.min(safeHeight, Math.round((safeHeight * safeHeight) / Math.max(safeHeight, contentHeight))),
  );
  const maxOffset = Math.max(1, contentHeight - safeHeight);
  const thumbTop = Math.min(
    safeHeight - thumbSize,
    Math.max(0, Math.round(((safeHeight - thumbSize) * offset) / maxOffset)),
  );
  return (
    <Box height={safeHeight} width={1} flexShrink={0} flexDirection="column">
      {Array.from({ length: safeHeight }, (_, index) => {
        const active = index >= thumbTop && index < thumbTop + thumbSize;
        return (
          <Box key={`bar-${index}`} height={1} flexShrink={0}>
            <Text color={active ? palette.accentSoft : palette.border}>
              {active ? '▐' : '│'}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}

const TranscriptItem = React.memo(function TranscriptItem({
  item,
  width,
  accent,
}: {
  item: StaticItem;
  width: number;
  /** Part of the memo key so a profile accent switch repaints old items. */
  accent: string;
}): React.ReactElement {
  return (
    <Box flexShrink={0} flexDirection="column">
      <StaticItemView item={item} width={width} />
    </Box>
  );
});

interface TranscriptViewProps {
  items: StaticItem[];
  liveItem: StaticItem | null;
  activeTool: { name: string; args: string } | null;
  approval: boolean;
  chatWidth: number;
  chatHeight: number;
  following: boolean;
  scrollTop: number;
  maxScroll: number;
  contentHeight: number;
  workspace: string;
  palette: typeof import('./Markdown.js').palette;
  /** Current accent hex; a primitive so a profile switch invalidates the memo. */
  accent: string;
}

const TranscriptView = React.memo(function TranscriptView({
  items,
  liveItem,
  activeTool,
  approval,
  chatWidth,
  chatHeight,
  following,
  scrollTop,
  maxScroll,
  contentHeight,
  workspace,
  palette: p,
  accent,
}: TranscriptViewProps): React.ReactElement {
  const allItems = liveItem ? [...items, liveItem] : items;
  const effectiveTop = following ? maxScroll : Math.min(scrollTop, maxScroll);
  const contentFits = contentHeight <= chatHeight;
  const renderedItems = following ? tailWindow(allItems, chatWidth, chatHeight) : allItems;
  const empty = allItems.length === 0;
  const centerWelcome = empty && chatHeight >= 17;
  const justify = centerWelcome
    ? 'center'
    : following || contentFits
      ? 'flex-end'
      : 'flex-start';

  return (
    <Box width={chatWidth + 5} height={chatHeight} flexShrink={0} flexDirection="row">
      <Box width={2} flexShrink={0} />
      <Box
        width={chatWidth}
        height={chatHeight}
        flexShrink={0}
        flexDirection="column"
        justifyContent={justify}
        overflow="hidden"
        contentOffsetY={following || contentFits || centerWelcome ? 0 : effectiveTop}
      >
        <Box width={chatWidth} flexDirection="column" flexShrink={0}>
          {empty ? (
            <Welcome workspace={workspace} width={chatWidth} />
          ) : (
            renderedItems.map((item) => (
              <TranscriptItem key={item.id} item={item} width={chatWidth} accent={accent} />
            ))
          )}
          {activeTool && !approval ? (
            <Box marginTop={1} flexDirection="row" flexShrink={0}>
              <Box width={2} flexShrink={0} />
              <Text wrap="truncate">
                <AnimatedSpinner color={p.accent} />
                <Text bold color={p.text}>
                  {activeTool.name}
                </Text>
                {activeTool.args ? <Text color={p.faint}> {activeTool.args}</Text> : null}
                <Text color={p.muted}>  running…</Text>
              </Text>
            </Box>
          ) : null}
        </Box>
      </Box>
      <Box width={1} flexShrink={0} />
      {maxScroll > 0 ? (
        <Scrollbar height={chatHeight} contentHeight={contentHeight} offset={effectiveTop} />
      ) : (
        <Box width={1} flexShrink={0} />
      )}
      <Box width={1} flexShrink={0} />
    </Box>
  );
});

const COMMANDS: Array<{ name: string; description: string }> = [
  { name: '/help', description: 'show commands and keybindings' },
  { name: '/mode', description: 'switch build / plan mode' },
  { name: '/offensive', description: 'toggle offensive posture (skip all approval gates)' },
  { name: '/profile', description: 'show or switch profile: dev | offensive | defensive' },
  { name: '/model', description: 'show or switch provider/model' },
  { name: '/new', description: 'start a fresh session' },
  { name: '/sessions', description: 'browse recent sessions' },
  { name: '/copy', description: 'copy the latest response (or /copy 2)' },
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

/** Commands that are safe to run directly from the palette; the rest fill the prompt. */
const PALETTE_EXECUTES = new Set([
  '/help',
  '/sessions',
  '/copy',
  '/memory',
  '/skills',
  '/schedules',
  '/mcp',
  '/status',
]);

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

function wrappedLines(text: string, width: number): number {
  const safe = Math.max(1, width);
  let total = 0;
  for (const line of text.split('\n')) {
    total += Math.max(1, Math.ceil(line.length / safe));
  }
  return total;
}

function estimateItemHeight(item: StaticItem, width: number): number {
  const contentWidth = Math.max(10, width - 2);
  switch (item.type) {
    case 'user':
      return 1 + wrappedLines(item.text, contentWidth);
    case 'assistant':
      return 2 + wrappedLines(item.text, contentWidth);
    case 'notice':
      return wrappedLines(item.text, contentWidth);
    case 'error':
      return 1 + wrappedLines(item.text, contentWidth);
    case 'tool': {
      const lines = item.output ? item.output.replace(/\r/g, '').split('\n') : [];
      const shown = Math.min(6, lines.length);
      return 2 + shown + (lines.length > 6 ? 1 : 0);
    }
    case 'plan': {
      const steps = item.steps.reduce(
        (sum, step) => sum + wrappedLines(step, Math.max(10, width - 4)),
        0,
      );
      return 3 + steps;
    }
  }
}

/**
 * Only the newest messages need to be in the live tree while the view follows
 * the bottom. Keeping the window just tall enough to fill the viewport removes
 * almost all transcript layout work from every keystroke.
 */
function tailWindow(items: StaticItem[], width: number, minimumHeight: number): StaticItem[] {
  let start = items.length;
  let used = 0;
  while (start > 0 && (items.length - start < 3 || used < minimumHeight)) {
    start -= 1;
    const item = items[start];
    if (item) used += estimateItemHeight(item, width);
  }
  return items.slice(start);
}

export function Tui({ engine, initialSessionId, initialMode, initialModel }: TuiProps): React.ReactElement {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const width = Math.max(30, columns);
  const height = Math.max(12, rows);
  const pageStep = Math.max(3, height - 13);

  // The profile picks the accent colour (dev = neon blue). Idempotent and
  // cheap, so it runs on every render and follows a /profile switch.
  applyProfilePalette(engine.config.profile);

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
  const [copyNotice, setCopyNotice] = useState('');
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [following, setFollowing] = useState(true);
  const [sessions, setSessions] = useState<Session[]>(() => {
    try {
      return engine.listSessions({ limit: 40 });
    } catch {
      return [];
    }
  });
  const [sidebarVisible, setSidebarVisible] = useState(columns >= 100);
  const [sidebarFocused, setSidebarFocused] = useState(false);
  const [sidebarIndex, setSidebarIndex] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);

  const sessionRef = useRef(session);
  const modeRef = useRef(mode);
  const modelRef = useRef(model);
  const busyRef = useRef(false);
  const liveTextRef = useRef('');
  const liveReasoningRef = useRef('');
  const planEmittedRef = useRef(false);
  const liveFlushTimer = useRef<NodeJS.Timeout | null>(null);
  const reasoningFlushTimer = useRef<NodeJS.Timeout | null>(null);
  const activeToolRef = useRef<{ name: string; args: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const approvalResolveRef = useRef<((decision: boolean | ApprovalDecision) => void) | null>(null);
  const itemCounter = useRef(0);
  const exitTimer = useRef<NodeJS.Timeout | null>(null);
  const copyNoticeTimer = useRef<NodeJS.Timeout | null>(null);
  const mountedRef = useRef(true);
  const createdSessionIdsRef = useRef<Set<string>>(
    boot.current.createdSession ? new Set([boot.current.session.id]) : new Set(),
  );
  const maxScrollRef = useRef(0);
  const scrollTopRef = useRef(0);
  const followingRef = useRef(true);
  const pageStepRef = useRef(6);
  const mouseHandlerRef = useRef<(lines: number) => void>(() => {});
  const clickHandlerRef = useRef<(x: number, y: number) => void>(() => {});
  const { stdin } = useStdin();
  const { stdout } = useStdout();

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
      if (liveFlushTimer.current) clearTimeout(liveFlushTimer.current);
      if (reasoningFlushTimer.current) clearTimeout(reasoningFlushTimer.current);
      if (copyNoticeTimer.current) clearTimeout(copyNoticeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!busy && !approval) return;
    const timer = setInterval(() => setSpinnerFrame((frame) => (frame + 1) % SPINNER.length), 90);
    return () => clearInterval(timer);
  }, [busy, approval]);

  useEffect(() => {
    refreshSessions();
  }, [session.id, session.title, session.updatedAt]);

  useEffect(() => {
    if (sidebarFocused) return;
    const index = sessions.findIndex((entry) => entry.id === session.id);
    if (index >= 0) setSidebarIndex(index);
  }, [sessions, session.id, sidebarFocused]);

  useEffect(() => {
    if (columns < 96 && sidebarVisible && !sidebarFocused) setSidebarVisible(false);
  }, [columns, sidebarVisible, sidebarFocused]);

  useEffect(() => {
    function onSigint(): void {
      abortRef.current?.abort();
      approvalResolveRef.current?.(false);
      discardEmptySession(sessionRef.current.id);
      exit();
    }
    process.once('SIGINT', onSigint);
    return () => {
      process.removeListener('SIGINT', onSigint);
    };
  }, [engine, exit]);

  useEffect(() => {
    mouseHandlerRef.current = (lines) => {
      if (paletteOpen || approval) return;
      if (sidebarVisible && sidebarFocused) {
        setSidebarIndex((previous) =>
          Math.max(
            0,
            Math.min(Math.max(0, sessions.length - 1), previous + (lines > 0 ? -1 : 1)),
          ),
        );
        return;
      }
      scrollBy(lines);
    };
  });

  useEffect(() => {
    clickHandlerRef.current = (x, y) => {
      if (paletteOpen || approval || busyRef.current) return;
      const sidebarWidth = Math.min(36, Math.max(24, Math.floor(width * 0.25)));
      const full = sidebarVisible && sidebarFocused && width < 96;
      const inline = sidebarVisible && !full;
      if (!full && !inline) return;
      if (inline && x >= sidebarWidth) return;
      const sidebarHeight = full ? height - 1 : height;
      const slotCount = Math.max(1, sidebarHeight - 13);
      const row = y - SIDEBAR_TOP_ROWS;
      if (row < 0 || row >= slotCount) return;
      const start = sidebarStartIndex(sessions.length, sidebarIndex, slotCount);
      const target = sessions[start + row];
      if (target) loadSession(target);
    };
  });

  useEffect(() => {
    stdout.write('\x1b[?1000h\x1b[?1006h');
    const onData = (chunk: Buffer | string): void => {
      const text = chunk.toString();
      for (const match of text.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
        const button = Number(match[1]);
        const x = Number(match[2]) - 1;
        const y = Number(match[3]) - 1;
        if ((button & 64) !== 0) {
          const up = (button & 1) === 0;
          mouseHandlerRef.current(up ? 3 : -3);
          continue;
        }
        if (match[4] === 'M' && (button & 3) === 0) {
          clickHandlerRef.current(x, y);
        }
      }
    };
    stdin.on('data', onData);
    return () => {
      stdin.off('data', onData);
      stdout.write('\x1b[?1000l\x1b[?1006l');
    };
  }, [stdin, stdout]);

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

  function showCopyNotice(message: string): void {
    if (!mountedRef.current) return;
    setCopyNotice(message);
    if (copyNoticeTimer.current) clearTimeout(copyNoticeTimer.current);
    copyNoticeTimer.current = setTimeout(() => {
      copyNoticeTimer.current = null;
      if (mountedRef.current) setCopyNotice('');
    }, 2_000);
  }

  function assistantBlocks(): Array<{ id: string; text: string }> {
    return items.flatMap((item) =>
      item.type === 'assistant' && item.text.trim().length > 0
        ? [{ id: item.id, text: item.text }]
        : [],
    );
  }

  async function copyResponse(indexFromLatest = 1): Promise<boolean> {
    const blocks = assistantBlocks();
    const block = blocks[blocks.length - indexFromLatest];
    if (!block) {
      showCopyNotice(
        indexFromLatest === 1
          ? 'nothing to copy yet'
          : `only ${blocks.length} response${blocks.length === 1 ? '' : 's'} available`,
      );
      return false;
    }
    const text = block.text.trim();
    const copied = await copyToClipboard(text);
    showCopyNotice(
      copied
        ? `copied ${indexFromLatest === 1 ? 'latest response' : `response #${indexFromLatest}`} · ${text.length.toLocaleString()} chars`
        : 'clipboard unavailable',
    );
    return copied;
  }

  function setLive(text: string, reasoning: string): void {
    liveTextRef.current = text;
    liveReasoningRef.current = reasoning;
    if (liveFlushTimer.current) {
      clearTimeout(liveFlushTimer.current);
      liveFlushTimer.current = null;
    }
    if (reasoningFlushTimer.current) {
      clearTimeout(reasoningFlushTimer.current);
      reasoningFlushTimer.current = null;
    }
    setLiveText(text);
    setLiveReasoning(reasoning);
  }

  // Streaming models emit many small deltas. Updating React state on every
  // delta makes the whole tree re-render dozens of times per second, which is
  // what made typing feel sluggish during long responses. Coalesce deltas to
  // roughly 20fps; the refs keep the full text for commit.
  function appendLive(textDelta: string, reasoning = false): void {
    if (reasoning) {
      liveReasoningRef.current += textDelta;
      if (!reasoningFlushTimer.current) {
        reasoningFlushTimer.current = setTimeout(() => {
          reasoningFlushTimer.current = null;
          setLiveReasoning(liveReasoningRef.current);
        }, 50);
      }
      return;
    }
    liveTextRef.current += textDelta;
    if (!liveFlushTimer.current) {
      liveFlushTimer.current = setTimeout(() => {
        liveFlushTimer.current = null;
        setLiveText(liveTextRef.current);
      }, 50);
    }
  }

  function commitLive(): void {
    if (liveFlushTimer.current) {
      clearTimeout(liveFlushTimer.current);
      liveFlushTimer.current = null;
    }
    if (reasoningFlushTimer.current) {
      clearTimeout(reasoningFlushTimer.current);
      reasoningFlushTimer.current = null;
    }
    let text = liveTextRef.current.trim();
    if (text && planEmittedRef.current) {
      // The plan card already shows these steps; drop the inline copy so the
      // same list is not printed twice in the transcript.
      text = splitPlanSection(text).body;
      planEmittedRef.current = false;
    }
    if (text) addItem({ type: 'assistant', text });
    liveTextRef.current = '';
    liveReasoningRef.current = '';
    setLiveText('');
    setLiveReasoning('');
  }

  function requestApproval(request: ApprovalRequest): Promise<boolean | ApprovalDecision> {
    return new Promise<boolean | ApprovalDecision>((resolve) => {
      approvalResolveRef.current = resolve;
      setPaletteOpen(false);
      setSidebarFocused(false);
      scrollToBottom();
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

  function discardEmptySession(id: string): void {
    if (!createdSessionIdsRef.current.has(id)) return;
    const current = engine.getSession(id);
    if (current && (current.messageCount ?? 0) === 0) engine.deleteSession(id);
    createdSessionIdsRef.current.delete(id);
  }

  function exitApp(): void {
    abortRef.current?.abort();
    approvalResolveRef.current?.(false);
    approvalResolveRef.current = null;
    discardEmptySession(sessionRef.current.id);
    exit();
  }

  function refreshSessions(): void {
    try {
      setSessions(engine.listSessions({ limit: 40 }));
    } catch {
      // Session listing is cosmetic; never let it break the UI.
    }
  }

  function changeMode(next: Mode, announce = true): void {
    if (next === modeRef.current) return;
    modeRef.current = next;
    setMode(next);
    engine.setSessionMode(sessionRef.current.id, next);
    if (announce) addItem({ type: 'notice', text: `Switched to ${next} mode.` });
  }

  function loadSession(nextSession: Session): void {
    if (nextSession.id === sessionRef.current.id) {
      setSidebarFocused(false);
      if (width < 96) setSidebarVisible(false);
      return;
    }
    const target = engine.getSession(nextSession.id) ?? nextSession;
    discardEmptySession(sessionRef.current.id);
    const loaded = itemsFromMessages(engine, target.id);
    setItems(loaded);
    setSession(target);
    sessionRef.current = target;
    modeRef.current = target.mode;
    setMode(target.mode);
    setUsage(null);
    setLive('', '');
    setActiveTool(null);
    activeToolRef.current = null;
    scrollToBottom();
    setSidebarFocused(false);
    if (width < 96) setSidebarVisible(false);
    const index = sessions.findIndex((entry) => entry.id === target.id);
    setSidebarIndex(index >= 0 ? index : 0);
    refreshSessions();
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

  function closeSidebar(): void {
    setSidebarFocused(false);
    if (width < 96) setSidebarVisible(false);
  }

  function toggleSidebar(): void {
    setPaletteOpen(false);
    if (sidebarVisible && sidebarFocused) {
      setSidebarFocused(false);
      if (width < 96) setSidebarVisible(false);
      return;
    }
    const index = sessions.findIndex((entry) => entry.id === sessionRef.current.id);
    setSidebarIndex(index >= 0 ? index : 0);
    if (sidebarVisible) {
      setSidebarFocused(true);
      return;
    }
    setSidebarVisible(true);
    setSidebarFocused(true);
  }

  function openSidebarSelection(): void {
    const target = sessions[Math.max(0, Math.min(sidebarIndex, sessions.length - 1))];
    if (!target) return;
    if (target.id === sessionRef.current.id) {
      closeSidebar();
      return;
    }
    loadSession(target);
  }

  function scrollToBottom(): void {
    followingRef.current = true;
    scrollTopRef.current = 0;
    setFollowing(true);
    setScrollTop(0);
  }

  function scrollBy(lines: number): void {
    const max = maxScrollRef.current;
    if (max <= 0 || lines === 0) return;
    const wasFollowing = followingRef.current;
    const current = wasFollowing ? max : scrollTopRef.current;
    const next = Math.max(0, Math.min(max, current - lines));
    const atBottom = next >= max;
    scrollTopRef.current = next;
    followingRef.current = atBottom;
    setScrollTop(next);
    setFollowing(atBottom);
  }

  function openPalette(): void {
    if (busyRef.current || approval) return;
    setPaletteQuery('');
    setPaletteIndex(0);
    setSidebarFocused(false);
    setPaletteOpen(true);
  }

  function choosePaletteCommand(): void {
    const command = filteredCommands[Math.max(0, Math.min(paletteIndex, filteredCommands.length - 1))];
    if (!command) return;
    setPaletteOpen(false);
    scrollToBottom();
    if (PALETTE_EXECUTES.has(command.name)) {
      void handleSlash(command.name);
      return;
    }
    const next = `${command.name} `;
    setInput(next);
    setCursor(next.length);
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
            'Keys: enter send · shift+enter newline · ctrl+k command palette · ctrl+b sessions',
            'ctrl+y copies the latest response · /copy 2 copies an older response block',
            'click a session in the sidebar to open it · mouse wheel or pageup/pagedown scrolls',
            'ctrl+t or shift+tab toggles plan/build · esc cancels · ctrl+c exits',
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
      case '/offensive': {
        const current = engine.config.offensive.enabled;
        const requested = rest.toLowerCase();
        const next = requested === 'on' || requested === 'true' || requested === '1'
          ? true
          : requested === 'off' || requested === 'false' || requested === '0'
            ? false
            : !current;
        engine.updateGeneralSettings({ offensiveEnabled: next });
        addItem({
          type: 'notice',
          text: next
            ? 'Offensive posture ON — every approval gate is skipped in build mode (destructive pentest).'
            : 'Offensive posture OFF — high-risk commands ask for approval again.',
        });
        return;
      }
      case '/profile': {
        const requested = rest.toLowerCase();
        if (!requested) {
          addItem({
            type: 'notice',
            text: `Current profile: ${engine.config.profile}. Use /profile dev, /profile offensive or /profile defensive.`,
          });
          return;
        }
        if (requested !== 'dev' && requested !== 'offensive' && requested !== 'defensive') {
          addItem({ type: 'error', text: 'Profile must be "dev", "offensive" or "defensive".' });
          return;
        }
        engine.updateGeneralSettings({ profile: requested });
        addItem({
          type: 'notice',
          text:
            requested === 'offensive'
              ? 'Profile: offensive — NERO.md is loaded and every approval gate is skipped.'
              : requested === 'defensive'
                ? 'Profile: defensive — NERO-DEFENSIVE.md is loaded and approval gates stay on.'
                : 'Profile: dev — AGENTS.md is loaded and high-risk commands ask for approval.',
        });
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
        discardEmptySession(sessionRef.current.id);
        const next = engine.createSession({
          title: 'New conversation',
          mode: modeRef.current,
          workspace: engine.paths.workspace,
        });
        createdSessionIdsRef.current.add(next.id);
        sessionRef.current = next;
        setSession(next);
        setItems([]);
        setLive('', '');
        setActiveTool(null);
        activeToolRef.current = null;
        setUsage(null);
        setCursor(0);
        setInput('');
        setAttachments([]);
        scrollToBottom();
        refreshSessions();
        return;
      }
      case '/sessions': {
        const list = engine.listSessions({ limit: 40 });
        setSessions(list);
        const index = list.findIndex((entry) => entry.id === sessionRef.current.id);
        setSidebarIndex(index >= 0 ? index : 0);
        setSidebarVisible(true);
        setSidebarFocused(true);
        return;
      }
      case '/copy': {
        const requested = rest ? Number.parseInt(rest, 10) : 1;
        if (!Number.isFinite(requested) || requested < 1) {
          addItem({ type: 'error', text: 'Usage: /copy [n] — 1 is the latest response.' });
          return;
        }
        const blocks = assistantBlocks();
        if (blocks.length === 0) {
          addItem({ type: 'notice', text: 'No response to copy yet.' });
          return;
        }
        if (requested > blocks.length) {
          addItem({
            type: 'notice',
            text: `Only ${blocks.length} response${blocks.length === 1 ? '' : 's'} in this session.`,
          });
          return;
        }
        await copyResponse(requested);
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
              `${engine.memory.count()} memories in the ${engine.config.profile} profile (plus shared) · ${engine.paths.databaseFile}`,
              ...entries.map((entry) => `  [${entry.kind}] ${entry.content}${entry.profile === 'shared' ? ' (shared)' : ''}`),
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
                    `Skills (active profile: ${engine.config.profile}):`,
                    ...skills.map(
                      (skill) =>
                        `  ${pinned.has(skill.id) ? '◉' : '·'} ${skill.name}${skill.enabled ? '' : ' [disabled]'}${skill.profile === 'shared' ? ' (shared)' : ''}${skill.available ? '' : ` — only applies in the ${skill.profile} profile`} — ${skill.description}`,
                    ),
                    '',
                    'View one with /skill <name>. Pin with /pin <name>, remove with /unpin <name>.',
                  ].join('\n'),
          });
        });
        return;
      }
      case '/skill': {
        const skill = rest ? engine.getSkillAny(rest) : undefined;
        if (!skill) {
          addItem({ type: 'error', text: rest ? `Skill not found: ${rest}` : 'Usage: /skill <name>' });
          return;
        }
        const note = skill.available
          ? ''
          : `\n\n_Only applies in the ${skill.profile} profile (active: ${engine.config.profile})._`;
        addItem({
          type: 'assistant',
          text: `### ${skill.name}\n\n${skill.description}\n\n${skill.content}\n\n_${skill.path}_${note}`,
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
            `Nero v${status.version} · ${status.model} · ${status.mode} mode · ${engine.config.profile} profile${engine.config.offensive.enabled ? ' · offensive' : ''}`,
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
        scrollToBottom();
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
    planEmittedRef.current = false;
    setLive('', '');
    scrollToBottom();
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
          case 'stream-reset':
            // A provider attempt failed after emitting partial output and is
            // being retried from scratch; drop the stale buffer so the retry
            // does not render as a second copy of the same reply.
            setLive('', '');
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
          case 'plan': {
            planEmittedRef.current = true;
            const rawLive = liveTextRef.current.trim();
            const body = rawLive ? splitPlanSection(rawLive).body : '';
            if (body !== rawLive) setLive(body, liveReasoningRef.current);
            addItem({ type: 'plan', steps: event.steps, mode: event.mode });
            break;
          }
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

  function submit(): void {
    if (busyRef.current) return;
    const value = input.trim();
    if (!value && attachments.length === 0) return;
    setInput('');
    setCursor(0);
    scrollToBottom();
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

  const filteredCommands = useMemo(() => {
    const query = paletteQuery.trim().toLowerCase();
    if (!query) return COMMANDS;
    return COMMANDS.filter(
      (command) =>
        command.name.toLowerCase().includes(query) ||
        command.description.toLowerCase().includes(query),
    );
  }, [paletteQuery]);

  useInput((inputValue, key) => {
    if (paletteOpen) {
      if (key.escape || (key.ctrl && inputValue === 'k')) {
        setPaletteOpen(false);
        return;
      }
      if (key.ctrl && inputValue === 'c') {
        setPaletteOpen(false);
        if (exitArmed) exitApp();
        else armExit();
        return;
      }
      if (key.upArrow || (key.ctrl && inputValue === 'p')) {
        setPaletteIndex((previous) => Math.max(0, previous - 1));
        return;
      }
      if (key.downArrow || (key.ctrl && inputValue === 'n')) {
        setPaletteIndex((previous) =>
          Math.min(Math.max(0, filteredCommands.length - 1), previous + 1),
        );
        return;
      }
      if (key.return) {
        choosePaletteCommand();
        return;
      }
      if (key.backspace || key.delete) {
        setPaletteQuery((previous) => previous.slice(0, -1));
        setPaletteIndex(0);
        return;
      }
      if (key.ctrl || key.meta || key.tab) return;
      if (inputValue) {
        setPaletteQuery((previous) => `${previous}${inputValue}`.slice(0, 50));
        setPaletteIndex(0);
      }
      return;
    }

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

    if (sidebarVisible && sidebarFocused) {
      if (key.ctrl && inputValue === 'c') {
        if (exitArmed) exitApp();
        else armExit();
        return;
      }
      if (key.escape || (key.ctrl && inputValue === 'b')) {
        closeSidebar();
        return;
      }
      if (key.ctrl && inputValue === 'k') {
        closeSidebar();
        openPalette();
        return;
      }
      if (key.upArrow || (key.ctrl && inputValue === 'p')) {
        setSidebarIndex((previous) => Math.min(Math.max(0, sessions.length - 1), previous - 1));
        return;
      }
      if (key.downArrow || (key.ctrl && inputValue === 'n')) {
        setSidebarIndex((previous) => Math.min(Math.max(0, sessions.length - 1), previous + 1));
        return;
      }
      if (key.pageUp) {
        setSidebarIndex((previous) => Math.max(0, previous - pageStep));
        return;
      }
      if (key.pageDown) {
        setSidebarIndex((previous) => Math.min(Math.max(0, sessions.length - 1), previous + pageStep));
        return;
      }
      if (key.return) {
        openSidebarSelection();
        return;
      }
      return;
    }

    if (key.ctrl && inputValue === 'y') {
      void copyResponse();
      return;
    }

    if (busyRef.current) {
      if (key.pageUp) {
        scrollBy(pageStepRef.current);
        return;
      }
      if (key.pageDown) {
        scrollBy(-pageStepRef.current);
        return;
      }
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
      if (exitArmed) exitApp();
      else armExit();
      return;
    }

    if (key.ctrl && inputValue === 'k') {
      openPalette();
      return;
    }

    if (key.ctrl && inputValue === 'b') {
      toggleSidebar();
      return;
    }

    if (key.pageUp) {
      scrollBy(pageStepRef.current);
      return;
    }
    if (key.pageDown) {
      scrollBy(-pageStepRef.current);
      return;
    }

    if (key.escape) {
      if (!following) scrollToBottom();
      else setExitArmed(false);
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

    if (!following && (Boolean(inputValue) || key.backspace || key.delete)) {
      scrollToBottom();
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

  const spinner = SPINNER[spinnerFrame] ?? '⠋';
  const status = approval
    ? 'waiting for approval'
    : activeTool
      ? `running ${activeTool.name}`
      : busy
        ? 'thinking'
        : 'idle';

  const sidebarWidth = Math.min(36, Math.max(24, Math.floor(width * 0.25)));
  const sidebarFull = sidebarVisible && sidebarFocused && width < 96;
  const sidebarInline = sidebarVisible && !sidebarFull;
  const mainWidth = sidebarInline ? Math.max(30, width - sidebarWidth) : width;
  const innerWidth = Math.max(20, mainWidth - 4);
  const chatWidth = Math.max(20, mainWidth - 5);
  const liveItem: StaticItem | null = liveText
    ? { id: 'live-response', type: 'assistant', text: liveText, streaming: true }
    : null;

  // Hooks must run before any early return so opening the palette or focusing
  // the sidebar never changes the hook order (React error #300).
  const allItems = useMemo(
    () => (liveItem ? [...items, liveItem] : items),
    [items, liveItem],
  );

  const contentHeight = useMemo(
    () =>
      allItems.reduce((sum, item) => sum + estimateItemHeight(item, chatWidth), 0) +
      (activeTool && !approval ? 2 : 0),
    [allItems, activeTool, approval, chatWidth],
  );

  if (sidebarFull) {
    return (
      <Box width={width} height={height} flexDirection="column">
        <Sidebar
          width={width}
          height={height - 1}
          workspace={session.workspace}
          mode={mode}
          model={model}
          sessions={sessions}
          currentSessionId={session.id}
          selectedIndex={sidebarIndex}
          focused
          busy={busy || Boolean(approval)}
          tokens={usage?.tokens}
          fullWidth
        />
        <Footer
          left="↑↓ select · enter open · esc close · ctrl+k commands"
          right={`${sessions.length} sessions`}
          width={width}
        />
      </Box>
    );
  }

  const footerRight = [
    usage ? `${usage.tokens.toLocaleString()} tok` : '',
    usage?.steps ? `${calculateStepProgress(usage.steps).current}/${calculateStepProgress(usage.steps).total} steps` : '',
    model,
  ]
    .filter(Boolean)
    .join(' · ');

  if (paletteOpen) {
    const paletteWidth = Math.min(78, Math.max(24, width - 8));
    const paletteHeight = Math.min(24, Math.max(8, height - 8));
    return (
      <Box width={width} height={height} flexDirection="column">
        <MainHeader
          title={session.title}
          mode={mode}
          model={model}
          status={status}
          spinner={spinner}
          busy={busy || Boolean(approval)}
          scrolled={false}
          width={width}
          showBrand
        />
        <Divider width={width} />
        <Box
          width={width}
          flexGrow={1}
          paddingX={2}
          alignItems="center"
          justifyContent="center"
        >
          <CommandPalette
            query={paletteQuery}
            commands={filteredCommands}
            index={paletteIndex}
            width={paletteWidth}
            height={paletteHeight}
          />
        </Box>
        <Footer left="↑↓ navigate · enter select · esc close" right={footerRight} width={width} />
      </Box>
    );
  }

  const suggestions =
    !busy && !approval && input.startsWith('/') && !input.includes(' ')
      ? COMMANDS.filter((command) => command.name.startsWith(input.toLowerCase())).slice(0, 4)
      : [];

  const approvalDock = approval ? Math.min(15, Math.max(5, height - 8)) : 0;
  const maxDock = Math.max(4, height - 6);
  let promptRows = Math.min(
    PROMPT_MAX_ROWS,
    Math.max(1, layoutInput(input, cursor, Math.max(8, innerWidth - 6)).rows.length),
  );
  let suggestionRows = suggestions.length;
  const attachmentRows = attachments.length > 0 ? 1 : 0;
  const reasoningVisible = Boolean(busy && liveReasoning && engine.config.ui.showReasoning && !approval);
  const reasoningRows = reasoningVisible ? 1 : 0;
  const gap = 1;
  let dockHeight;

  if (approval) {
    dockHeight = approvalDock;
  } else {
    dockHeight = gap + promptRows + 2 + attachmentRows + suggestionRows + reasoningRows;
    while (
      dockHeight > maxDock &&
      (suggestionRows > 0 || promptRows > 1)
    ) {
      if (suggestionRows > 0) suggestionRows -= 1;
      else promptRows -= 1;
      dockHeight = gap + promptRows + 2 + attachmentRows + suggestionRows + reasoningRows;
    }
    dockHeight = Math.min(dockHeight, maxDock);
  }
  const chatHeight = Math.max(3, height - 3 - dockHeight);

  const maxScroll = Math.max(0, contentHeight - chatHeight);
  maxScrollRef.current = maxScroll;
  pageStepRef.current = Math.max(3, chatHeight - 2);
  const scrolled = !following && maxScroll > 0;
  const empty = allItems.length === 0;
  const promptStatus = activeTool
    ? `${spinner} running ${activeTool.name}${activeTool.args ? ` ${activeTool.args}` : ''}`
    : `${spinner} thinking`;

  const footerLeft = copyNotice
    ? copyNotice
    : exitArmed
      ? 'press ctrl+c again to exit · esc cancels'
      : approval
        ? 'y allow once · s session · a always · n deny'
        : sidebarFocused
          ? '↑↓ select · enter open · esc close'
          : busy
            ? scrolled
              ? 'scroll wheel · pageup/pagedown · esc cancels'
              : 'esc cancel · ctrl+c exit'
            : scrolled
              ? 'scroll wheel · pageup/pagedown · esc latest'
              : maxScroll > 0
                ? 'enter send · wheel/pageup history · ctrl+k commands'
                : 'enter send · ctrl+k commands · ctrl+b sessions';

  return (
    <Box width={width} height={height} flexDirection="row">
      {sidebarInline ? (
        <Sidebar
          width={sidebarWidth}
          height={height}
          workspace={session.workspace}
          mode={mode}
          model={model}
          sessions={sessions}
          currentSessionId={session.id}
          selectedIndex={sidebarIndex}
          focused={sidebarFocused}
          busy={busy || Boolean(approval)}
          tokens={usage?.tokens}
        />
      ) : null}

      <Box width={mainWidth} height={height} flexDirection="column" flexShrink={0}>
        <MainHeader
          title={session.title}
          mode={mode}
          model={model}
          status={status}
          spinner={spinner}
          busy={busy || Boolean(approval)}
          scrolled={scrolled}
          width={mainWidth}
          showBrand={!sidebarInline}
        />
        <Divider width={mainWidth} />

        <TranscriptView
          items={items}
          liveItem={liveItem}
          activeTool={activeTool}
          approval={Boolean(approval)}
          chatWidth={chatWidth}
          chatHeight={chatHeight}
          following={following}
          scrollTop={scrollTop}
          maxScroll={maxScroll}
          contentHeight={contentHeight}
          workspace={session.workspace}
          palette={palette}
          accent={palette.accent}
        />

        <Box height={dockHeight} flexShrink={0} width={mainWidth} flexDirection="column" overflow="hidden">
          {approval ? (
            <Box width={mainWidth} height={dockHeight} paddingX={2} paddingTop={1}>
              <ApprovalPanel
                action={approval.action}
                summary={approval.summary}
                detail={approval.detail}
                diff={approval.diff}
                risk={approval.risk}
                canRemember={Boolean(approval.key)}
                width={innerWidth}
                height={Math.max(4, dockHeight - 1)}
                maxDiffLines={Math.max(0, dockHeight - 9)}
              />
            </Box>
          ) : (
            <>
              {reasoningVisible ? (
                <Box height={1} flexShrink={0} paddingX={2}>
                  <Text color={palette.accent} wrap="truncate">
                    ✳{' '}
                  </Text>
                  <Text color={palette.muted} italic wrap="truncate">
                    {fit(
                      tailLines(liveReasoning, 1).replace(/\s+/g, ' ').trim() || 'thinking…',
                      Math.max(10, innerWidth - 4),
                    )}
                  </Text>
                </Box>
              ) : null}

              {suggestionRows > 0 ? (
                <Box flexDirection="column" flexShrink={0} paddingX={2} height={suggestionRows}>
                  {suggestions.slice(0, suggestionRows).map((command) => (
                    <Text key={command.name} wrap="truncate">
                      <Text bold color={palette.accent}>
                        ›{' '}
                      </Text>
                      <Text bold color={palette.cyan}>
                        {command.name.padEnd(12)}
                      </Text>
                      <Text color={palette.muted}> {command.description}</Text>
                    </Text>
                  ))}
                </Box>
              ) : null}

              {attachmentRows > 0 ? (
                <Box height={1} flexShrink={0} paddingX={2}>
                  <Text wrap="truncate">
                    <Text bold color={palette.accent}>
                      ATTACH
                    </Text>
                    <Text color={palette.faint}>  </Text>
                    <Text color={palette.muted}>
                      {fit(
                        attachments.map((attachment) => attachment.name ?? attachment.path).join(' · '),
                        Math.max(10, innerWidth - 9),
                      )}
                    </Text>
                  </Text>
                </Box>
              ) : null}

              <Box width={mainWidth} paddingX={2} paddingTop={1} flexShrink={0}>
                <PromptInput
                  value={input}
                  cursor={cursor}
                  disabled={busy}
                  width={innerWidth}
                  status={promptStatus}
                  maxRows={promptRows}
                />
              </Box>
            </>
          )}
        </Box>

        <Footer
          left={footerLeft}
          right={footerRight}
          width={mainWidth}
          leftColor={copyNotice ? palette.accent : undefined}
        />
      </Box>
    </Box>
  );
}
