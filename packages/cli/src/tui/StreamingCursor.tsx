import React, { memo } from 'react';
import { Text } from 'ink';
import { palette } from './palette.js';

export interface StreamingCursorProps {
  show?: boolean;
  color?: string;
}

export const StreamingCursor = memo(function StreamingCursor({
  show = false,
  color = palette.accent,
}: StreamingCursorProps): React.ReactElement | null {
  if (!show) return null;
  return (
    <Text color={color} bold>
      ▌
    </Text>
  );
});
