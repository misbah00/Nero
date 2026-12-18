import React, { memo, useMemo } from 'react';
import { Box, Text } from 'ink';
import hl from 'cli-highlight';
import { palette } from './palette.js';

export interface CodeBlockProps {
  code: string;
  language?: string;
  /** When true the fence is still streaming: skip highlighting (faster, avoids flicker on partial code). */
  streaming?: boolean;
}

function DiffBlock({ code }: { code: string }): React.ReactElement {
  const lines = useMemo(() => code.replace(/\r/g, '').split('\n'), [code]);
  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderLeft
      borderLeftColor={palette.borderActive}
      paddingLeft={1}
    >
      <Text color={palette.faint}>diff</Text>
      {lines.map((line, index) => {
        let color: string | undefined;
        let bold = false;
        if (line.startsWith('+++') || line.startsWith('---')) {
          color = palette.muted;
          bold = true;
        } else if (line.startsWith('@@')) {
          color = palette.cyan;
        } else if (line.startsWith('+')) {
          color = palette.green;
        } else if (line.startsWith('-')) {
          color = palette.red;
        } else {
          color = palette.muted;
        }
        return (
          <Text key={`diff-${index}`} color={color} bold={bold}>
            {line || ' '}
          </Text>
        );
      })}
    </Box>
  );
}

export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  streaming,
}: CodeBlockProps): React.ReactElement {
  const highlighted = useMemo(() => {
    if (streaming || language === 'diff' || language === 'patch') return code;
    try {
      return hl.highlight(code, {
        language: language || undefined,
        ignoreIllegals: true,
        theme: 'github',
      });
    } catch {
      return code;
    }
  }, [code, language, streaming]);

  if (language === 'diff' || language === 'patch') {
    return <DiffBlock code={code} />;
  }

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderLeft
      borderLeftColor={palette.borderActive}
      paddingLeft={1}
    >
      {language ? <Text color={palette.accentSoft}>{language}</Text> : null}
      <Text>{highlighted.replace(/\n$/, '') || ' '}</Text>
    </Box>
  );
});
