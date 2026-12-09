import React from 'react';
import type { EngineStatus, NeroConfig } from '@nero/core';

export function SettingsView(props: {
  status: EngineStatus;
  config: NeroConfig | null;
  onModel: (model: string) => void;
  onReveal: (target: string) => void;
}): React.ReactElement {
  const paths = props.status.paths;
  const rows: Array<{ label: string; value: string }> = [
    { label: 'Nero home', value: paths.home },
    { label: 'Config', value: paths.configFile },
    { label: 'Database', value: paths.databaseFile },
    { label: 'Skills', value: paths.skillsDir },
    { label: 'User model', value: paths.userModelFile },
    { label: 'Logs', value: paths.logsDir },
    { label: 'Workspace', value: paths.workspace },
  ];

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Everything is local: SQLite, Markdown and JSON under your Nero home. Secrets come from environment variables or <code>.env</code>.</p>
        </div>
      </header>

      <section className="card">
        <div className="card-title">Engine</div>
        <div className="kv-grid">
          <div>
            <span className="kv-label">Version</span>
            <span>v{props.status.version}</span>
          </div>
          <div>
            <span className="kv-label">Model</span>
            <span>{props.status.model}</span>
          </div>
          <div>
            <span className="kv-label">Default mode</span>
            <span>{props.status.mode}</span>
          </div>
          <div>
            <span className="kv-label">Sessions</span>
            <span>{props.status.sessions}</span>
          </div>
          <div>
            <span className="kv-label">Memories</span>
            <span>{props.status.memories}</span>
          </div>
          <div>
            <span className="kv-label">Skills</span>
            <span>{props.status.skills}</span>
          </div>
          <div>
            <span className="kv-label">Schedules</span>
            <span>{props.status.schedules}</span>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-title">Providers</div>
        <p className="card-note">
          Set <code>OPENAI_API_KEY</code>, <code>ANTHROPIC_API_KEY</code>, <code>GOOGLE_API_KEY</code>, <code>OPENROUTER_API_KEY</code> or run a
          local Ollama / LM Studio server. Keys are read from the environment or <code>.env</code>; they are never written into the config file by the UI.
        </p>
        <table className="provider-table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Status</th>
              <th>Models</th>
            </tr>
          </thead>
          <tbody>
            {props.status.providers.map((provider) => (
              <tr key={provider.id}>
                <td>
                  <strong>{provider.label}</strong>
                  {provider.local ? <span className="tag">local</span> : null}
                </td>
                <td>{provider.configured ? <span className="text-green">configured</span> : <span className="text-dim">not configured</span>}</td>
                <td>
                  <div className="model-chips">
                    {provider.suggestedModels.slice(0, 5).map((model) => {
                      const value = `${provider.id}/${model}`;
                      return (
                        <button
                          key={value}
                          className={`chip ${props.status.model === value ? 'active' : ''}`}
                          onClick={() => props.onModel(value)}
                          disabled={!provider.configured && !provider.local}
                          title={value}
                        >
                          {model}
                        </button>
                      );
                    })}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <div className="card-title">Paths</div>
        <ul className="list paths">
          {rows.map((row) => (
            <li key={row.label} className="list-item">
              <span className="path-label">{row.label}</span>
              <code className="path-value">{row.value}</code>
              <button className="button small ghost" onClick={() => props.onReveal(row.value)}>
                Reveal
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <details>
          <summary className="card-title">Redacted configuration</summary>
          <pre className="config-json">{props.config ? JSON.stringify(props.config, null, 2) : 'Loading…'}</pre>
        </details>
      </section>

      <section className="card">
        <div className="card-title">Run Nero 24/7</div>
        <p className="card-note">
          The desktop app runs the scheduler while it is open. For a persistent host, run <code>nero gateway</code> on a small VPS or with Docker.
          It exposes Telegram, Discord, the HTTP API and the same scheduler against the same local data directory.
        </p>
      </section>
    </div>
  );
}
