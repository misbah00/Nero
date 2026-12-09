import React, { memo } from 'react';
import { Box, Text } from 'ink';

export interface StepProgressProps {
  current: number;
  total: number;
  /** Total terminal cells for the bar (clamped internally). */
  width?: number;
}

export const StepProgress = memo(function StepProgress({
  current,
  total,
  width = 60,
}: StepProgressProps): React.ReactElement {
  const safeTotal = Math.max(1, Math.floor(total) || 1);
  const safeCurrent = Math.min(safeTotal, Math.max(0, Math.floor(current) || 0));
  const percentage = Math.round((safeCurrent / safeTotal) * 100);
  const barWidth = Math.max(10, Math.min(80, Math.floor(width) || 60) - 6);
  const filled = Math.round((safeCurrent / safeTotal) * barWidth);
  const empty = Math.max(0, barWidth - filled);

  return (
    <Box>
      <Text color="#7bd88f" bold>
        {'█'.repeat(filled)}
      </Text>
      <Text dimColor>{'░'.repeat(empty)}</Text>
      <Text dimColor>
        {'  '}
        {safeCurrent}/{safeTotal} ({percentage}%)
      </Text>
    </Box>
  );
});
