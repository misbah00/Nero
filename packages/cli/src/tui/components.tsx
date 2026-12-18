import React from 'react';
import { Box, Text } from 'ink';
import type { Mode, Session } from '@nero/core';
import { Markdown, palette } from './Markdown.js';
import { StreamingCursor } from './StreamingCursor.js';

export interface ToolItem {
  id: string;
  type: 'tool';
  name: string;
  args: string;
  output: string;
  isError: boolean;
  durationMs: number;
}

export interface TuiItem {
  id: string;
  type: 'user' | 'assistant' | 'notice' | 'error';
  text: string;
}

export interface TuiItemWithStreaming extends TuiItem {
  streaming?: boolean;
  type: 'assistant' | 'user';
  text: string;
}

export interface TuiPlanItem {
  id: string;
  type: 'plan';
  steps: string[];
  mode: Mode;
}

export type StaticItem = TuiItem | TuiItemWithStreaming | ToolItem | TuiPlanItem;

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function fit(text: string, width: number): string {
  if (width <= 0) return '';
  const single = text.replace(/\s*\n\s*/g, ' ').trimEnd();
  if (single.length <= width) return single;
  if (width <= 1) return '…';
  return `${single.slice(0, width - 1)}…`;
}

function ModePill({ mode }: { mode: Mode }): React.ReactElement {
  const color = mode === 'build' ? palette.accent : palette.blue;
  return (
    <Text backgroundColor={color} color="#111111" bold>
      {` ${mode.toUpperCase()} `}
    </Text>
  );
}

export const SIDEBAR_TOP_ROWS = 5;

export function sidebarStartIndex(
  sessionCount: number,
  selectedIndex: number,
  slotCount: number,
): number {
  if (sessionCount <= 0) return 0;
  const selected = Math.max(0, Math.min(selectedIndex, sessionCount - 1));
  let start = 0;
  if (selected >= slotCount) start = selected - slotCount + 1;
  if (start + slotCount > sessionCount) {
    start = Math.max(0, sessionCount - slotCount);
  }
  return start;
}

export function Sidebar(props: {
  width: number;
  height: number;
  workspace: string;
  mode: Mode;
  model: string;
  sessions: Session[];
  currentSessionId: string;
  selectedIndex: number;
  focused: boolean;
  busy: boolean;
  tokens?: number;
  fullWidth?: boolean;
}): React.ReactElement {
  const contentWidth = Math.max(8, props.width - (props.fullWidth ? 2 : 3));
  const slotCount = Math.max(1, props.height - 13);
  const selected = Math.max(0, Math.min(props.selectedIndex, props.sessions.length - 1));
  const start = sidebarStartIndex(props.sessions.length, props.selectedIndex, slotCount);
  const visible = props.sessions.slice(start, start + slotCount);

  return (
    <Box
      width={props.width}
      height={props.height}
      flexShrink={0}
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderLeft={false}
      borderRight={!props.fullWidth}
      borderRightColor={props.focused ? palette.accent : palette.border}
      paddingX={1}
    >
      <Box>
        <Text wrap="truncate">
          <Text backgroundColor={palette.accent} color="#0b0c10" bold>
            ◆
          </Text>
          <Text bold color={palette.accent}>
            {' '}
            nero
          </Text>
          <Text color={palette.faint}> terminal</Text>
        </Text>
      </Box>
      <Text color={palette.muted} wrap="truncate">
        {fit(props.workspace, contentWidth)}
      </Text>
      <Box marginTop={1}>
        <Text color={palette.border} wrap="truncate">
          {'─'.repeat(contentWidth)}
        </Text>
      </Box>
      <Box justifyContent="space-between">
        <Text bold color={palette.muted}>
          SESSIONS
        </Text>
        <Text backgroundColor={palette.surfaceRaised} color={palette.muted}>
          {` ${props.sessions.length} `}
        </Text>
      </Box>

      <Box height={slotCount} flexShrink={0} flexDirection="column" overflow="hidden">
        {visible.length === 0 ? (
          <Text color={palette.faint}>  no sessions yet</Text>
        ) : (
          visible.map((session, index) => {
            const absolute = start + index;
            const isCurrent = session.id === props.currentSessionId;
            const isSelected = absolute === selected;
            const marker = isSelected ? '▸' : isCurrent ? '●' : ' ';
            const titleWidth = Math.max(1, contentWidth - 2);
            const title = fit(session.title || 'Untitled', titleWidth).padEnd(titleWidth);
            return (
              <Text
                key={session.id}
                backgroundColor={isSelected ? palette.surfaceRaised : undefined}
                wrap="truncate"
              >
                <Text
                  bold
                  color={isSelected ? palette.accent : isCurrent ? palette.accentSoft : palette.faint}
                >
                  {`${marker} `}
                </Text>
                <Text
                  color={isSelected || isCurrent ? palette.text : palette.muted}
                  bold={isSelected || isCurrent}
                >
                  {title}
                </Text>
              </Text>
            );
          })
        )}
      </Box>

      <Box flexGrow={1} />
      <Box>
        <Text color={palette.border} wrap="truncate">
          {'─'.repeat(contentWidth)}
        </Text>
      </Box>
      <Text wrap="truncate">
        <ModePill mode={props.mode} />
        <Text color={props.busy ? palette.accent : palette.green}>  ● </Text>
        <Text color={palette.muted}>{props.busy ? 'working' : 'ready'}</Text>
      </Text>
      <Text color={palette.muted} wrap="truncate">
        {fit(props.model, contentWidth)}
      </Text>
      <Text color={palette.faint} wrap="truncate">
        {props.tokens ? `${props.tokens.toLocaleString()} tokens` : 'no tokens yet'}
      </Text>
      <Box marginBottom={1} flexDirection="column">
        <Text wrap="truncate">
          <Text color={palette.cyan}>ctrl+k</Text>
          <Text color={palette.faint}> palette</Text>
        </Text>
        <Text wrap="truncate">
          {props.focused ? (
            <>
              <Text color={palette.cyan}>↑↓</Text>
              <Text color={palette.faint}> select · </Text>
              <Text color={palette.cyan}>enter</Text>
            </>
          ) : (
            <>
              <Text color={palette.cyan}>ctrl+b</Text>
              <Text color={palette.faint}> sessions</Text>
            </>
          )}
        </Text>
      </Box>
    </Box>
  );
}

