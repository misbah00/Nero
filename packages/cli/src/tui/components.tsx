import React from 'react';
import { Box, Text } from 'ink';
import type { Mode } from '@nero/core';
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

export { StepProgress } from './StepProgress.js';

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function shortSession(id: string): string {
  return id.length > 16 ? `${id.slice(0, 14)}…` : id;
}

export function Header(props: {
  mode: Mode;
  model: string;
  sessionId: string;
  workspace: string;
  busy: boolean;
  spinner: string;
  status: string;
}): React.ReactElement {
  const modeColor = props.mode === 'build' ? '#f5a623' : '#7aa2f7';
  return (
    <Box flexDirection="column" marginBottom={0}>
      <Box justifyContent="space-between">
        <Box>
          <Text bold color={palette.accent}>
            ◆ NERO
          </Text>
          <Text dimColor>  v0.1.0</Text>
        </Box>
        <Text dimColor wrap="truncate">
          {props.workspace}
        </Text>
      </Box>
      <Box>
        <Text backgroundColor={modeColor} color="#111111" bold>
          {` ${props.mode.toUpperCase()} `}
        </Text>
        <Text dimColor>  {props.model}</Text>
        <Text dimColor>  {shortSession(props.sessionId)}</Text>
        {props.busy ? (
          <Text>
            <Text color={palette.accent}>{`  ${props.spinner} `}</Text>
            <Text dimColor>{props.status}</Text>
          </Text>
        ) : null}
      </Box>
    </Box>
  );
}

export function Welcome({ workspace }: { workspace: string }): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Text>
        <Text color={palette.accent}>Nero</Text>
        <Text dimColor> · self-improving personal coding agent</Text>
      </Text>
      <Text dimColor wrap="wrap">
        Ask a question, describe a feature, or point Nero at a bug. Project instructions come from
        AGENTS.md and NERO.md.
      </Text>
      <Text>
        <Text dimColor>Type </Text>
        <Text color={palette.cyan}>/help</Text>
        <Text dimColor> for commands · </Text>
        <Text color={palette.cyan}>ctrl+t</Text>
        <Text dimColor> toggles plan/build · workspace </Text>
        <Text dimColor>{workspace}</Text>
      </Text>
    </Box>
  );
}

export function UserMessage({ text, streaming }: { text: string; streaming?: boolean }): React.ReactElement {
  return (
    <Box marginTop={1} flexDirection="column">
      <Text>
        <Text bold color={palette.accent}>
          ❯{' '}
        </Text>
        <Text bold>{text}</Text>
        <StreamingCursor show={streaming ?? false} />
      </Text>
    </Box>
  );
}

export function AssistantMessage({ text, streaming }: { text: string; streaming?: boolean }): React.ReactElement {
  const isStreaming = streaming ?? false;
  return (
    <Box marginTop={1} flexDirection="column">
      <Markdown text={text} streaming={isStreaming} />
      <StreamingCursor show={isStreaming} />
    </Box>
  );
}

export function Notice({ text }: { text: string }): React.ReactElement {
  return (
    <Box marginTop={0}>
      <Text dimColor>· {text}</Text>
    </Box>
  );
}

export function ErrorMessage({ text }: { text: string }): React.ReactElement {
  return (
    <Box marginTop={1}>
      <Text color={palette.red}>✖ {text}</Text>
    </Box>
  );
}

