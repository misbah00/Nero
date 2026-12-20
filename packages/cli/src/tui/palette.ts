import type { Profile } from '@nero/core';

/**
 * One accent per profile so a terminal's profile is readable at a glance:
 * dev = neon blue, offensive = neon red, defensive = neon green. AMBER stays as
 * the fallback for anything unexpected.
 */
const AMBER = {
  accent: '#f7a928',
  accentSoft: '#dba24c',
} as const;

const NEON_BLUE = {
  accent: '#35c8ff',
  accentSoft: '#8ce4ff',
} as const;

const NEON_RED = {
  accent: '#ff1f3d',
  accentSoft: '#ff8fa3',
} as const;

const NEON_GREEN = {
  accent: '#2ee88a',
  accentSoft: '#7dffc0',
} as const;

const ACCENT_BY_PROFILE: Record<Profile, { accent: string; accentSoft: string }> = {
  dev: NEON_BLUE,
  offensive: NEON_RED,
  defensive: NEON_GREEN,
};

export const palette = {
  accent: AMBER.accent as string,
  accentSoft: AMBER.accentSoft as string,
  muted: '#939aa8',
  faint: '#646c7b',
  text: '#e8ebf0',
  green: '#7bd88f',
  red: '#ff6b6b',
  cyan: '#6cc9e8',
  blue: '#7aa2f7',
  purple: '#bb9af7',
  /** Subtle hover/selection background. */
  surface: '#141a23',
  /** Raised surface for the active row. */
  surfaceRaised: '#1c2330',
  /** Hairline borders. */
  border: '#232a36',
  /** Bright border for focused elements. */
  borderActive: '#384254',
};

/**
 * Mutates the shared palette in place. Call it before the first render (and
 * again when the profile changes) — components read `palette` directly, so a
 * new object would not reach them.
 */
export function applyProfilePalette(profile: Profile): void {
  const next = ACCENT_BY_PROFILE[profile] ?? AMBER;
  palette.accent = next.accent;
  palette.accentSoft = next.accentSoft;
}