export function MainHeader(props: {
  title: string;
  mode: Mode;
  model: string;
  status: string;
  spinner: string;
  busy: boolean;
  scrolled: boolean;
  width: number;
  showBrand: boolean;
}): React.ReactElement {
  const compact = props.width < 72 || (props.showBrand && props.width < 92);
  const veryCompact = props.width < 52;
  const showModel = !compact;
  const showStatus = props.busy && !veryCompact;
  const showHistory = props.scrolled && !veryCompact;
  const modelRoom = showModel ? Math.min(24, Math.max(10, Math.floor(props.width * 0.24))) : 0;
  const statusRoom = showStatus ? Math.min(18, Math.max(8, props.width - 38)) : 0;
  const brandRoom = props.showBrand ? 9 : 0;
  const rightRoom =
    (showHistory ? 11 : 0) + (showStatus ? statusRoom + 4 : 0) + 7 + (showModel ? modelRoom + 1 : 0);
  const titleRoom = Math.max(8, props.width - 5 - rightRoom - brandRoom);
  return (
    <Box height={1} flexShrink={0} paddingX={2} justifyContent="space-between">
      <Text wrap="truncate">
        {props.showBrand ? (
          <>
            <Text bold color={palette.accent}>
              ◆ nero
            </Text>
            <Text color={palette.faint}> / </Text>
          </>
        ) : null}
        <Text bold color={palette.text}>
          {fit(props.title || 'New conversation', titleRoom)}
        </Text>
      </Text>
      <Text wrap="truncate">
        {showHistory ? <Text color={palette.accentSoft}>↑ history  </Text> : null}
        {showStatus ? (
          <>
            <Text color={palette.accent}>{props.spinner} </Text>
            <Text color={palette.muted}>{fit(props.status, statusRoom)}  </Text>
          </>
        ) : null}
        <ModePill mode={props.mode} />
        {showModel ? <Text color={palette.muted}> {fit(props.model, modelRoom)}</Text> : null}
      </Text>
    </Box>
  );
}

export function Divider({ width }: { width: number }): React.ReactElement {
  return (
    <Box height={1} flexShrink={0}>
      <Text color={palette.border} wrap="truncate">
        {'─'.repeat(Math.max(1, width))}
      </Text>
    </Box>
  );
}

