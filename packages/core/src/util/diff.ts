/**
 * Lightweight diff for tool feedback. It highlights the changed middle section
 * and surrounding context; it is not a minimal-edit diff, which is fine for
 * showing an agent or user what changed.
 */
export function simpleUnifiedDiff(
  oldText: string,
  newText: string,
  fileLabel: string,
  contextLines = 3,
): string {
  if (oldText === newText) return `(no changes to ${fileLabel})`;
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMiddle = oldLines.slice(Math.max(0, prefix - contextLines), oldLines.length - suffix);
  const newMiddle = newLines.slice(Math.max(0, prefix - contextLines), newLines.length - suffix);
  const startLine = Math.max(1, prefix - contextLines);
  const oldCount = oldLines.length - suffix - (prefix - contextLines);
  const newCount = newLines.length - suffix - (prefix - contextLines);

  const lines = [
    `--- a/${fileLabel}`,
    `+++ b/${fileLabel}`,
    `@@ -${startLine},${Math.max(0, oldCount)} +${startLine},${Math.max(0, newCount)} @@`,
  ];

  if (suffix > 0) {
    const context = oldLines.slice(0, Math.max(0, prefix - contextLines));
    for (const line of context.slice(-contextLines)) lines.push(` ${line}`);
  }

  for (const line of oldMiddle) lines.push(`-${line}`);
  for (const line of newMiddle) lines.push(`+${line}`);

  if (suffix > 0) {
    for (const line of oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + contextLines)) {
      lines.push(` ${line}`);
    }
  }

  return lines.join('\n');
}
