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

export function Markdown({
  text,
  streaming = false,
}: {
  text: string;
  /** True while tokens are still arriving: unclosed fences render plainly (no highlight flicker). */
  streaming?: boolean;
}): React.ReactElement {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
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

    if (line.trim() === '') {
      blocks.push(<Text key={`blank-${index}`}> </Text>);
      index += 1;
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const content = heading[2] ?? '';
      blocks.push(
        <Box key={`heading-${index}`} marginTop={level <= 2 ? 1 : 0}>
          <Text bold color={level <= 1 ? palette.accent : palette.text} underline={level === 1}>
            {content}
          </Text>
        </Box>,
      );
      index += 1;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(
        <Text key={`rule-${index}`} color={palette.faint}>
          {'─'.repeat(40)}
        </Text>,
      );
      index += 1;
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push(
        <Box key={`quote-${index}`} paddingLeft={2}>
          <Text color={palette.faint}>│ </Text>
          <Text dimColor italic>
            {renderInline(quote[1] ?? '', `quote-${index}`)}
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

    if (line.startsWith('|')) {
      blocks.push(
        <Text key={`table-${index}`} color={palette.muted}>
          {line}
        </Text>,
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
