import React, { type ReactNode } from 'react';
import { Box, Text } from 'ink';
import { palette } from './palette.js';
import { CodeBlock } from './CodeBlock.js';

export { palette } from './palette.js';

type InlineStyle = 'plain' | 'bold' | 'code' | 'italic' | 'link-label' | 'link-url';

interface InlineSegment {
  text: string;
  style: InlineStyle;
}

function parseInline(text: string): InlineSegment[] {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  const parts = text.split(pattern).filter((part) => part !== '');
  const segments: InlineSegment[] = [];
  for (const part of parts) {
    if (part.startsWith('**') && part.endsWith('**')) {
      segments.push({ text: part.slice(2, -2), style: 'bold' });
    } else if (part.startsWith('`') && part.endsWith('`')) {
      segments.push({ text: part.slice(1, -1), style: 'code' });
    } else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      segments.push({ text: part.slice(1, -1), style: 'italic' });
    } else {
      const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (link) {
        segments.push({ text: link[1] ?? '', style: 'link-label' });
        segments.push({ text: ` (${link[2] ?? ''})`, style: 'link-url' });
      } else {
        segments.push({ text: part, style: 'plain' });
      }
    }
  }
  return segments;
}

function renderSegments(segments: InlineSegment[], keyPrefix: string): ReactNode[] {
  return segments.map((segment, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (segment.style) {
      case 'bold':
        return (
          <Text key={key} bold>
            {segment.text}
          </Text>
        );
      case 'code':
        return (
          <Text key={key} color={palette.cyan}>
            {segment.text}
          </Text>
        );
      case 'italic':
        return (
          <Text key={key} italic>
            {segment.text}
          </Text>
        );
      case 'link-label':
        return (
          <Text key={key} color={palette.cyan}>
            {segment.text}
          </Text>
        );
      case 'link-url':
        return (
          <Text key={key} color={palette.faint}>
            {segment.text}
          </Text>
        );
      default:
        return <Text key={key}>{segment.text}</Text>;
    }
  });
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return renderSegments(parseInline(text), keyPrefix);
}

function plainInline(text: string): string {
  return parseInline(text)
    .map((segment) => segment.text)
    .join('');
}

function splitTableRow(line: string): string[] {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

function tableAlignments(line: string): Array<'left' | 'right' | 'center'> {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

interface PaddedCell {
  leading: string;
  trailing: string;
  segments: InlineSegment[];
}

function fitSegments(segments: InlineSegment[], width: number): InlineSegment[] {
  const total = segments.reduce((sum, segment) => sum + segment.text.length, 0);
  if (total <= width) return segments;
  if (width <= 0) return [];
  const limit = Math.max(0, width - 1);
  const fitted: InlineSegment[] = [];
  let used = 0;
  for (const segment of segments) {
    if (used >= limit) break;
    const slice = segment.text.slice(0, limit - used);
    if (!slice) continue;
    fitted.push({ ...segment, text: slice });
    used += slice.length;
    if (slice.length < segment.text.length) break;
  }
  fitted.push({ text: '…', style: 'plain' });
  return fitted;
}

function padCellSegments(
  cell: string,
  width: number,
  align: 'left' | 'right' | 'center',
  header: boolean,
): PaddedCell {
  const source: InlineSegment[] = header
    ? [{ text: plainInline(cell), style: 'plain' }]
    : parseInline(cell);
  const segments = fitSegments(source, width);
  const length = segments.reduce((sum, segment) => sum + segment.text.length, 0);
  const gap = Math.max(0, width - length);
  if (align === 'right') return { leading: ' '.repeat(gap), trailing: '', segments };
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return { leading: ' '.repeat(left), trailing: ' '.repeat(gap - left), segments };
  }
  return { leading: '', trailing: ' '.repeat(gap), segments };
}

function tableWidths(rows: string[][], available: number): number[] {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const natural = Array.from({ length: columns }, (_, column) =>
    Math.max(3, ...rows.map((row) => plainInline(row[column] ?? '').length)),
  );
  const separators = Math.max(0, columns - 1) * 3;
  const total = natural.reduce((sum, width) => sum + width, 0) + separators;
  if (total <= available) return natural;

  // Water-fill: short columns keep their natural width and the remaining
  // space is shared between the wide ones, instead of squeezing every column.
  const usable = Math.max(columns * 3, available - separators);
  let low = 3;
  let high = Math.max(3, ...natural);
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const mid = (low + high) / 2;
    const used = natural.reduce((sum, width) => sum + Math.min(width, mid), 0);
    if (used <= usable) low = mid;
    else high = mid;
  }
  const widths = natural.map((width) => Math.max(3, Math.min(width, Math.floor(low))));
  let remainder = usable - widths.reduce((sum, width) => sum + width, 0);
  const order = widths
    .map((width, index) => ({ index, room: natural[index]! - width }))
    .filter((entry) => entry.room > 0)
    .sort((a, b) => b.room - a.room);
  let cursor = 0;
  const guard = order.length * Math.max(1, ...natural);
  while (remainder > 0 && order.length > 0 && cursor < guard) {
    const entry = order[cursor % order.length]!;
    if ((widths[entry.index] ?? 0) < (natural[entry.index] ?? 0)) {
      widths[entry.index] = (widths[entry.index] ?? 3) + 1;
      remainder -= 1;
    }
    cursor += 1;
  }
  return widths;
}