function toolOutputLines(output: string, isError: boolean): React.ReactElement[] {
  const all = output.replace(/\r/g, '').split('\n');
  const shown = all.slice(0, 18);
  const remainder = all.length - shown.length;
  const nodes = shown.map((line, index) => {
    let color: string | undefined = isError ? palette.red : undefined;
    let bold = false;
    if (!isError) {
      if (line.startsWith('+++') || line.startsWith('---')) {
        color = palette.muted;
        bold = true;
      } else if (line.startsWith('@@')) color = palette.cyan;
      else if (line.startsWith('+')) color = palette.green;
      else if (line.startsWith('-')) color = palette.red;
      else color = undefined;
    }
    return (
      <Text key={`out-${index}`} color={color} bold={bold}>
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

export function ToolCard({ item }: { item: ToolItem }): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        <Text color={item.isError ? palette.red : palette.green}>{item.isError ? '✖' : '⏺'} </Text>
        <Text bold>{item.name}</Text>
        {item.args ? <Text dimColor> {item.args}</Text> : null}
        <Text dimColor>{`  ${item.durationMs}ms`}</Text>
      </Text>
      {item.output ? <Box flexDirection="column" paddingLeft={2}>{toolOutputLines(item.output, item.isError)}</Box> : null}
    </Box>
  );
}

export function PlanCard({ item }: { item: TuiPlanItem }): React.ReactElement {
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      borderStyle="single"
      borderColor={palette.accentSoft}
      paddingX={1}
    >
      <Text bold color={palette.accent}>
        PLAN {item.mode.toUpperCase()}
      </Text>
      {item.steps.map((step, index) => (
        <Text key={`step-${index}`}>
          <Text color={palette.accent}>{`${index + 1}. `}</Text>
          {step}
        </Text>
      ))}
    </Box>
  );
}

export function StaticItemView({ item }: { item: StaticItem }): React.ReactElement | null {
  if (item.type === 'user')
    return <UserMessage text={item.text} streaming={'streaming' in item ? item.streaming : false} />;
  if (item.type === 'assistant')
    return <AssistantMessage text={item.text} streaming={'streaming' in item ? item.streaming : false} />;
  if (item.type === 'notice') return <Notice text={item.text} />;
  if (item.type === 'error') return <ErrorMessage text={item.text} />;
  if (item.type === 'tool') return <ToolCard item={item} />;
  if (item.type === 'plan') return <PlanCard item={item} />;
  return null;
}

export function ApprovalPanel({
  action,
  summary,
  detail,
  diff,
  risk,
  canRemember,
}: {
  action: string;
  summary: string;
  detail?: string;
  diff?: string;
  risk: string;
  canRemember?: boolean;
}): React.ReactElement {
  const riskColor = risk === 'high' ? palette.red : risk === 'medium' ? palette.accent : palette.green;
  const diffLines = diff ? diff.split('\n') : [];
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={palette.accent}
      paddingX={1}
      marginTop={1}
    >
      <Text>
        <Text bold color={palette.accent}>
          Approval required
        </Text>
        <Text dimColor>{`  ${action} · `}</Text>
        <Text color={riskColor}>{risk} risk</Text>
      </Text>
      <Text>{summary}</Text>
      {detail && diffLines.length === 0 ? <Text dimColor>{detail}</Text> : null}
      {diffLines.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {diffLines.slice(0, 20).map((line, index) => {
            const added = line.startsWith('+') && !line.startsWith('+++');
            const removed = line.startsWith('-') && !line.startsWith('---');
            return (
              <Text
                key={index}
                color={added ? palette.green : removed ? palette.red : line.startsWith('@@') ? palette.accent : undefined}
                dimColor={!added && !removed}
              >
                {line || ' '}
              </Text>
            );
          })}
          {diffLines.length > 20 ? (
            <Text dimColor>… {diffLines.length - 20} more diff lines (desktop shows the full diff)</Text>
          ) : null}
        </Box>
      ) : null}
      <Text>
        <Text color={palette.green}>y</Text>
        <Text dimColor> allow once</Text>
        {canRemember ? (
          <>
            <Text dimColor> · </Text>
            <Text color={palette.accent}>s</Text>
            <Text dimColor> allow for session · </Text>
            <Text color={palette.accent}>a</Text>
            <Text dimColor> always allow here</Text>
          </>
        ) : null}
        <Text dimColor> · </Text>
        <Text color={palette.red}>n</Text>
        <Text dimColor> deny</Text>
      </Text>
    </Box>
  );
}

export function PromptInput({
  value,
  cursor,
  disabled,
}: {
  value: string;
  cursor: number;
  disabled?: boolean;
}): React.ReactElement {
  const char = value[cursor] ?? ' ';
  const before = value.slice(0, cursor);
  const after = value.slice(cursor + 1);
  return (
    <Box marginTop={1}>
      <Text bold color={disabled ? palette.faint : palette.accent}>
        {'❯ '}
      </Text>
      {disabled ? (
        <Text dimColor>{value || 'waiting…'}</Text>
      ) : value.length === 0 ? (
        <Text>
          <Text inverse> </Text>
          <Text dimColor> Ask Nero to build something…</Text>
        </Text>
      ) : (
        <Text>
          {before}
          <Text inverse color={palette.text}>
            {char}
          </Text>
          {after}
        </Text>
      )}
    </Box>
  );
}

export function HintBar({
  mode,
  tokens,
  exitArmed,
}: {
  mode: Mode;
  tokens?: number;
  exitArmed: boolean;
}): React.ReactElement {
  return (
    <Box justifyContent="space-between" marginTop={1}>
      <Text dimColor wrap="truncate">
        {exitArmed
          ? 'Press ctrl+c again to exit  ·  esc cancels a run'
          : `enter send · /help · ctrl+t ${mode === 'build' ? 'plan' : 'build'} · ctrl+c exit`}
      </Text>
      {tokens ? <Text dimColor>{tokens.toLocaleString()} tok</Text> : null}
    </Box>
  );
}
