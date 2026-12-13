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
  let start = 0;
  if (selected >= slotCount) start = selected - slotCount + 1;
  if (start + slotCount > props.sessions.length) {
    start = Math.max(0, props.sessions.length - slotCount);
  }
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
        <Text bold color={palette.accent}>
          ◆ nero
        </Text>
        <Text dimColor>  terminal</Text>
      </Box>
      <Text dimColor wrap="truncate">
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
        <Text dimColor>{props.sessions.length}</Text>
      </Box>

      <Box height={slotCount} flexShrink={0} flexDirection="column" overflow="hidden">
        {visible.length === 0 ? (
          <Text dimColor>  no sessions yet</Text>
        ) : (
          visible.map((session, index) => {
            const absolute = start + index;
            const isCurrent = session.id === props.currentSessionId;
            const isSelected = absolute === selected;
            const marker = isSelected ? '▸' : isCurrent ? '●' : ' ';
            const title = fit(session.title || 'Untitled', contentWidth - 3);
            const line = fit(`${marker} ${title}`, contentWidth).padEnd(contentWidth);
            const color = isSelected
              ? palette.text
              : isCurrent
                ? palette.green
                : palette.muted;
            return (
              <Text
                key={session.id}
                color={color}
                bold={isSelected || isCurrent}
                backgroundColor={isSelected ? palette.surface : undefined}
                wrap="truncate"
              >
                {line}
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
      <Text>
        <ModePill mode={props.mode} />
        <Text dimColor>{props.busy ? '  working' : '  ready'}</Text>
      </Text>
      <Text dimColor wrap="truncate">
        {fit(props.model, contentWidth)}
      </Text>
      <Text dimColor>
        {props.tokens ? `${props.tokens.toLocaleString()} tokens` : 'no tokens yet'}
      </Text>
      <Box marginBottom={1} flexDirection="column">
        <Text dimColor>
          ctrl+k palette
        </Text>
        <Text dimColor wrap="truncate">
          {props.focused ? '↑↓ select · enter' : 'ctrl+b sessions'}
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
  const compact = props.width < 72;
  const veryCompact = props.width < 52;
  const showModel = !compact;
  const showStatus = props.busy && !veryCompact;
  const showHistory = props.scrolled && !veryCompact;
  const modelRoom = showModel ? Math.min(24, Math.max(10, Math.floor(props.width * 0.24))) : 0;
  const statusRoom = showStatus ? Math.min(18, Math.max(8, props.width - 38)) : 0;
  const rightRoom =
    (showHistory ? 9 : 0) + (showStatus ? statusRoom + 4 : 0) + 10 + (showModel ? modelRoom + 1 : 0);
  const titleRoom = Math.max(8, props.width - 4 - rightRoom);
  return (
    <Box height={1} flexShrink={0} paddingX={2} justifyContent="space-between">
      <Text wrap="truncate">
        {props.showBrand ? (
          <>
            <Text bold color={palette.accent}>
              ◆ nero
            </Text>
            <Text dimColor> / </Text>
          </>
        ) : null}
        <Text bold>{fit(props.title || 'New conversation', titleRoom)}</Text>
      </Text>
      <Text wrap="truncate">
        {showHistory ? <Text color={palette.accentSoft}>↑ history  </Text> : null}
        {showStatus ? (
          <>
            <Text color={palette.accent}>{props.spinner} </Text>
            <Text dimColor>{fit(props.status, statusRoom)}  </Text>
          </>
        ) : null}
        <ModePill mode={props.mode} />
        {showModel ? <Text dimColor> {fit(props.model, modelRoom)}</Text> : null}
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
}: {
  left: string;
  right?: string;
  width: number;
}): React.ReactElement {
  const rightText = right ?? '';
  const leftWidth = Math.max(8, width - (rightText ? rightText.length + 6 : 4));
  return (
    <Box height={1} flexShrink={0} justifyContent="space-between" paddingX={2}>
      <Text dimColor wrap="truncate">
        {fit(left, leftWidth)}
      </Text>
      {rightText ? (
        <Text dimColor wrap="truncate">
          {fit(rightText, Math.max(10, Math.floor(width * 0.5)))}
        </Text>
      ) : null}
    </Box>
  );
}

export function Welcome({ workspace, width }: { workspace: string; width: number }): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        <Text bold color={palette.accent}>
          ◆ Nero
        </Text>
        <Text dimColor> · personal coding agent</Text>
      </Text>
      <Text dimColor wrap="wrap">
        Describe what you want to build or fix. Nero reads AGENTS.md and NERO.md for project instructions.
      </Text>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>TRY</Text>
        <Text wrap="truncate">
          <Text color={palette.accent}>› </Text>Explain this repository and its architecture
        </Text>
        <Text wrap="truncate">
          <Text color={palette.accent}>› </Text>Find and fix the failing tests
        </Text>
        <Text wrap="truncate">
          <Text color={palette.accent}>› </Text>Add a small feature and update the docs
        </Text>
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor wrap="truncate">
          <Text color={palette.cyan}>/help</Text> commands ·{' '}
          <Text color={palette.cyan}>ctrl+k</Text> palette ·{' '}
          <Text color={palette.cyan}>ctrl+b</Text> sessions ·{' '}
          <Text color={palette.cyan}>ctrl+t</Text> mode
        </Text>
        <Text dimColor wrap="truncate">
          {fit(`workspace ${workspace}`, Math.max(10, width - 2))}
        </Text>
      </Box>
    </Box>
  );
}

export function UserMessage({
  text,
  streaming,
  trimBottom = 0,
  width = 80,
}: {
  text: string;
  streaming?: boolean;
  trimBottom?: number;
  width?: number;
}): React.ReactElement {
  const visible = trimTextBottom(text, trimBottom, width);
  return (
    <Box marginTop={1} flexDirection="column">
      <Text wrap="wrap">
        <Text bold color={palette.accent}>
          ❯{' '}
        </Text>
        <Text bold>{visible}</Text>
        <StreamingCursor show={streaming ?? false} />
      </Text>
    </Box>
  );
}

export function AssistantMessage({
  text,
  streaming,
  width = 80,
  trimBottom = 0,
}: {
  text: string;
  streaming?: boolean;
  width?: number;
  trimBottom?: number;
}): React.ReactElement {
  const isStreaming = streaming ?? false;
  const visible = trimTextBottom(text, trimBottom, width);
  return (
    <Box marginTop={1} flexDirection="column">
      <Markdown text={visible} streaming={isStreaming} width={width} />
      <StreamingCursor show={isStreaming} />
    </Box>
  );
}

export function Notice({
  text,
  trimBottom = 0,
  width = 80,
}: {
  text: string;
  trimBottom?: number;
  width?: number;
}): React.ReactElement {
  const visible = trimTextBottom(text, trimBottom, width);
  return (
    <Box marginTop={0}>
      <Text wrap="wrap">
        <Text color={palette.faint}>· </Text>
        <Text dimColor>{visible}</Text>
      </Text>
    </Box>
  );
}

export function ErrorMessage({
  text,
  trimBottom = 0,
  width = 80,
}: {
  text: string;
  trimBottom?: number;
  width?: number;
}): React.ReactElement {
  const visible = trimTextBottom(text, trimBottom, width);
  return (
    <Box marginTop={1}>
      <Text color={palette.red} wrap="wrap">
        ✖ {visible}
      </Text>
    </Box>
  );
}

export function trimTextBottom(text: string, trimLines: number, width: number): string {
  if (trimLines <= 0) return text;
  const safeWidth = Math.max(1, width);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let remaining = trimLines;
  while (lines.length > 0 && remaining > 0) {
    const last = lines[lines.length - 1] ?? '';
    const height = Math.max(1, Math.ceil(last.length / safeWidth));
    if (remaining >= height) {
      lines.pop();
      remaining -= height;
      continue;
    }
    const keep = Math.max(0, last.length - remaining * safeWidth);
    lines[lines.length - 1] = last.slice(0, keep);
    remaining = 0;
  }
  return lines.join('\n');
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
      <Text key="out-rest" dimColor>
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
  trimBottom = 0,
}: {
  item: ToolItem;
  width?: number;
  maxLines?: number;
  trimBottom?: number;
}): React.ReactElement {
  const outputLimit = Math.max(0, maxLines - trimBottom);
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      width={width}
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderLeft
      borderLeftColor={item.isError ? palette.red : palette.borderActive}
      paddingLeft={1}
    >
      <Text wrap="truncate">
        <Text color={item.isError ? palette.red : palette.green}>{item.isError ? '✖' : '⏺'} </Text>
        <Text bold>{item.name}</Text>
        {item.args ? <Text dimColor> {item.args}</Text> : null}
        {item.durationMs > 0 ? <Text dimColor>{`  ${item.durationMs}ms`}</Text> : null}
      </Text>
      {item.output && outputLimit > 0 ? (
        <Box flexDirection="column" paddingLeft={1}>
          {toolOutputLines(item.output, item.isError, outputLimit)}
        </Box>
      ) : null}
    </Box>
  );
}

