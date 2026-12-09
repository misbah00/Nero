/**
 * Calculate step progress based on usage statistics.
 * Assumes a typical task takes about 5-7 steps, or can be estimated per-project.
 */
export function calculateStepProgress(
  steps: number,
  maxSteps: number = 7,
  minSteps: number = 2
): { current: number; total: number } {
  // Clamp the current step to reasonable bounds
  const clampedSteps = Math.max(minSteps, Math.min(steps, maxSteps));

  // Calculate a natural-looking progress based on total steps
  const total = maxSteps;
  const current = minSteps + Math.round((clampedSteps - minSteps) * (total - minSteps) / (maxSteps - minSteps));

  return {
    current,
    total,
  };
}
