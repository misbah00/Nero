import React, { memo } from 'react';
import { Text } from 'ink';

export interface StreamingCursorProps {
  show?: boolean;
  color?: string;
}

export const StreamingCursor = memo(function StreamingCursor({
  show = false,
  color = '#f5a623',
}: StreamingCursorProps): React.ReactElement | null {
  if (!show) return null;
  return (
    <Text color={color} bold>
      {' '}
      ▌
    </Text>
  );
});