export function PlanCard({
  item,
  width,
  trimBottom = 0,
}: {
  item: TuiPlanItem;
  width?: number;
  trimBottom?: number;
}): React.ReactElement {
  const steps = [...item.steps];
  let trimmed = 0;
  while (steps.length > 0 && trimmed < trimBottom) {
    trimmed += Math.max(1, Math.ceil((steps[steps.length - 1]?.length ?? 0) / Math.max(10, (width ?? 80) - 4)));
    steps.pop();
  }
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      width={width}
      borderStyle="round"
      borderColor={palette.accentSoft}
      paddingX={1}
    >
      <Text bold color={palette.accent}>
        PLAN {item.mode.toUpperCase()}
      </Text>
      {steps.map((step, index) => (
        <Text key={`step-${index}`} wrap="wrap">
          <Text color={palette.accent}>{`${index + 1}. `}</Text>
          {step}
        </Text>
      ))}
    </Box>
  );
}

export function StaticItemView({
  item,
  width = 80,
  trimBottom = 0,
}: {
  item: StaticItem;
  width?: number;
  trimBottom?: number;
}): React.ReactElement | null {
  if (item.type === 'user')
    return (
      <UserMessage
        text={item.text}
        streaming={'streaming' in item ? item.streaming : false}
        width={width}
        trimBottom={trimBottom}
      />
    );
  if (item.type === 'assistant')
    return (
      <AssistantMessage
        text={item.text}
        streaming={'streaming' in item ? item.streaming : false}
        width={width}
        trimBottom={trimBottom}
      />
    );
  if (item.type === 'notice') return <Notice text={item.text} width={width} trimBottom={trimBottom} />;
  if (item.type === 'error') return <ErrorMessage text={item.text} width={width} trimBottom={trimBottom} />;
  if (item.type === 'tool') return <ToolCard item={item} width={width} trimBottom={trimBottom} />;
  if (item.type === 'plan') return <PlanCard item={item} width={width} trimBottom={trimBottom} />;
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
          <Text dimColor>{`  ${fit(action, 20)}`}</Text>
        </Text>
        <Text color={riskColor} bold>
          {risk}
        </Text>
      </Box>
      <Text wrap="truncate">{fit(summary, Math.max(10, (width ?? 80) - 6))}</Text>
      {detail && diffLines.length === 0 ? (
        <Text dimColor wrap="truncate">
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
            <Text dimColor>… {diffLines.length - maxDiffLines} more diff lines</Text>
          ) : null}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text wrap="truncate">
          <Text color={palette.green} bold>
            y
          </Text>
          <Text dimColor> allow once</Text>
          {canRemember ? (
            <>
              <Text dimColor> · </Text>
              <Text color={palette.accent} bold>
                s
              </Text>
              <Text dimColor> session · </Text>
              <Text color={palette.accent} bold>
                a
              </Text>
              <Text dimColor> always</Text>
            </>
          ) : null}
          <Text dimColor> · </Text>
          <Text color={palette.red} bold>
            n
          </Text>
          <Text dimColor> deny</Text>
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
              <Text inverse> </Text>
              <Text dimColor> Ask Nero anything…</Text>
            </Text>
          );
        }
        if (disabled && !hasText && absolute === 0) {
          return (
            <Text key={`row-${index}`} wrap="truncate">
              <Text bold color={palette.faint}>
                {prefix}
              </Text>
              <Text dimColor>{status ?? 'Nero is working…'}</Text>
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
              <Text>{before}</Text>
              <Text inverse color={palette.text}>
                {char}
              </Text>
              <Text>{after}</Text>
            </Text>
          );
        }
        return (
          <Text key={`row-${index}`} wrap="truncate" dimColor={disabled}>
            <Text bold color={disabled ? palette.faint : palette.accent}>
              {prefix}
            </Text>
            <Text>{text || ' '}</Text>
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
  const listRows = Math.max(1, height - 5);
  const selected = Math.max(0, Math.min(index, commands.length - 1));
  let start = 0;
  if (selected >= listRows) start = selected - listRows + 1;
  if (start + listRows > commands.length) start = Math.max(0, commands.length - listRows);
  const visible = commands.slice(start, start + listRows);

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
          {query || <Text dimColor>command…</Text>}
          <Text inverse> </Text>
        </Text>
        <Text dimColor>
          {commands.length} command{commands.length === 1 ? '' : 's'}
        </Text>
      </Box>
      <Text color={palette.border} wrap="truncate">
        {'─'.repeat(innerWidth)}
      </Text>
      {visible.length === 0 ? (
        <Text dimColor>no commands match</Text>
      ) : (
        visible.map((command, visibleIndex) => {
          const absolute = start + visibleIndex;
          const isSelected = absolute === selected;
          const name = command.name.padEnd(13);
          const line = fit(
            `${isSelected ? '▸' : ' '} ${name} ${command.description}`,
            innerWidth,
          ).padEnd(innerWidth);
          return (
            <Text
              key={command.name}
              color={isSelected ? palette.text : palette.muted}
              bold={isSelected}
              backgroundColor={isSelected ? palette.surface : undefined}
              wrap="truncate"
            >
              {line}
            </Text>
          );
        })
      )}
      <Box flexGrow={1} />
      <Text dimColor wrap="truncate">
        ↑↓ navigate · enter select · esc close
      </Text>
    </Box>
  );
}

