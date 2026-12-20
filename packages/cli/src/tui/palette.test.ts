import { describe, expect, it } from 'vitest';
import { applyProfilePalette, palette } from './palette.js';

describe('applyProfilePalette', () => {
  it('gives the dev profile a neon-blue accent', () => {
    applyProfilePalette('dev');
    expect(palette.accent).toBe('#35c8ff');
    expect(palette.accentSoft).toBe('#8ce4ff');
  });

  it('gives the offensive profile a neon-red accent', () => {
    applyProfilePalette('offensive');
    expect(palette.accent).toBe('#ff1f3d');
    expect(palette.accentSoft).toBe('#ff8fa3');
  });

  it('gives the defensive profile a neon-green accent', () => {
    applyProfilePalette('defensive');
    expect(palette.accent).toBe('#2ee88a');
    expect(palette.accentSoft).toBe('#7dffc0');
  });

  it('mutates the shared palette in place so memoized components follow', () => {
    const reference = palette;
    applyProfilePalette('dev');
    expect(reference.accent).toBe('#35c8ff');
    applyProfilePalette('offensive');
    expect(reference.accent).toBe('#ff1f3d');
    applyProfilePalette('defensive');
    expect(reference.accent).toBe('#2ee88a');
  });
});