export function Footer({
  left,
  right,
  width,
  leftColor,
}: {
  left: string;
  right?: string;
  width: number;
  leftColor?: string;
}): React.ReactElement {
  const rightText = right ?? '';
  const leftWidth = Math.max(8, width - (rightText ? rightText.length + 6 : 4));
  return (
    <Box height={1} flexShrink={0} justifyContent="space-between" paddingX={2}>
      <Text color={leftColor ?? palette.muted} wrap="truncate">
        {fit(left, leftWidth)}
      </Text>
      {rightText ? (
        <Text color={palette.faint} wrap="truncate">
          {fit(rightText, Math.max(10, Math.floor(width * 0.5)))}
        </Text>
      ) : null}
    </Box>
  );
}

const WELCOME_SUGGESTIONS = [
  'Explain this repository and its architecture',
  'Find and fix the failing tests',
  'Add a small feature and update the docs',
];

export function Welcome({ workspace, width }: { workspace: string; width: number }): React.ReactElement {
  const innerWidth = Math.max(20, Math.min(width, 78));
  return (
    <Box width={width} alignItems="center" flexDirection="column">
      <Box width={innerWidth} flexDirection="column">
        <Text wrap="truncate">
          <Text backgroundColor={palette.accent} color="#0b0c10" bold>
            ◆
          </Text>
          <Text bold color={palette.accent}>
            {' '}
            Nero
          </Text>
          <Text color={palette.faint}> · personal coding agent</Text>
        </Text>
        <Box marginTop={1}>
          <Text bold color={palette.text}>
            What are we building today?
          </Text>
        </Box>
        <Box marginTop={1}>
          <Text color={palette.muted} wrap="wrap">
            Describe what you want to build or fix. Nero reads the workspace, remembers across sessions,
            and follows the instruction file of the active profile (AGENTS.md, NERO.md or NERO-DEFENSIVE.md).
          </Text>
        </Box>
        <Box marginTop={1}>
          <Text color={palette.border} wrap="truncate">
            {'─'.repeat(innerWidth)}
          </Text>
        </Box>
        <Box marginTop={1} flexDirection="column">
          <Text bold color={palette.faint}>
            SUGGESTIONS
          </Text>
          {WELCOME_SUGGESTIONS.map((suggestion, index) => (
            <Box key={suggestion} width={innerWidth} justifyContent="space-between">
              <Text wrap="truncate">
                <Text bold color={palette.accent}>
                  {`0${index + 1}`}
                </Text>
                <Text color={palette.text}>{`  ${fit(suggestion, Math.max(8, innerWidth - 6))}`}</Text>
              </Text>
              <Text color={palette.faint}>↗</Text>
            </Box>
          ))}
        </Box>
        <Box marginTop={1} flexDirection="column">
          <Text color={palette.faint} wrap="truncate">
            <Text color={palette.cyan}>/help</Text> commands{'  '}
            <Text color={palette.border}>·</Text>
            {'  '}
            <Text color={palette.cyan}>ctrl+k</Text> palette{'  '}
            <Text color={palette.border}>·</Text>
            {'  '}
            <Text color={palette.cyan}>ctrl+b</Text> sessions{'  '}
            <Text color={palette.border}>·</Text>
            {'  '}
            <Text color={palette.cyan}>ctrl+t</Text> mode
          </Text>
          <Text color={palette.muted} wrap="truncate">
            {fit(`workspace ${workspace}`, innerWidth)}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}

export function UserMessage({
  text,
  streaming,
}: {
  text: string;
  streaming?: boolean;
}): React.ReactElement {
  return (
    <Box marginTop={1} flexDirection="row" flexShrink={0}>
      <Box width={2} flexShrink={0}>
        <Text bold color={palette.accent}>
          ❯
        </Text>
      </Box>
      <Box flexDirection="column" flexGrow={1}>
        <Text bold color={palette.text} wrap="wrap">
          {text}
        </Text>
        <StreamingCursor show={streaming ?? false} />
      </Box>
    </Box>
  );
}

export function AssistantMessage({
  text,
  streaming,
  width = 80,
}: {
  text: string;
  streaming?: boolean;
  width?: number;
}): React.ReactElement {
  const isStreaming = streaming ?? false;
  const contentWidth = Math.max(10, width - 2);
  return (
    <Box marginTop={1} flexDirection="row" flexShrink={0}>
      <Box width={2} flexShrink={0}>
        <Text bold color={palette.accent}>
          ◆
        </Text>
      </Box>
      <Box width={contentWidth} flexDirection="column" flexShrink={0}>
        <Markdown text={text} streaming={isStreaming} width={contentWidth} />
        <StreamingCursor show={isStreaming} />
      </Box>
    </Box>
  );
}

export function Notice({ text }: { text: string }): React.ReactElement {
  return (
    <Box marginTop={0} flexDirection="row" flexShrink={0}>
      <Box width={2} flexShrink={0}>
        <Text color={palette.faint}>·</Text>
      </Box>
      <Box flexGrow={1}>
        <Text color={palette.muted} wrap="wrap">
          {text}
        </Text>
      </Box>
    </Box>
  );
}

export function ErrorMessage({ text }: { text: string }): React.ReactElement {
  return (
    <Box marginTop={1} flexDirection="row" flexShrink={0}>
      <Box width={2} flexShrink={0}>
        <Text color={palette.red} bold>
          ✖
        </Text>
      </Box>
      <Box flexGrow={1}>
        <Text color={palette.red} wrap="wrap">
          {text}
        </Text>
      </Box>
    </Box>
  );
}

function toolOutputLines(output: string, isError: boolean, maxLines: number): React.ReactElement[] {
  const all = output.replace(/\r/g, '').split('\n');
  const shown = all.slice(0, maxLines);
  const remainder = all.length - shown.length;
  const nodes = shown.map((line, index) => {
    let color: string | undefined = isError ? palette.red : palette.muted;
    let bold = false;
    if (!isError) {
      if (line.startsWith('+++') || line.startsWith('---')) {
        color = palette.muted;
        bold = true;
      } else if (line.startsWith('@@')) color = palette.cyan;
      else if (line.startsWith('+')) color = palette.green;
      else if (line.startsWith('-')) color = palette.red;
      else color = palette.muted;
    }
    return (
      <Text key={`out-${index}`} color={color} bold={bold} wrap="truncate">
        {line || ' '}
      </Text>
    );
  });
  if (remainder > 0) {
    nodes.push(
      <Text key="out-rest" color={palette.faint}>
        … {remainder} more line{remainder === 1 ? '' : 's'}
      </Text>,
    );
  }
  return nodes;
}

export function ToolCard({
  item,
  width,
  maxLines = 6,
}: {
  item: ToolItem;
  width?: number;
  maxLines?: number;
}): React.ReactElement {
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      width={width}
      flexShrink={0}
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderLeft
      borderLeftColor={item.isError ? palette.red : palette.borderActive}
      paddingLeft={1}
    >
      <Text wrap="truncate">
        <Text bold color={item.isError ? palette.red : palette.green}>
          {item.isError ? '✖' : '⏺'}{' '}
        </Text>
        <Text bold color={palette.text}>
          {item.name}
        </Text>
        {item.args ? <Text color={palette.faint}> {item.args}</Text> : null}
        {item.durationMs > 0 ? <Text color={palette.faint}>{`  ${item.durationMs}ms`}</Text> : null}
      </Text>
      {item.output && maxLines > 0 ? (
        <Box flexDirection="column" paddingLeft={1}>
          {toolOutputLines(item.output, item.isError, maxLines)}
        </Box>
      ) : null}
    </Box>
  );
}

