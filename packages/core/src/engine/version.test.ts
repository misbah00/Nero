import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NERO_VERSION } from './engine.js';

describe('NERO_VERSION', () => {
  it('matches the @nero/core package.json version (no hardcoded drift)', () => {
    const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
    expect(NERO_VERSION).toBe(pkg.version);
    expect(NERO_VERSION).not.toBe('0.1.0');
  });
});
