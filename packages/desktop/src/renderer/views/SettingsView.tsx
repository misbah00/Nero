import React, { useEffect, useState } from 'react';
import type {
  ApprovalRule,
  EngineStatus,
  GeneralSettingsPatch,
  Mode,
  NeroConfig,
  ProviderInfo,
  ProviderSettings,
} from '@nero/core';

interface ProviderDraft {
  open: boolean;
  apiKey: string;
  baseUrl: string;
  model: string;
  enabled: boolean;
}

function draftFor(provider: ProviderInfo, config: NeroConfig | null): ProviderDraft {
  const settings = config?.providers[provider.id];
  return {
    open: false,
    apiKey: '',
    baseUrl: settings?.baseUrl ?? '',
    model: provider.model ?? settings?.model ?? '',
    enabled: settings?.enabled ?? true,
  };
}

export function SettingsView(props: {
  status: EngineStatus;
  config: NeroConfig | null;
  sessionId?: string;
  onModel: (model: string) => void;
  onReveal: (target: string) => void;
  onUpdateGeneral: (patch: GeneralSettingsPatch) => Promise<void>;
  onUpdateProvider: (id: string, settings: ProviderSettings) => Promise<void>;
  onFetchModels: (id: string, overrides: { baseUrl?: string; apiKey?: string }) => Promise<string[]>;
  onReloadMcp: () => Promise<void>;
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

  const [drafts, setDrafts] = useState<Record<string, ProviderDraft>>({});
  const [notice, setNotice] = useState<string>('');
  const [busyId, setBusyId] = useState<string>('');
  const [approvalRules, setApprovalRules] = useState<ApprovalRule[]>([]);

  const loadApprovalRules = async (): Promise<void> => {
    try {
      setApprovalRules(await window.nero.approvals.list(props.sessionId, props.status.workspace));
    } catch {
      setApprovalRules([]);
    }
  };

  useEffect(() => {
    void loadApprovalRules();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.sessionId, props.status.workspace]);

  const [newProvider, setNewProvider] = useState<{ id: string; apiKey: string; baseUrl: string; model: string }>({
    id: '',
    apiKey: '',
    baseUrl: '',
    model: '',
  });

  const [general, setGeneral] = useState<{
    mode: Mode;
    temperature: number;
    maxSteps: number;
    showReasoning: boolean | undefined;
    autoCaptureMemory: boolean | undefined;
    skillsEnabled: boolean | undefined;
    skillsAutoCreate: boolean | undefined;
    skillsMaxInjected: number;
  }>(() => ({
    mode: props.status.mode,
    temperature: props.config?.temperature ?? 0.3,
    maxSteps: props.config?.maxSteps ?? 24,
    showReasoning: props.config?.ui.showReasoning,
    autoCaptureMemory: props.config?.memory.autoCapture,
    skillsEnabled: props.config?.skills.enabled,
    skillsAutoCreate: props.config?.skills.autoCreate,
    skillsMaxInjected: props.config?.skills.maxInjected ?? 2,
  }));

  const updateDraft = (id: string, patch: Partial<ProviderDraft>) => {
    setDrafts((prev) => {
      const base = prev[id] ?? draftFor(props.status.providers.find((p) => p.id === id)!, props.config);
      return { ...prev, [id]: { ...base, ...patch } };
    });
  };

  const saveProvider = async (provider: ProviderInfo) => {
    const draft = drafts[provider.id] ?? draftFor(provider, props.config);
    const settings: ProviderSettings = {
      baseUrl: draft.baseUrl.trim() || undefined,
      model: draft.model.trim() || undefined,
      enabled: draft.enabled,
    };
    if (draft.apiKey.trim()) settings.apiKey = draft.apiKey.trim();
    setBusyId(provider.id);
    try {
      await props.onUpdateProvider(provider.id, settings);
      setNotice(`Provider ${provider.label} saved.`);
      setDrafts((prev) => ({ ...prev, [provider.id]: { ...draft, apiKey: '' } }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  const addProvider = async () => {
    const id = newProvider.id.trim().toLowerCase();
    if (!id || !newProvider.baseUrl.trim() || !newProvider.model.trim()) {
      setNotice('Provider ID, Base URL, and Model are required to add a provider.');
      return;
    }
    setBusyId('__new__');
    try {
      await props.onUpdateProvider(id, {
        baseUrl: newProvider.baseUrl.trim(),
        model: newProvider.model.trim(),
        apiKey: newProvider.apiKey.trim() || undefined,
        enabled: true,
      });
      setNotice(`Provider ${id} added. Now pick a model chip to make it default.`);
      setNewProvider({ id: '', apiKey: '', baseUrl: '', model: '' });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  const saveGeneral = async () => {
    setBusyId('__general__');
    try {
      await props.onUpdateGeneral({
        mode: general.mode,
        temperature: general.temperature,
        maxSteps: general.maxSteps,
        showReasoning: general.showReasoning,
        autoCaptureMemory: general.autoCaptureMemory,
        skillsEnabled: general.skillsEnabled,
        skillsAutoCreate: general.skillsAutoCreate,
        skillsMaxInjected: general.skillsMaxInjected,
      });
      setNotice('Settings saved.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Everything is local under your Nero home. Provider keys below are stored in <code>~/.nero/config.json</code> (mode 0600) and can be overridden anytime by <code>.env</code>.</p>
        </div>
      </header>

      {notice ? <div className="card-note" role="status">{notice}</div> : null}

      <section className="card">
        <div className="card-title">Engine</div>
        <div className="kv-grid">
          <div><span className="kv-label">Version</span><span>v{props.status.version}</span></div>
          <div><span className="kv-label">Model</span><span>{props.status.model}</span></div>
          <div><span className="kv-label">Default mode</span><span>{props.status.mode}</span></div>
          <div><span className="kv-label">Sessions</span><span>{props.status.sessions}</span></div>
          <div><span className="kv-label">Memories</span><span>{props.status.memories}</span></div>
          <div><span className="kv-label">Skills</span><span>{props.status.skills}</span></div>
          <div><span className="kv-label">Schedules</span><span>{props.status.schedules}</span></div>
          <div><span className="kv-label">MCP servers</span><span>{props.status.mcp.filter((server) => server.state === 'ready').length}/{props.status.mcp.length} ready</span></div>
        </div>

        <div className="form-grid" style={{ marginTop: 16 }}>
          <label>
            Default mode
            <select value={general.mode} onChange={(e) => setGeneral((g) => ({ ...g, mode: e.target.value as Mode }))}>
              <option value="build">Build — full autonomy</option>
              <option value="plan">Plan — approval for writes</option>
            </select>
          </label>
          <label>
            Temperature (0–2)
            <input type="number" step="0.1" min={0} max={2} value={general.temperature} onChange={(e) => setGeneral((g) => ({ ...g, temperature: Number(e.target.value) }))} />
          </label>
          <label>
            Max steps per run
            <input type="number" min={1} max={100} value={general.maxSteps} onChange={(e) => setGeneral((g) => ({ ...g, maxSteps: Number(e.target.value) }))} />
          </label>
          <label>
            Show reasoning
            <select
              value={general.showReasoning === undefined ? '' : String(general.showReasoning)}
              onChange={(e) => setGeneral((g) => ({ ...g, showReasoning: e.target.value === '' ? undefined : e.target.value === 'true' }))}
            >
              <option value="">Keep current</option>
              <option value="true">On</option>
              <option value="false">Off</option>
            </select>
          </label>
          <label>
            Auto-capture memory
            <select
              value={general.autoCaptureMemory === undefined ? '' : String(general.autoCaptureMemory)}
              onChange={(e) => setGeneral((g) => ({ ...g, autoCaptureMemory: e.target.value === '' ? undefined : e.target.value === 'true' }))}
            >
              <option value="">Keep current</option>
              <option value="true">On</option>
              <option value="false">Off</option>
            </select>
          </label>
          <label>
            Skills
            <select
              value={general.skillsEnabled === undefined ? '' : String(general.skillsEnabled)}
              onChange={(e) => setGeneral((g) => ({ ...g, skillsEnabled: e.target.value === '' ? undefined : e.target.value === 'true' }))}
            >
              <option value="">Keep current</option>
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
          <label>
            Auto-create skills
            <select
              value={general.skillsAutoCreate === undefined ? '' : String(general.skillsAutoCreate)}
              onChange={(e) => setGeneral((g) => ({ ...g, skillsAutoCreate: e.target.value === '' ? undefined : e.target.value === 'true' }))}
            >
              <option value="">Keep current</option>
              <option value="true">On</option>
              <option value="false">Off</option>
            </select>
          </label>
          <label>
            Relevant skills per turn
            <input
              type="number"
              min={0}
              max={20}
              value={general.skillsMaxInjected}
              onChange={(e) => setGeneral((g) => ({ ...g, skillsMaxInjected: Number(e.target.value) }))}
            />
          </label>
        </div>
        <div className="form-row end">
          <button className="button small" disabled={busyId === '__general__'} onClick={() => void saveGeneral()}>
            {busyId === '__general__' ? 'Saving…' : 'Save engine settings'}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-title">
          Remembered approvals <span className="count">{approvalRules.length}</span>
        </div>
        <p className="card-note">
          “Allow for session” and “Always allow here” decisions are remembered per exact file or command. Clear them anytime;
          high-risk commands still ask unless explicitly remembered.
        </p>
        {approvalRules.length === 0 ? (
          <div className="empty-note">No remembered approvals. The approval dialog can remember an action for this session or workspace.</div>
        ) : (
          <ul className="list">
            {approvalRules.map((rule) => (
              <li key={rule.id} className="list-item">
                <span className={`tag scope-${rule.scope}`}>{rule.scope}</span>
                <div className="list-main">
                  <div>{rule.summary}</div>
                  <div className="list-meta">
                    {rule.action} · <code>{rule.key}</code> · {new Date(rule.createdAt).toLocaleString()}
                  </div>
                </div>
                <button
                  className="icon-button danger"
                  title="Forget this approval"
                  onClick={async () => {
                    await window.nero.approvals.clear({ id: rule.id });
                    await loadApprovalRules();
                    setNotice('Approval rule removed.');
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        {approvalRules.length > 0 ? (
          <div className="form-row end">
            <button
              className="button small ghost"
              onClick={async () => {
                if (props.sessionId) {
                  await window.nero.approvals.clear({ scope: 'session', subject: props.sessionId });
                }
                await window.nero.approvals.clear({ scope: 'project', subject: props.status.workspace });
                await loadApprovalRules();
                setNotice('Approval rules cleared.');
              }}
            >
              Clear remembered rules
            </button>
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="card-title">
          MCP servers <span className="count">{props.status.mcp.length}</span>
        </div>
        <p className="card-note">
          Model Context Protocol servers add external tools, resources and prompts (GitHub, databases, browsers, internal APIs)
          to Nero. Add servers with <code>nero mcp add</code> or edit <code>~/.nero/config.json</code>, then reload. Non-read-only
          tools use the approval flow; remote servers can use OAuth from the <strong>MCP</strong> page. OAuth tokens live in{' '}
          <code>~/.nero/mcp-auth.json</code>.
        </p>
        {props.status.mcp.length === 0 ? (
          <div className="empty-note">No MCP servers configured. Try `nero mcp add filesystem --command npx --arg -y --arg @modelcontextprotocol/server-filesystem --arg .`</div>
        ) : (
          <ul className="list">
            {props.status.mcp.map((server) => (
              <li key={server.name} className="list-item">
                <span className={`tag mcp-${server.state}`}>{server.state}</span>
                <div className="list-main">
                  <div>{server.name}</div>
                  <div className="list-meta">
                    {server.transport} · {server.toolCount} tool{server.toolCount === 1 ? '' : 's'} ·{' '}
                    {server.resourceCount} resource{server.resourceCount === 1 ? '' : 's'} · {server.promptCount} prompt
                    {server.promptCount === 1 ? '' : 's'}
                    {server.auth === 'authorized' ? ' · OAuth' : ''}
                  </div>
                  {server.error ? <div className="list-meta danger-text">{server.error}</div> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="form-row end">
          {props.status.mcp.some((server) => server.state === 'auth-required') ? (
            <span className="card-note">Authorization is needed. Open the MCP page to log in.</span>
          ) : null}
          <button
            className="button small ghost"
            disabled={busyId === '__mcp__'}
            onClick={async () => {
              setBusyId('__mcp__');
              try {
                await props.onReloadMcp();
                setNotice('MCP servers reloaded.');
              } catch (error) {
                setNotice(error instanceof Error ? error.message : String(error));
              } finally {
                setBusyId('');
              }
            }}
          >
            {busyId === '__mcp__' ? 'Reloading…' : 'Reload MCP servers'}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-title">Providers</div>
        <p className="card-note">
          Edit base URL / API key / default model inline, or add any OpenAI-compatible endpoint as a new provider — no config file editing needed. Leave API key blank to keep the saved/env key.
        </p>

        {props.status.providers.map((provider) => {
          const draft = drafts[provider.id] ?? draftFor(provider, props.config);
          const settings = props.config?.providers[provider.id];
          const hasSavedKey = Boolean(settings?.apiKey);
          const modelValue = draft.model || provider.model || '';
          const chips = Array.from(new Set([...(provider.suggestedModels ?? []), ...(modelValue ? [modelValue] : [])]));
          return (
            <div key={provider.id} style={{ borderTop: '1px solid var(--border-soft)', paddingTop: 12, marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <strong>{provider.label}</strong> <code style={{ color: 'var(--muted)' }}>{provider.id}</code>
                  {provider.local ? <span className="tag">local</span> : null}
                  <span style={{ marginLeft: 8 }}>{provider.configured ? <span className="text-green">configured</span> : <span className="text-dim">not configured</span>}</span>
                </div>
                <button className="button small ghost" onClick={() => updateDraft(provider.id, { open: !draft.open })}>
                  {draft.open ? 'Close' : 'Edit'}
                </button>
              </div>

              <div className="model-chips" style={{ marginTop: 8 }}>
                {chips.slice(0, 8).map((model) => {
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

              {draft.open ? (
                <div style={{ marginTop: 10 }}>
                  <div className="form-grid">
                    <label>
                      Base URL
                      <input value={draft.baseUrl} onChange={(e) => updateDraft(provider.id, { baseUrl: e.target.value })} placeholder="https://api.example.com/v1" />
                    </label>
                    <label>
                      Default model
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input value={draft.model} onChange={(e) => updateDraft(provider.id, { model: e.target.value })} placeholder={provider.suggestedModels[0] ?? 'model-id'} />
                        <button
                          className="button small ghost"
                          disabled={busyId === `fetch-${provider.id}`}
                          onClick={async () => {
                            setBusyId(`fetch-${provider.id}`);
                            try {
                              const models = await props.onFetchModels(provider.id, { baseUrl: draft.baseUrl, apiKey: draft.apiKey });
                              updateDraft(provider.id, { model: models[0] });
                              setNotice(`Fetched ${models.length} models.`);
                            } catch (error) {
                              setNotice(String(error));
                            } finally {
                              setBusyId('');
                            }
                          }}
                        >
                          Fetch
                        </button>
                      </div>
                    </label>
                    <label>
                      API key {hasSavedKey ? '(saved — blank keeps it)' : '(from .env if set)'}
                      <input type="password" value={draft.apiKey} onChange={(e) => updateDraft(provider.id, { apiKey: e.target.value })} placeholder={hasSavedKey ? '•••••• saved' : 'sk-…'} autoComplete="off" />
                    </label>
                    <label>
                      Enabled
                      <select value={String(draft.enabled)} onChange={(e) => updateDraft(provider.id, { enabled: e.target.value === 'true' })}>
                        <option value="true">Enabled</option>
                        <option value="false">Disabled</option>
                      </select>
                    </label>
                  </div>
                  <div className="form-row end">
                    <button className="button small" disabled={busyId === provider.id} onClick={() => void saveProvider(provider)}>
                      {busyId === provider.id ? 'Saving…' : 'Save provider'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}

        <div className="advanced-form">
          <div className="card-title" style={{ marginBottom: 8 }}>Add provider</div>
          <div className="form-grid">
            <label>
              Provider ID
              <input value={newProvider.id} onChange={(e) => setNewProvider((p) => ({ ...p, id: e.target.value }))} placeholder="e.g. 9router or my-gateway" />
            </label>
            <label>
              Base URL
              <input value={newProvider.baseUrl} onChange={(e) => setNewProvider((p) => ({ ...p, baseUrl: e.target.value }))} placeholder="http://localhost:20128/v1" />
            </label>
            <label>
              API key
              <input type="password" value={newProvider.apiKey} onChange={(e) => setNewProvider((p) => ({ ...p, apiKey: e.target.value }))} placeholder="sk-… (optional for local)" autoComplete="off" />
            </label>
            <label>
              Default model
              <input value={newProvider.model} onChange={(e) => setNewProvider((p) => ({ ...p, model: e.target.value }))} placeholder="auto" />
            </label>
          </div>
          <div className="form-row end">
            <button className="button small" disabled={busyId === '__new__'} onClick={() => void addProvider()}>
              {busyId === '__new__' ? 'Adding…' : 'Add provider'}
            </button>
          </div>
          <p className="card-note">9Router preset: ID <code>9router</code>, Base URL <code>http://localhost:20128/v1</code>, model <code>auto</code> (or a combo like <code>cc/claude-opus-4-7</code>).</p>
        </div>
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