export function PlanCard({
  item,
  width,
}: {
  item: TuiPlanItem;
  width?: number;
}): React.ReactElement {
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      width={width}
      flexShrink={0}
      borderStyle="round"
      borderColor={palette.accentSoft}
      paddingX={1}
    >
      <Text bold>
        <Text color={palette.accent}>PLAN</Text>
        <Text color={palette.faint}> · </Text>
        <Text color={palette.accentSoft}>{item.mode.toUpperCase()}</Text>
      </Text>
      {item.steps.map((step, index) => (
        <Text key={`step-${index}`} wrap="wrap" color={palette.text}>
          <Text bold color={palette.accent}>{`${index + 1}. `}</Text>
          {step}
        </Text>
      ))}
    </Box>
  );
}

export function StaticItemView({
  item,
  width = 80,
}: {
  item: StaticItem;
  width?: number;
}): React.ReactElement | null {
  if (item.type === 'user')
    return <UserMessage text={item.text} streaming={'streaming' in item ? item.streaming : false} />;
  if (item.type === 'assistant')
    return (
      <AssistantMessage
        text={item.text}
        streaming={'streaming' in item ? item.streaming : false}
        width={width}
      />
    );
  if (item.type === 'notice') return <Notice text={item.text} />;
  if (item.type === 'error') return <ErrorMessage text={item.text} />;
  if (item.type === 'tool') return <ToolCard item={item} width={width} />;
  if (item.type === 'plan') return <PlanCard item={item} width={width} />;
  return null;
}

