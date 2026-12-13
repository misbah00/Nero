import React, { type ReactNode } from 'react';
import { Box, Text } from 'ink';
import { palette } from './palette.js';
import { CodeBlock } from './CodeBlock.js';

export { palette } from './palette.js';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  const parts = text.split(pattern).filter((part) => part !== '');
  return parts.map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <Text key={key} bold>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <Text key={key} color={palette.cyan}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <Text key={key} italic>
          {part.slice(1, -1)}
        </Text>
      );
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      return (
        <Text key={key}>
          <Text color={palette.cyan}>{link[1]}</Text>
          <Text dimColor> ({link[2]})</Text>
        </Text>
      );
    }
    return <Text key={key}>{part}</Text>;
  });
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

function truncateCell(value: string, width: number): string {
  if (width <= 0) return '';
  if (value.length <= width) return value;
  if (width === 1) return '…';
  return `${value.slice(0, width - 1)}…`;
}

function padCell(value: string, width: number, align: 'left' | 'right' | 'center'): string {
  const text = truncateCell(value, width);
  const gap = Math.max(0, width - text.length);
  if (align === 'right') return `${' '.repeat(gap)}${text}`;
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return `${' '.repeat(left)}${text}${' '.repeat(gap - left)}`;
  }
  return `${text}${' '.repeat(gap)}`;
}

function tableWidths(rows: string[][], available: number): number[] {
  const columns = Math.max(...rows.map((row) => row.length));
  const natural = Array.from({ length: columns }, (_, column) =>
    Math.max(3, ...rows.map((row) => (row[column] ?? '').length)),
  );
  const separators = Math.max(0, columns - 1) * 3;
  const total = natural.reduce((sum, width) => sum + width, 0) + separators;
  if (total <= available) return natural;

  const usable = Math.max(columns * 3, available - separators);
  const scale = usable / Math.max(1, natural.reduce((sum, width) => sum + width, 0));
  const widths = natural.map((width) => Math.max(3, Math.floor(width * scale)));
  let remainder = usable - widths.reduce((sum, width) => sum + width, 0);
  let index = 0;
  while (remainder > 0 && widths.length > 0) {
    widths[index % widths.length] = (widths[index % widths.length] ?? 3) + 1;
    remainder -= 1;
    index += 1;
  }
  return widths;
}

function renderTable(rows: string[][], alignments: Array<'left' | 'right' | 'center'>, width: number, key: string): React.ReactElement {
  const widths = tableWidths(rows, Math.max(20, width));
  const renderRow = (cells: string[], header: boolean, rowKey: string): React.ReactElement => (
    <Text key={rowKey} wrap="truncate">
      {cells.map((cell, index) => {
        const pad = padCell(cell, widths[index] ?? 3, alignments[index] ?? 'left');
        return (
          <Text key={`${rowKey}-${index}`} bold={header} color={header ? palette.text : undefined}>
            {index === 0 ? pad : ` │ ${pad}`}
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
        <Text key={`rule-${index}`} color={palette.faint} wrap="truncate">
          {'─'.repeat(Math.min(available, 80))}
        </Text>,
      );
      index += 1;
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push(
        <Box key={`quote-${index}`} paddingLeft={2}>
          <Text color={palette.borderActive}>│ </Text>
          <Text dimColor italic>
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
            <Text color={checked ? palette.green : palette.faint}>{checked ? '☑ ' : '☐ '}</Text>
            <Text dimColor={checked}>{renderInline(task[3] ?? '', `task-${index}`)}</Text>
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
