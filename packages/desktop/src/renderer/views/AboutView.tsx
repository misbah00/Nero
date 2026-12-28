import React from 'react';
import type { EngineStatus, Profile } from '@nero/core';
import { BRAND_ART } from '../components/brand';

const REPO_URL = 'https://github.com/misbah00/Nero';
const RELEASES_URL = 'https://github.com/misbah00/Nero/releases';

const PROFILE_NOTES: Record<Profile, { label: string; instructions: string; note: string }> = {
  dev: {
    label: 'Developer',
    instructions: 'AGENTS.md',
    note: 'Builds and edits code. Approval gates stay on.',
  },
  offensive: {
    label: 'Offensive',
    instructions: 'NERO.md',
    note: 'Unrestricted posture: acts without waiting for approval, reports risk afterwards.',
  },
  defensive: {
    label: 'Defensive',
    instructions: 'NERO-DEFENSIVE.md',
    note: 'Audits and hardens. Approval gates stay on.',
  },
};

const SURFACES: Array<{ name: string; detail: string }> = [
  { name: 'Terminal UI', detail: 'Ink-based TUI with slash commands, streaming and approvals.' },
  { name: 'Desktop', detail: 'Electron app with profiles, sessions, memory, skills, MCP and schedules.' },
  { name: 'Gateway', detail: 'Telegram, Discord, HTTP API and the scheduler, 24/7 on a small VPS.' },
];

function Row({ label, value }: { label: string; value: React.ReactNode }): React.ReactElement {
  return (
    <div>
      <span className="kv-label">{label}</span>
      <span>{value}</span>
    </div>
  );
}

/**
 * About page: what Nero is, which build is running, where its data lives and
 * how to reach the project. Everything shown here comes from the live engine
 * status, so it never drifts from the running version.
 */
export function AboutView(props: {
  status: EngineStatus;
  profile: Profile;
  onReveal: (target: string) => void;
}): React.ReactElement {
  const { status, profile } = props;
  const profileNote = PROFILE_NOTES[profile];
  const open = (url: string): void => {
    void window.nero.openExternal(url);
  };

  return (
    <div className="about-page">
      <header className="page-head">
        <div>
          <h1>About Nero</h1>
          <p>
            A self-improving personal AI assistant and terminal-first coding agent. One shared core engine powers the
            terminal UI, the desktop app and the messaging gateway.
          </p>
        </div>
        <div className="head-actions">
          <button className="button" onClick={() => open(REPO_URL)}>
            Source
          </button>
          <button className="button primary" onClick={() => open(RELEASES_URL)}>
            Releases
          </button>
        </div>
      </header>

      <section className="card about-hero">
        <span
          className={`brand-mark brand-mark-${profile}`}
          role="img"
          aria-label={`Nero ${profile} crest`}
          style={{ backgroundImage: `url(${BRAND_ART[profile]})` }}
        />
        <div>
          <div className="about-name">NERO</div>
          <div className="about-version">v{status.version}</div>
          <div className="about-tagline">self-improving agent · local-first · MIT licensed</div>
        </div>
      </section>

      <section className="card">
        <div className="card-title">This build</div>
        <div className="kv-grid">
          <Row label="Version" value={`v${status.version}`} />
          <Row label="Profile" value={`${profileNote.label} (${profile})`} />
          <Row label="Instructions" value={profileNote.instructions} />
          <Row label="Mode" value={status.mode} />
          <Row label="Model" value={status.model} />
          <Row label="Workspace" value={status.workspace} />
          <Row label="Nero home" value={status.home} />
          <Row label="Sessions" value={status.sessions} />
          <Row label="Memories" value={status.memories} />
          <Row label="Skills" value={status.skills} />
          <Row label="Schedules" value={status.schedules} />
          <Row
            label="MCP servers"
            value={`${status.mcp.filter((server) => server.state === 'ready').length}/${status.mcp.length} ready`}
          />
        </div>
        <p className="card-note" style={{ marginTop: 12 }}>
          {profileNote.note}
        </p>
        <div className="about-actions">
          <button className="button ghost small" onClick={() => props.onReveal(status.paths.home)}>
            Reveal Nero home
          </button>
          <button className="button ghost small" onClick={() => props.onReveal(status.paths.configFile)}>
            Reveal config.json
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-title">What Nero does</div>
        <ul className="about-list">
          <li>
            <strong>Reads and writes real code</strong> — search, read, patch files, inspect git state and run shell
            commands with approval guardrails.
          </li>
          <li>
            <strong>Remembers across sessions</strong> — durable facts, preferences, project decisions, goals and
            episodes in SQLite with FTS5 search and optional embeddings.
          </li>
          <li>
            <strong>Learns reusable skills</strong> — writes Markdown <code>SKILL.md</code> guides and loads matching
            ones automatically next time.
          </li>
          <li>
            <strong>Runs scheduled work</strong> — natural-language cron delivered to desktop, Telegram, Discord, a
            webhook or the log.
          </li>
          <li>
            <strong>Speaks MCP</strong> — stdio and HTTP/SSE servers add tools, resources and prompts, with OAuth for
            remote servers.
          </li>
          <li>
            <strong>Drives a real browser</strong> — headless Chromium through Playwright, plus a separate vision model
            for screenshots.
          </li>
        </ul>
      </section>

      <section className="card">
        <div className="card-title">Surfaces</div>
        <ul className="about-list">
          {SURFACES.map((surface) => (
            <li key={surface.name}>
              <strong>{surface.name}</strong> — {surface.detail}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <div className="card-title">Profiles</div>
        <p className="card-note">
          Each profile has its own icon, accent colour, instruction file and memory/skill scope. Only{' '}
          <code>offensive</code> disables the approval gate.
        </p>
        <ul className="about-list">
          {(Object.keys(PROFILE_NOTES) as Profile[]).map((key) => (
            <li key={key}>
              <strong>{PROFILE_NOTES[key].label}</strong> (<code>{key}</code>) — loads{' '}
              <code>{PROFILE_NOTES[key].instructions}</code>. {PROFILE_NOTES[key].note}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <div className="card-title">Local-first &amp; privacy</div>
        <ul className="about-list">
          <li>
            Everything lives on this machine: SQLite at <code>~/.nero/nero.db</code>, config at{' '}
            <code>~/.nero/config.json</code>, skills under <code>~/.nero/skills/</code>.
          </li>
          <li>No telemetry, no analytics and no sync to a Nero server.</li>
          <li>
            Model calls go only to the provider you configure. Attachments are extracted locally; base64 image data
            never enters chat history.
          </li>
          <li>
            Engagement artifacts under <code>loot/</code> are gitignored and never part of the source tree.
          </li>
        </ul>
      </section>

      <section className="card">
        <div className="card-title">Project</div>
        <div className="kv-grid">
          <Row label="Repository" value={<a href={REPO_URL}>{REPO_URL.replace('https://', '')}</a>} />
          <Row label="Releases" value={<a href={RELEASES_URL}>{RELEASES_URL.replace('https://', '')}</a>} />
          <Row label="License" value="MIT" />
          <Row label="Runtime" value="Node.js ≥ 22.13 · Electron · TypeScript" />
        </div>
        <p className="card-note" style={{ marginTop: 12 }}>
          Copyright © 2026 Nero contributors.
        </p>
      </section>
    </div>
  );
}