export function ApprovalPanel({
  action,
  summary,
  detail,
  diff,
  risk,
  canRemember,
  width,
  height,
  maxDiffLines = 8,
}: {
  action: string;
  summary: string;
  detail?: string;
  diff?: string;
  risk: string;
  canRemember?: boolean;
  width?: number;
  height?: number;
  maxDiffLines?: number;
}): React.ReactElement {
  const riskColor = risk === 'high' ? palette.red : risk === 'medium' ? palette.accent : palette.green;
  const diffLines = diff ? diff.replace(/\r/g, '').split('\n') : [];
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={palette.accent}
      paddingX={1}
      width={width}
      height={height}
      overflow="hidden"
      flexShrink={0}
    >
      <Box justifyContent="space-between">
        <Text wrap="truncate">
          <Text bold color={palette.accent}>
            APPROVAL REQUIRED
          </Text>
          <Text color={palette.muted}>{`  ${fit(action, 20)}`}</Text>
        </Text>
        <Text backgroundColor={riskColor} color="#0b0c10" bold>
          {` ${risk.toUpperCase()} `}
        </Text>
      </Box>
      <Text color={palette.text} wrap="truncate">
        {fit(summary, Math.max(10, (width ?? 80) - 6))}
      </Text>
      {detail && diffLines.length === 0 ? (
        <Text color={palette.muted} wrap="truncate">
          {fit(detail, Math.max(10, (width ?? 80) - 6))}
        </Text>
      ) : null}
      {diffLines.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {diffLines.slice(0, maxDiffLines).map((line, index) => {
            const added = line.startsWith('+') && !line.startsWith('+++');
            const removed = line.startsWith('-') && !line.startsWith('---');
            return (
              <Text
                key={index}
                color={added ? palette.green : removed ? palette.red : line.startsWith('@@') ? palette.cyan : palette.muted}
                bold={added || removed}
                wrap="truncate"
              >
                {line || ' '}
              </Text>
            );
          })}
          {diffLines.length > maxDiffLines ? (
            <Text color={palette.faint}>… {diffLines.length - maxDiffLines} more diff lines</Text>
          ) : null}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text wrap="truncate">
          <Text color={palette.green} bold>
            y
          </Text>
          <Text color={palette.muted}> allow once</Text>
          {canRemember ? (
            <>
              <Text color={palette.faint}> · </Text>
              <Text color={palette.accent} bold>
                s
              </Text>
              <Text color={palette.muted}> session</Text>
              <Text color={palette.faint}> · </Text>
              <Text color={palette.accent} bold>
                a
              </Text>
              <Text color={palette.muted}> always</Text>
            </>
          ) : null}
          <Text color={palette.faint}> · </Text>
          <Text color={palette.red} bold>
            n
          </Text>
          <Text color={palette.muted}> deny</Text>
        </Text>
      </Box>
    </Box>
  );
}

export interface InputLayout {
  rows: string[];
  cursorRow: number;
  cursorCol: number;
}

export function layoutInput(value: string, cursor: number, width: number): InputLayout {
  const safeWidth = Math.max(4, width);
  const rows: string[] = [''];
  let row = 0;
  let col = 0;
  let cursorRow = 0;
  let cursorCol = 0;
  const clamped = Math.max(0, Math.min(cursor, value.length));

  for (let index = 0; index <= value.length; index += 1) {
    if (index === clamped) {
      cursorRow = row;
      cursorCol = col;
    }
    if (index === value.length) break;
    const char = value[index] ?? '';
    if (char === '\n') {
      rows.push('');
      row += 1;
      col = 0;
      continue;
    }
    if (col >= safeWidth) {
      rows.push('');
      row += 1;
      col = 0;
    }
    rows[row] = `${rows[row] ?? ''}${char}`;
    col += 1;
  }

  if (cursorCol >= safeWidth) {
    cursorRow += 1;
    cursorCol = 0;
    if (rows.length <= cursorRow) rows.push('');
  }

  return { rows, cursorRow, cursorCol };
}

export const PROMPT_MAX_ROWS = 3;

