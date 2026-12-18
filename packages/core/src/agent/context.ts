import fs from 'node:fs';
import path from 'node:path';
import { truncate } from '../util/text.js';
import type { Profile } from '../types.js';

const CANDIDATES = [
  'AGENTS.md',
  'NERO.md',
  '.nero/AGENTS.md',
  '.nero/instructions.md',
  '.nero/context.md',
];

/**
 * Which instruction files belong to a profile. Each profile loads exactly one
 * posture file, so a coding session cannot inherit "no approval gates" prose
 * and a defensive session cannot inherit pentest permissions.
 */
const CANDIDATES_BY_PROFILE: Record<Profile, string[]> = {
  dev: ['AGENTS.md', '.nero/AGENTS.md', '.nero/instructions.md', '.nero/context.md'],
  offensive: ['NERO.md', '.nero/AGENTS.md', '.nero/instructions.md', '.nero/context.md'],
  defensive: ['NERO-DEFENSIVE.md', '.nero/AGENTS.md', '.nero/instructions.md', '.nero/context.md'],
};

/** Load repository-local agent instructions. Missing files are fine. */
export async function readProjectInstructions(
  workspace: string,
  profile: Profile = 'dev',
): Promise<string> {
  const blocks: string[] = [];
  let total = 0;

  for (const relative of CANDIDATES_BY_PROFILE[profile] ?? CANDIDATES) {
    const file = path.join(workspace, relative);
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size > 40_000) continue;
      const content = await fs.promises.readFile(file, 'utf8');
      if (!content.trim()) continue;
      const block = `### ${relative}\n\n${truncate(content.trim(), 8000)}`;
      if (total + block.length > 16_000) break;
      blocks.push(block);
      total += block.length;
    } catch {
      // not present
    }
  }

  return blocks.join('\n\n');
}
