import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { EngineStatus } from '@nero/core';
import { AboutView } from './AboutView';

const status = {
  version: '0.2.0',
  home: '/home/nara/.nero',
  workspace: '/home/nara/nero',
  model: 'apmix/hy4.1-flash-free',
  mode: 'build',
  sessions: 3,
  memories: 12,
  skills: 22,
  schedules: 0,
  providers: [],
  mcp: [{ name: 'nero-evidence', state: 'ready' }],
  browser: { enabled: true, running: false },
  vision: { enabled: true },
  search: { enabled: true },
  paths: { home: '/home/nara/.nero', configFile: '/home/nara/.nero/config.json' },
} as unknown as EngineStatus;

describe('AboutView', () => {
  it('renders the live version, active profile and project links', () => {
    const html = renderToStaticMarkup(
      React.createElement(AboutView, { status, profile: 'offensive', onReveal: () => {} }),
    );
    expect(html).toContain('About Nero');
    expect(html).toContain('v0.2.0');
    expect(html).toContain('Offensive');
    expect(html).toContain('NERO.md');
    expect(html).toContain('github.com/misbah00/Nero');
    expect(html).toContain('No telemetry');
    expect(html).toContain('MIT');
  });

  it('shows the dev profile instruction file when running as dev', () => {
    const html = renderToStaticMarkup(
      React.createElement(AboutView, { status, profile: 'dev', onReveal: () => {} }),
    );
    expect(html).toContain('AGENTS.md');
    expect(html).toContain('Developer');
  });
});