export function PromptInput({
  value,
  cursor,
  disabled,
  width,
  status,
  maxRows = PROMPT_MAX_ROWS,
}: {
  value: string;
  cursor: number;
  disabled?: boolean;
  width: number;
  status?: string;
  maxRows?: number;
}): React.ReactElement {
  const textWidth = Math.max(8, width - 6);
  const { rows, cursorRow, cursorCol } = layoutInput(value, cursor, textWidth);
  const visibleRows = Math.min(Math.max(1, maxRows), Math.max(1, rows.length));
  let start = 0;
  if (rows.length > visibleRows) {
    start = Math.max(0, Math.min(cursorRow - visibleRows + 1, rows.length - visibleRows));
  }
  const windowRows = rows.slice(start, start + visibleRows);
  const hasText = value.length > 0;

  return (
    <Box
      width={width}
      flexDirection="column"
      borderStyle="round"
      borderColor={disabled ? palette.border : palette.borderActive}
      paddingX={1}
      flexShrink={0}
    >
      {windowRows.map((text, index) => {
        const absolute = start + index;
        const prefix = absolute === 0 ? '❯ ' : '  ';
        if (!disabled && !hasText && absolute === 0) {
          return (
            <Text key={`row-${index}`} wrap="truncate">
              <Text bold color={palette.accent}>
                {prefix}
              </Text>
              <Text inverse color={palette.accent}>
                {' '}
              </Text>
              <Text color={palette.faint}> Ask Nero anything…</Text>
            </Text>
          );
        }
        if (disabled && !hasText && absolute === 0) {
          return (
            <Text key={`row-${index}`} wrap="truncate">
              <Text bold color={palette.faint}>
                {prefix}
              </Text>
              <Text color={palette.muted}>{status ?? 'Nero is working…'}</Text>
            </Text>
          );
        }
        if (!disabled && absolute === cursorRow) {
          const before = text.slice(0, cursorCol);
          const char = text[cursorCol] ?? ' ';
          const after = text.slice(cursorCol + 1);
          return (
            <Text key={`row-${index}`} wrap="truncate">
              <Text bold color={palette.accent}>
                {prefix}
              </Text>
              <Text color={palette.text}>{before}</Text>
              <Text inverse color={palette.text}>
                {char}
              </Text>
              <Text color={palette.text}>{after}</Text>
            </Text>
          );
        }
        return (
          <Text key={`row-${index}`} wrap="truncate">
            <Text bold color={disabled ? palette.faint : palette.accent}>
              {prefix}
            </Text>
            <Text color={disabled ? palette.faint : palette.text}>{text || ' '}</Text>
          </Text>
        );
      })}
    </Box>
  );
}

export function CommandPalette({
  query,
  commands,
  index,
  width,
  height,
}: {
  query: string;
  commands: Array<{ name: string; description: string }>;
  index: number;
  width: number;
  height: number;
}): React.ReactElement {
  const innerWidth = Math.max(12, width - 4);
  const listRows = Math.max(1, height - 4);
  const selected = Math.max(0, Math.min(index, commands.length - 1));
  let start = 0;
  if (selected >= listRows) start = selected - listRows + 1;
  if (start + listRows > commands.length) start = Math.max(0, commands.length - listRows);
  const visible = commands.slice(start, start + listRows);
  const nameWidth = 13;
  const descWidth = Math.max(4, innerWidth - 2 - nameWidth - 1);

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="round"
      borderColor={palette.accent}
      paddingX={1}
      flexShrink={0}
    >
      <Box justifyContent="space-between">
        <Text wrap="truncate">
          <Text bold color={palette.accent}>
            ❯{' '}
          </Text>
          {query ? (
            <Text color={palette.text}>{query}</Text>
          ) : (
            <Text color={palette.faint}>command…</Text>
          )}
          <Text inverse color={palette.accent}>
            {' '}
          </Text>
        </Text>
        <Text color={palette.faint}>
          {commands.length} command{commands.length === 1 ? '' : 's'}
        </Text>
      </Box>
      <Text color={palette.border} wrap="truncate">
        {'─'.repeat(innerWidth)}
      </Text>
      {visible.length === 0 ? (
        <Text color={palette.faint} wrap="truncate">
          {'  '}no commands match
        </Text>
      ) : (
        visible.map((command, visibleIndex) => {
          const absolute = start + visibleIndex;
          const isSelected = absolute === selected;
          const name = command.name.padEnd(nameWidth);
          const description = fit(command.description, descWidth).padEnd(descWidth);
          return (
            <Text
              key={command.name}
              backgroundColor={isSelected ? palette.surfaceRaised : undefined}
              wrap="truncate"
            >
              <Text bold color={isSelected ? palette.accent : palette.faint}>
                {isSelected ? '▸ ' : '  '}
              </Text>
              <Text bold={isSelected} color={isSelected ? palette.text : palette.cyan}>
                {name}
              </Text>
              <Text color={isSelected ? palette.text : palette.muted}>{` ${description}`}</Text>
            </Text>
          );
        })
      )}
      <Box flexGrow={1} />
    </Box>
  );
}

