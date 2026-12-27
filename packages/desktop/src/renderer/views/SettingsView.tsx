import React, { useEffect, useState } from 'react';
import type {
  ApprovalRule,
  BrowserSettings,
  BrowserStatus,
  EngineStatus,
  GeneralSettingsPatch,
  Mode,
  NeroConfig,
  Profile,
  ProviderInfo,
  ProviderSettings,
  SearchSettings,
  SearchStatus,
  Verbosity,
  VisionSettings,
  VisionStatus,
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
  onUpdateBrowser: (patch: Partial<BrowserSettings>) => Promise<BrowserStatus>;
  onUpdateVision: (patch: Partial<VisionSettings>) => Promise<VisionStatus>;
  onUpdateSearch: (patch: Partial<SearchSettings>) => Promise<SearchStatus>;
  onCheckBrowser: () => Promise<BrowserStatus>;
  onFetchModels: (id: string, overrides: { baseUrl?: string; apiKey?: string }) => Promise<string[]>;
  onReloadMcp: () => Promise<void>;
  notifyBackground: boolean;
  onToggleNotifyBackground: (value: boolean) => void;
  theme: 'dark' | 'light';
  onToggleTheme: (theme: 'dark' | 'light') => void;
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
  const [tab, setTab] = useState<'engine' | 'search' | 'browser' | 'approvals' | 'mcp' | 'providers' | 'paths'>('engine');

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
    verbosity: Verbosity;
    temperature: number;
    maxSteps: number;
    showReasoning: boolean | undefined;
    autoCaptureMemory: boolean | undefined;
    skillsEnabled: boolean | undefined;
    skillsAutoCreate: boolean | undefined;
    skillsMaxInjected: number;
    offensiveEnabled: boolean | undefined;
    profile: Profile;
  }>(() => ({
    mode: props.status.mode,
    profile: props.config?.profile ?? 'dev',
    verbosity: props.config?.verbosity ?? 'normal',
    temperature: props.config?.temperature ?? 0.3,
    maxSteps: props.config?.maxSteps ?? 24,
    showReasoning: props.config?.ui.showReasoning,
    autoCaptureMemory: props.config?.memory.autoCapture,
    skillsEnabled: props.config?.skills.enabled,
    skillsAutoCreate: props.config?.skills.autoCreate,
    skillsMaxInjected: props.config?.skills.maxInjected ?? 2,
    offensiveEnabled: props.config?.offensive.enabled,
  }));

  const [browserDraft, setBrowserDraft] = useState<BrowserSettings>(() => ({
    enabled: props.config?.browser.enabled ?? true,
    headless: props.config?.browser.headless ?? true,
    executablePath: props.config?.browser.executablePath,
    viewportWidth: props.config?.browser.viewportWidth ?? 1280,
    viewportHeight: props.config?.browser.viewportHeight ?? 800,
    timeoutMs: props.config?.browser.timeoutMs ?? 30_000,
    maxTextChars: props.config?.browser.maxTextChars ?? 12_000,
    maxSessions: props.config?.browser.maxSessions ?? 8,
  }));
  const [visionDraft, setVisionDraft] = useState<VisionSettings>(() => ({
    enabled: props.config?.vision.enabled ?? true,
    provider: props.config?.vision.provider,
    model: props.config?.vision.model,
    maxTokens: props.config?.vision.maxTokens ?? 1_024,
    timeoutMs: props.config?.vision.timeoutMs ?? 60_000,
  }));
  const [searchDraft, setSearchDraft] = useState<SearchSettings>(() => ({
    enabled: props.config?.search.enabled ?? true,
    provider: props.config?.search.provider ?? 'duckduckgo',
    baseUrl: props.config?.search.baseUrl,
    apiKey: props.config?.search.apiKey === 'redacted' ? '' : props.config?.search.apiKey,
    maxResults: props.config?.search.maxResults ?? 5,
    timeoutMs: props.config?.search.timeoutMs ?? 15_000,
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
        verbosity: general.verbosity,
        temperature: general.temperature,
        maxSteps: general.maxSteps,
        showReasoning: general.showReasoning,
        autoCaptureMemory: general.autoCaptureMemory,
        skillsEnabled: general.skillsEnabled,
        skillsAutoCreate: general.skillsAutoCreate,
        skillsMaxInjected: general.skillsMaxInjected,
        offensiveEnabled: general.offensiveEnabled,
        profile: general.profile,
      });
      setNotice('Settings saved.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  const saveBrowser = async () => {
    setBusyId('__browser__');
    try {
      const status = await props.onUpdateBrowser({
        ...browserDraft,
        executablePath: browserDraft.executablePath?.trim() || undefined,
      });
      setNotice(
        status.enabled
          ? 'Browser settings saved. Ask Nero to open a page whenever you need it.'
          : 'Browser disabled. Browser tools were removed.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  const checkBrowser = async () => {
    setBusyId('__browser-check__');
    try {
      const status = await props.onCheckBrowser();
      setNotice(
        status.executable
          ? `Chromium launched: ${status.executable}`
          : 'Chromium launched with Playwright’s bundled executable.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  const saveVision = async () => {
    setBusyId('__vision__');
    try {
      const status = await props.onUpdateVision({
        ...visionDraft,
        provider: visionDraft.provider?.trim() || undefined,
        model: visionDraft.model?.trim() || undefined,
      });
      setNotice(
        status.enabled
          ? `Vision saved${status.provider ? `: ${status.provider}/${status.model ?? 'default'}` : ' (no provider configured)'}.`
          : 'Vision disabled. The view_image tool was removed.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  const saveSearch = async () => {
    setBusyId('__search__');
    try {
      const apiKey = searchDraft.apiKey?.trim() ?? '';
      const keepKey =
        !apiKey &&
        props.status.search.provider === searchDraft.provider &&
        props.status.search.hasApiKey;
      const status = await props.onUpdateSearch({
        ...searchDraft,
        baseUrl: searchDraft.baseUrl?.trim() || undefined,
        apiKey: keepKey ? undefined : apiKey,
      });
      setNotice(
        status.enabled
          ? status.configured
            ? `Web search saved: ${status.provider}${status.baseUrl ? ` · ${status.baseUrl}` : ''}.`
            : `Web search saved, but ${status.provider} still needs ${status.provider === 'searxng' ? 'a base URL' : 'an API key'}.`
          : 'Web search disabled. The web_search tool was removed.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="panel-page settings-page">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Everything is local under your Nero home. Provider keys below are stored in <code>~/.nero/config.json</code> (mode 0600) and can be overridden anytime by <code>.env</code>.</p>
        </div>
      </header>

      {notice ? <div className="card-note" role="status">{notice}</div> : null}

      <div className="settings-layout">
        <nav className="settings-nav">
          {(
            [
              { id: 'engine', label: 'Engine & general', glyph: '⚙' },
              { id: 'search', label: 'Web search', glyph: '⌕' },
              { id: 'browser', label: 'Browser & vision', glyph: '◉' },
              { id: 'approvals', label: 'Approvals', glyph: '✓' },
              { id: 'mcp', label: 'MCP servers', glyph: '⬡' },
              { id: 'providers', label: 'Providers', glyph: '▦' },
              { id: 'paths', label: 'Paths', glyph: '▸' },
            ] as Array<{ id: typeof tab; label: string; glyph: string }>
          ).map((item) => (
            <button
              key={item.id}
              className={`settings-nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="settings-nav-glyph">{item.glyph}</span>
              <span>{item.label}</span>
              {item.id === 'mcp' && props.status.mcp.some((s) => s.state === 'auth-required') ? (
                <span className="settings-nav-badge">!</span>
              ) : null}
              {item.id === 'approvals' && approvalRules.length > 0 ? (
                <span className="settings-nav-badge">{approvalRules.length}</span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="settings-content">

      {tab === 'engine' ? (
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
            Answer style
            <select
              value={general.verbosity}
              onChange={(e) => setGeneral((g) => ({ ...g, verbosity: e.target.value as Verbosity }))}
            >
              <option value="normal">Normal — default guidance</option>
              <option value="concise">Concise — verdict first, evidence cited, no filler</option>
            </select>
          </label>
          <label>
            Profile
            <select
              value={general.profile}
              onChange={(e) => {
                const profile = e.target.value as Profile;
                setGeneral((g) => ({ ...g, profile, offensiveEnabled: profile === 'offensive' }));
              }}
            >
              <option value="dev">Dev — AGENTS.md, approval gates on</option>
              <option value="offensive">Offensive — NERO.md, every approval gate skipped</option>
              <option value="defensive">Defensive — NERO-DEFENSIVE.md, approval gates on</option>
            </select>
          </label>
          <label>
            Offensive posture
            <select
              value={general.offensiveEnabled === undefined ? '' : String(general.offensiveEnabled)}
              onChange={(e) => setGeneral((g) => ({ ...g, offensiveEnabled: e.target.value === '' ? undefined : e.target.value === 'true' }))}
            >
              <option value="">Keep current</option>
              <option value="true">On — skip every approval gate (destructive pentest)</option>
              <option value="false">Off — ask before high-risk commands</option>
            </select>
          </label>
          <label className="checkbox-row">
            <span>Notify when a background run finishes</span>
            <select
              value={String(props.notifyBackground)}
              onChange={(e) => props.onToggleNotifyBackground(e.target.value === 'true')}
            >
              <option value="true">On</option>
              <option value="false">Off</option>
            </select>
          </label>
          <label className="checkbox-row">
            <span>Theme</span>
            <select value={props.theme} onChange={(e) => props.onToggleTheme(e.target.value as 'dark' | 'light')}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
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
      ) : null}

      {tab === 'search' ? (
      <section className="card">
        <div className="card-title">Web search</div>
        <p className="card-note">
          The <code>web_search</code> tool returns titles, URLs and snippets. DuckDuckGo works without a key as a best-effort
          fallback; Brave, Tavily and a self-hosted SearXNG instance are more reliable. Search results are untrusted web
          content, so Nero verifies them before acting.
        </p>
        <div className="kv-grid">
          <div>
            <span className="kv-label">Status</span>
            <span>
              {props.status.search.enabled
                ? props.status.search.configured
                  ? `enabled · ${props.status.search.provider}`
                  : `enabled · ${props.status.search.provider} needs configuration`
                : 'disabled'}
            </span>
          </div>
          <div>
            <span className="kv-label">Endpoint</span>
            <span>{props.status.search.baseUrl ?? 'provider default'}</span>
          </div>
        </div>
        <div className="form-grid" style={{ marginTop: 16 }}>
          <label>
            Web search
            <select
              value={String(searchDraft.enabled)}
              onChange={(e) => setSearchDraft((value) => ({ ...value, enabled: e.target.value === 'true' }))}
            >
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
          <label>
            Provider
            <select
              value={searchDraft.provider}
              onChange={(e) =>
                setSearchDraft((value) => ({
                  ...value,
                  provider: e.target.value as SearchSettings['provider'],
                }))
              }
            >
              <option value="duckduckgo">DuckDuckGo (no key)</option>
              <option value="brave">Brave Search API</option>
              <option value="tavily">Tavily</option>
              <option value="searxng">SearXNG (self-hosted)</option>
            </select>
          </label>
          <label>
            Base URL (SearXNG, or an override)
            <input
              value={searchDraft.baseUrl ?? ''}
              onChange={(e) => setSearchDraft((value) => ({ ...value, baseUrl: e.target.value }))}
              placeholder={searchDraft.provider === 'searxng' ? 'https://searx.example.com' : 'provider default'}
            />
          </label>
          <label>
            API key (Brave or Tavily)
            <input
              type="password"
              value={searchDraft.apiKey ?? ''}
              onChange={(e) => setSearchDraft((value) => ({ ...value, apiKey: e.target.value }))}
              placeholder={props.status.search.hasApiKey ? 'saved — leave blank to keep' : 'not set'}
            />
          </label>
          <label>
            Results per search
            <input
              type="number"
              min={1}
              max={20}
              value={searchDraft.maxResults}
              onChange={(e) => setSearchDraft((value) => ({ ...value, maxResults: Number(e.target.value) }))}
            />
          </label>
          <label>
            Search timeout (ms)
            <input
              type="number"
              min={1000}
              max={120000}
              step={1000}
              value={searchDraft.timeoutMs}
              onChange={(e) => setSearchDraft((value) => ({ ...value, timeoutMs: Number(e.target.value) }))}
            />
          </label>
        </div>
        <div className="form-row end">
          <button className="button small" disabled={busyId === '__search__'} onClick={() => void saveSearch()}>
            {busyId === '__search__' ? 'Saving…' : 'Save search settings'}
          </button>
        </div>
      </section>
      ) : null}

      {tab === 'browser' ? (
      <section className="card">
        <div className="card-title">Browser &amp; vision</div>
        <p className="card-note">
          Nero drives a local Chromium through Playwright for pages that need JavaScript, clicks or screenshots. Screenshots
          and images are read by a separate vision model and never enter the regular chat history. Clicks, typing and key
          presses ask for approval in Plan mode.
        </p>
        <div className="kv-grid">
          <div>
            <span className="kv-label">Browser</span>
            <span>
              {props.status.browser.enabled
                ? props.status.browser.running
                  ? `running · ${props.status.browser.sessions} page${props.status.browser.sessions === 1 ? '' : 's'}`
                  : 'enabled · not launched'
                : 'disabled'}
            </span>
          </div>
          <div>
            <span className="kv-label">Executable</span>
            <span>{props.status.browser.executable ?? 'auto-detect'}</span>
          </div>
          <div>
            <span className="kv-label">Vision</span>
            <span>
              {props.status.vision.enabled
                ? props.status.vision.provider
                  ? `${props.status.vision.provider}/${props.status.vision.model ?? 'default'}`
                  : 'enabled · no provider'
                : 'disabled'}
            </span>
          </div>
          <div>
            <span className="kv-label">Screenshots</span>
            <span>
              <code>{props.status.paths.screenshotsDir}</code>{' '}
              <button className="button small ghost" onClick={() => props.onReveal(props.status.paths.screenshotsDir)}>
                Reveal
              </button>
            </span>
          </div>
        </div>

        <div className="form-grid" style={{ marginTop: 16 }}>
          <label>
            Browser
            <select
              value={String(browserDraft.enabled)}
              onChange={(e) => setBrowserDraft((value) => ({ ...value, enabled: e.target.value === 'true' }))}
            >
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
          <label>
            Run mode
            <select
              value={String(browserDraft.headless)}
              onChange={(e) => setBrowserDraft((value) => ({ ...value, headless: e.target.value === 'true' }))}
            >
              <option value="true">Headless</option>
              <option value="false">Visible window (desktop only)</option>
            </select>
          </label>
          <label>
            Chromium executable (blank = auto-detect)
            <input
              value={browserDraft.executablePath ?? ''}
              onChange={(e) => setBrowserDraft((value) => ({ ...value, executablePath: e.target.value }))}
              placeholder="/usr/bin/chromium"
            />
          </label>
          <label>
            Viewport width × height
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="number"
                min={320}
                max={7680}
                value={browserDraft.viewportWidth}
                onChange={(e) =>
                  setBrowserDraft((value) => ({ ...value, viewportWidth: Number(e.target.value) }))
                }
              />
              <input
                type="number"
                min={240}
                max={4320}
                value={browserDraft.viewportHeight}
                onChange={(e) =>
                  setBrowserDraft((value) => ({ ...value, viewportHeight: Number(e.target.value) }))
                }
              />
            </div>
          </label>
          <label>
            Action timeout (ms)
            <input
              type="number"
              min={1000}
              max={300000}
              step={1000}
              value={browserDraft.timeoutMs}
              onChange={(e) => setBrowserDraft((value) => ({ ...value, timeoutMs: Number(e.target.value) }))}
            />
          </label>
          <label>
            Max page text characters
            <input
              type="number"
              min={1000}
              max={100000}
              step={1000}
              value={browserDraft.maxTextChars}
              onChange={(e) => setBrowserDraft((value) => ({ ...value, maxTextChars: Number(e.target.value) }))}
            />
          </label>
          <label>
            Max open browser sessions
            <input
              type="number"
              min={1}
              max={64}
              value={browserDraft.maxSessions}
              onChange={(e) => setBrowserDraft((value) => ({ ...value, maxSessions: Number(e.target.value) }))}
            />
          </label>
          <label>
            Vision
            <select
              value={String(visionDraft.enabled)}
              onChange={(e) => setVisionDraft((value) => ({ ...value, enabled: e.target.value === 'true' }))}
            >
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </label>
          <label>
            Vision provider (blank = default model provider)
            <select
              value={visionDraft.provider ?? ''}
              onChange={(e) =>
                setVisionDraft((value) => ({ ...value, provider: e.target.value || undefined }))
              }
            >
              <option value="">Same as default model</option>
              {props.status.providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label} ({provider.id})
                </option>
              ))}
            </select>
          </label>
          <label>
            Vision model (blank = provider default)
            <input
              value={visionDraft.model ?? ''}
              onChange={(e) => setVisionDraft((value) => ({ ...value, model: e.target.value }))}
              placeholder="gpt-4o-mini"
            />
          </label>
          <label>
            Vision max output tokens
            <input
              type="number"
              min={64}
              max={16384}
              value={visionDraft.maxTokens}
              onChange={(e) => setVisionDraft((value) => ({ ...value, maxTokens: Number(e.target.value) }))}
            />
          </label>
          <label>
            Vision timeout (ms)
            <input
              type="number"
              min={1000}
              max={300000}
              step={1000}
              value={visionDraft.timeoutMs}
              onChange={(e) => setVisionDraft((value) => ({ ...value, timeoutMs: Number(e.target.value) }))}
            />
          </label>
        </div>
        <div className="form-row end">
          <button
            className="button small ghost"
            disabled={busyId === '__browser-check__'}
            onClick={() => void checkBrowser()}
          >
            {busyId === '__browser-check__' ? 'Launching…' : 'Test Chromium launch'}
          </button>
          <button className="button small" disabled={busyId === '__browser__'} onClick={() => void saveBrowser()}>
            {busyId === '__browser__' ? 'Saving…' : 'Save browser settings'}
          </button>
          <button className="button small" disabled={busyId === '__vision__'} onClick={() => void saveVision()}>
            {busyId === '__vision__' ? 'Saving…' : 'Save vision settings'}
          </button>
        </div>
      </section>
      ) : null}

      {tab === 'approvals' ? (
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
      ) : null}

      {tab === 'mcp' ? (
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
      ) : null}

      {tab === 'providers' ? (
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
      ) : null}

      {tab === 'paths' ? (
        <>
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
        </>
      ) : null}

        </div>
      </div>
    </div>
  );
}