function renderTable(rows: string[][], alignments: Array<'left' | 'right' | 'center'>, width: number, key: string): React.ReactElement {
  const widths = tableWidths(rows, Math.max(20, width));
  const renderRow = (cells: string[], header: boolean, rowKey: string): React.ReactElement => (
    <Text key={rowKey} wrap="truncate">
      {cells.map((cell, index) => {
        const padded = padCellSegments(
          cell,
          widths[index] ?? 3,
          alignments[index] ?? 'left',
          header,
        );
        return (
          <Text key={`${rowKey}-${index}`}>
            {index === 0 ? null : <Text color={palette.border}> │ </Text>}
            <Text bold={header} color={header ? palette.accentSoft : palette.text}>
              {padded.leading}
              {renderSegments(padded.segments, `${rowKey}-${index}`)}
              {padded.trailing}
            </Text>
          </Text>
        );
      })}
    </Text>
  );
  const header = rows[0] ?? [];
  const body = rows.slice(1);
  return (
    <Box key={key} flexDirection="column" marginTop={1}>
      {renderRow(header, true, `${key}-head`)}
      <Text color={palette.border} wrap="truncate">
        {widths.map((cellWidth) => '─'.repeat(cellWidth)).join('─┼─')}
      </Text>
      {body.map((cells, index) => renderRow(cells, false, `${key}-row-${index}`))}
    </Box>
  );
}

export function Markdown({
  text,
  streaming = false,
  width,
}: {
  text: string;
  /** True while tokens are still arriving: unclosed fences render plainly (no highlight flicker). */
  streaming?: boolean;
  /** Available character width for tables and rules. */
  width?: number;
}): React.ReactElement {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '')
    .split('\n');
  const blocks: ReactNode[] = [];
  const available = Math.max(24, width ?? 80);
  let index = 0;
  let lastBlank = false;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (line.trim() === '') {
      if (!lastBlank) blocks.push(<Text key={`blank-${index}`}> </Text>);
      lastBlank = true;
      index += 1;
      continue;
    }
    lastBlank = false;

    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      const language = fence[1] || undefined;
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      const closed = (lines[index] ?? '').startsWith('```');
      if (closed) index += 1;
      blocks.push(
        <CodeBlock
          key={`code-${index}`}
          code={code.join('\n')}
          language={language}
          streaming={streaming && !closed}
        />,
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const content = heading[2] ?? '';
      blocks.push(
        <Box key={`heading-${index}`} marginTop={level <= 2 ? 1 : 0}>
          <Text
            bold
            color={level <= 2 ? palette.accent : level === 3 ? palette.text : palette.muted}
            underline={level === 1}
          >
            {content}
          </Text>
        </Box>,
      );
      index += 1;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(
        <Text key={`rule-${index}`} color={palette.border} wrap="truncate">
          {'─'.repeat(Math.min(available, 80))}
        </Text>,
      );
      index += 1;
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push(
        <Box key={`quote-${index}`} paddingLeft={1}>
          <Text color={palette.accentSoft}>▏ </Text>
          <Text color={palette.muted} italic>
            {renderInline(quote[1] ?? '', `quote-${index}`)}
          </Text>
        </Box>,
      );
      index += 1;
      continue;
    }

    if (line.startsWith('|')) {
      const tableLines: string[] = [];
      while (index < lines.length && (lines[index] ?? '').startsWith('|')) {
        tableLines.push(lines[index] ?? '');
        index += 1;
      }
      if (tableLines.length >= 2 && isTableSeparator(tableLines[1] ?? '')) {
        const rows = [splitTableRow(tableLines[0] ?? ''), ...tableLines.slice(2).map(splitTableRow)];
        blocks.push(
          renderTable(rows, tableAlignments(tableLines[1] ?? ''), available - 2, `table-${index}`),
        );
      } else {
        for (const [tableIndex, tableLine] of tableLines.entries()) {
          blocks.push(
            <Text key={`table-${index}-${tableIndex}`} color={palette.muted} wrap="truncate">
              {tableLine}
            </Text>,
          );
        }
      }
      continue;
    }

    const task = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      const checked = task[2]?.toLowerCase() === 'x';
      blocks.push(
        <Box key={`task-${index}`} paddingLeft={1}>
          <Text>
            {task[1]}
            <Text color={checked ? palette.green : palette.faint} bold>
              {checked ? '☑ ' : '☐ '}
            </Text>
            <Text color={checked ? palette.muted : palette.text}>
              {renderInline(task[3] ?? '', `task-${index}`)}
            </Text>
          </Text>
        </Box>,
      );
      index += 1;
      continue;
    }

    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      blocks.push(
        <Box key={`bullet-${index}`} paddingLeft={1}>
          <Text>
            {bullet[1]}
            <Text color={palette.accent}>• </Text>
            {renderInline(bullet[2] ?? '', `bullet-${index}`)}
          </Text>
        </Box>,
      );
      index += 1;
      continue;
    }

    const ordered = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (ordered) {
      blocks.push(
        <Box key={`ordered-${index}`} paddingLeft={1}>
          <Text>
            {ordered[1]}
            <Text color={palette.accent}>{ordered[2]}. </Text>
            {renderInline(ordered[3] ?? '', `ordered-${index}`)}
          </Text>
        </Box>,
      );
      index += 1;
      continue;
    }

    blocks.push(
      <Text key={`text-${index}`} wrap="wrap">
        {renderInline(line, `text-${index}`)}
      </Text>,
    );
    index += 1;
  }

  return <Box flexDirection="column">{blocks}</Box>;
}

export function Inline({ text }: { text: string }): React.ReactElement {
  return <Text>{renderInline(text, 'inline')}</Text>;
}
