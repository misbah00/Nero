export interface PlanSection {
  /** Numbered/bulleted steps extracted from the `## Plan` block. */
  steps: string[];
  /** The reply with the plan block removed; empty when nothing else was written. */
  body: string;
}

interface PlanBlock {
  headingIndex: number;
  /** Exclusive end index of the removed block. */
  endIndex: number;
  steps: string[];
}

function findPlanBlock(lines: string[]): PlanBlock | null {
  let headingIndex = -1;
  let endIndex = lines.length;
  const steps: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim();

    if (headingIndex < 0) {
      const heading = trimmed.match(/^#{1,4}\s+(.*)$/);
      const title = heading?.[1]?.trim().toLowerCase();
      const bare = trimmed.replace(/^\*\*|\*\*$/g, '').replace(/:$/, '').trim().toLowerCase();
      if (title?.startsWith('plan') || bare === 'plan') headingIndex = index;
      continue;
    }

    // Inside the plan section.
    if (/^#{1,4}\s+/.test(trimmed)) {
      endIndex = index;
      break;
    }
    const item = trimmed.match(/^(?:\d+[.)]|[-*+])\s+(.+)$/);
    if (item?.[1]) {
      const step = item[1]
        .replace(/[*_`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
      if (step) steps.push(step);
      if (steps.length >= 12) {
        endIndex = index + 1;
        break;
      }
      continue;
    }
    if (trimmed === '') continue;
    if (steps.length > 0) {
      endIndex = index;
      break;
    }
  }

  if (headingIndex < 0 || steps.length < 2) return null;
  return { headingIndex, endIndex, steps };
}

/**
 * Extract the step list from a model reply containing a `## Plan` section.
 * Accepts numbered (`1.`) or bullet (`-`) items under the heading and stops at
 * the next heading. Returns [] when no usable plan (2+ steps) is present.
 */
export function extractPlanSteps(text: string): string[] {
  if (!text?.trim()) return [];
  return findPlanBlock(text.replace(/\r\n/g, '\n').split('\n'))?.steps ?? [];
}

/**
 * Split a reply into its plan block and the surrounding prose. UI layers render
 * the steps once (as a plan card), so they show `body` instead of the raw text
 * to avoid printing the same plan twice.
 */
export function splitPlanSection(text: string): PlanSection {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return { steps: [], body: '' };
  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');
  const block = findPlanBlock(lines);
  if (!block) return { steps: [], body: trimmed };
  const body = [...lines.slice(0, block.headingIndex), ...lines.slice(block.endIndex)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { steps: block.steps, body };
}
