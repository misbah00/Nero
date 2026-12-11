import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  EngineStatus,
  McpPromptInfo,
  McpResourceInfo,
  McpResourceTemplateInfo,
  McpServerStatus,
} from '@nero/core';

function stateTag(server: McpServerStatus): string {
  switch (server.state) {
    case 'ready':
      return 'mcp-ready';
    case 'auth-required':
      return 'mcp-auth-required';
    case 'error':
      return 'mcp-error';
    case 'connecting':
      return 'mcp-connecting';
    default:
      return 'mcp-disabled';
  }
}

export function McpView(props: {
  status: EngineStatus;
  onChanged: () => void;
  onUsePrompt: (text: string) => void;
}): React.ReactElement {
  const [resources, setResources] = useState<McpResourceInfo[]>([]);
  const [templates, setTemplates] = useState<McpResourceTemplateInfo[]>([]);
  const [prompts, setPrompts] = useState<McpPromptInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [readResult, setReadResult] = useState<{ resource: McpResourceInfo; text: string } | null>(null);
  const [reading, setReading] = useState('');
  const [selectedPrompt, setSelectedPrompt] = useState<McpPromptInfo | null>(null);
  const [promptArgs, setPromptArgs] = useState<Record<string, string>>({});
  const [usingPrompt, setUsingPrompt] = useState('');
  const [busyServer, setBusyServer] = useState('');

  const signature = props.status.mcp
    .map((server) => `${server.name}:${server.state}:${server.resourceCount}:${server.promptCount}`)
    .join('|');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catalog, promptList] = await Promise.all([
        window.nero.mcpResources(),
        window.nero.mcpPrompts(),
      ]);
      setResources(catalog.resources);
      setTemplates(catalog.templates);
      setPrompts(promptList);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // Reload whenever a server connects, disconnects or changes its catalog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const query = filter.trim().toLowerCase();
  const visibleResources = useMemo(
    () =>
      resources.filter((resource) =>
        !query
          ? true
          : `${resource.server} ${resource.name} ${resource.title ?? ''} ${resource.uri} ${resource.description ?? ''}`
              .toLowerCase()
              .includes(query),
      ),
    [resources, query],
  );
  const visibleTemplates = useMemo(
    () =>
      templates.filter((template) =>
        !query
          ? true
          : `${template.server} ${template.name} ${template.title ?? ''} ${template.uriTemplate} ${template.description ?? ''}`
              .toLowerCase()
              .includes(query),
      ),
    [templates, query],
  );
  const visiblePrompts = useMemo(
    () =>
      prompts.filter((prompt) =>
        !query
          ? true
          : `${prompt.server} ${prompt.name} ${prompt.title ?? ''} ${prompt.description ?? ''}`
              .toLowerCase()
              .includes(query),
      ),
    [prompts, query],
  );

  async function reload(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      await window.nero.reloadMcp();
      props.onChanged();
      await load();
      setNotice('MCP servers reloaded.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }

  async function login(server: McpServerStatus): Promise<void> {
    setBusyServer(server.name);
    setError(null);
    try {
      await window.nero.mcpLogin(server.name);
      props.onChanged();
      await load();
      setNotice(`Authorized “${server.name}”.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyServer('');
    }
  }

  async function logout(server: McpServerStatus): Promise<void> {
    setBusyServer(server.name);
    setError(null);
    try {
      await window.nero.mcpLogout(server.name);
      props.onChanged();
      await load();
      setNotice(`Removed OAuth credentials for “${server.name}”.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyServer('');
    }
  }

  async function read(resource: McpResourceInfo): Promise<void> {
    setReading(resource.uri);
    setError(null);
    try {
      const result = await window.nero.mcpReadResource(resource.server, resource.uri);
      setReadResult({ resource, text: result.text });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setReading('');
    }
  }

  function selectPrompt(prompt: McpPromptInfo): void {
    setSelectedPrompt(prompt);
    setPromptArgs(Object.fromEntries(prompt.arguments.map((argument) => [argument.name, ''])));
    setError(null);
  }

  async function usePrompt(): Promise<void> {
    if (!selectedPrompt) return;
    const missing = selectedPrompt.arguments.filter(
      (argument) => argument.required && !(promptArgs[argument.name] ?? '').trim(),
    );
    if (missing.length > 0) {
      setError(`Fill required prompt arguments: ${missing.map((argument) => argument.name).join(', ')}.`);
      return;
    }
    setUsingPrompt(selectedPrompt.name);
    setError(null);
    try {
      const result = await window.nero.mcpGetPrompt(selectedPrompt.server, selectedPrompt.name, promptArgs);
      props.onUsePrompt(result.text);
      setNotice(`Inserted “${selectedPrompt.name}” into the composer.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setUsingPrompt('');
    }
  }

  return (
    <div className="panel-page">
      <header className="page-head">
        <div>
          <h1>MCP</h1>
          <p>
            Model Context Protocol servers add tools, resources and reusable prompts to Nero. Remote servers can use OAuth;
            tokens are stored locally in <code>~/.nero/mcp-auth.json</code> with owner-only permissions.
          </p>
        </div>
        <div className="head-actions">
          <button className="button" onClick={() => void reload()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Reload servers'}
          </button>
        </div>
      </header>

      {error ? <div className="alert error">{error}</div> : null}
      {notice ? <div className="card-note" role="status">{notice}</div> : null}

      <section className="card">
        <div className="card-title">
          Servers <span className="count">{props.status.mcp.length}</span>
        </div>
        <p className="card-note">
          Add servers with <code>nero mcp add</code> or edit <code>~/.nero/config.json</code>. Read-only tools run directly;
          mutating and destructive tools use the approval flow. If a remote server needs OAuth, use <strong>Login</strong>.
        </p>
        {props.status.mcp.length === 0 ? (
          <div className="empty-note">
            No MCP servers configured. Try{' '}
            <code>nero mcp add filesystem --command npx --arg -y --arg @modelcontextprotocol/server-filesystem --arg .</code>
          </div>
        ) : (
          <ul className="list">
            {props.status.mcp.map((server) => (
              <li key={server.name} className="list-item">
                <span className={`tag ${stateTag(server)}`}>{server.state}</span>
                <div className="list-main">
                  <div>
                    <strong>{server.name}</strong>{' '}
                    <span className="list-meta">
                      {server.transport} · {server.toolCount} tool{server.toolCount === 1 ? '' : 's'} ·{' '}
                      {server.resourceCount} resource{server.resourceCount === 1 ? '' : 's'} · {server.promptCount} prompt
                      {server.promptCount === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="list-meta">
                    {server.auth === 'authorized' ? 'OAuth credentials saved' : ''}
                    {server.auth === 'required' ? 'OAuth authorization required' : ''}
                    {server.auth === 'none' && server.transport !== 'stdio' ? 'No OAuth credentials' : ''}
                  </div>
                  {server.error ? <div className="list-meta danger-text">{server.error}</div> : null}
                </div>
                <div className="list-actions">
                  {server.transport !== 'stdio' &&
                  (server.state === 'auth-required' || server.state === 'error') ? (
                    <button
                      className="button small primary"
                      disabled={busyServer === server.name}
                      onClick={() => void login(server)}
                    >
                      {busyServer === server.name ? 'Waiting…' : 'Login'}
                    </button>
                  ) : null}
                  {server.auth === 'authorized' ? (
                    <button
                      className="button small ghost"
                      disabled={busyServer === server.name}
                      onClick={() => void logout(server)}
                    >
                      Logout
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="card-title">
          Resources <span className="count">{resources.length + templates.length}</span>
        </div>
        <p className="card-note">
          Resources are read-only context exposed by MCP servers. Nero can also discover them with the{' '}
          <code>mcp_list_resources</code> and <code>mcp_read_resource</code> tools.
        </p>
        <input
          className="mcp-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter resources and prompts…"
        />
        {visibleResources.length === 0 && visibleTemplates.length === 0 ? (
          <div className="empty-note">{loading ? 'Loading resources…' : 'No resources available.'}</div>
        ) : (
          <ul className="list">
            {visibleResources.map((resource) => (
              <li key={`${resource.server}:${resource.uri}`} className="list-item">
                <span className="tag">{resource.server}</span>
                <div className="list-main">
                  <div>{resource.title ?? resource.name}</div>
                  <div className="list-meta">{resource.uri}</div>
                  <div className="list-meta">
                    {[resource.mimeType, resource.description].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <button className="button small ghost" disabled={reading === resource.uri} onClick={() => void read(resource)}>
                  {reading === resource.uri ? 'Reading…' : 'Read'}
                </button>
              </li>
            ))}
            {visibleTemplates.map((template) => (
              <li key={`${template.server}:${template.uriTemplate}`} className="list-item">
                <span className="tag">template</span>
                <div className="list-main">
                  <div>{template.title ?? template.name}</div>
                  <div className="list-meta">{template.uriTemplate}</div>
                  <div className="list-meta">
                    {[template.server, template.mimeType, template.description].filter(Boolean).join(' · ')}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {readResult ? (
          <div className="mcp-readout">
            <div className="card-title">
              {readResult.resource.title ?? readResult.resource.name}
              <button className="button small ghost" onClick={() => setReadResult(null)}>
                Close
              </button>
            </div>
            <pre>{readResult.text}</pre>
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="card-title">
          Prompts <span className="count">{prompts.length}</span>
        </div>
        <p className="card-note">
          Prompt templates are reusable instructions published by an MCP server. Insert one into the composer, fill any
          placeholders, and send it when you are ready.
        </p>
        {visiblePrompts.length === 0 ? (
          <div className="empty-note">{loading ? 'Loading prompts…' : 'No prompts available.'}</div>
        ) : (
          <ul className="list">
            {visiblePrompts.map((prompt) => {
              const args = prompt.arguments
                .map((argument) => `${argument.name}${argument.required ? '*' : ''}`)
                .join(', ');
              return (
                <li key={`${prompt.server}:${prompt.name}`} className="list-item">
                  <span className="tag">{prompt.server}</span>
                  <div className="list-main">
                    <div>
                      <strong>{prompt.name}</strong>
                      {prompt.title ? <span className="list-meta"> · {prompt.title}</span> : null}
                    </div>
                    {prompt.description ? <div className="list-meta">{prompt.description}</div> : null}
                    {args ? <div className="list-meta">Arguments: {args}</div> : null}
                  </div>
                  <button className="button small ghost" onClick={() => selectPrompt(prompt)}>
                    Use
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {selectedPrompt ? (
          <div className="mcp-prompt-editor">
            <div className="card-title">
              {selectedPrompt.server} / {selectedPrompt.name}
              <button className="button small ghost" onClick={() => setSelectedPrompt(null)}>
                Cancel
              </button>
            </div>
            {selectedPrompt.arguments.length === 0 ? (
              <p className="card-note">This prompt takes no arguments.</p>
            ) : (
              <div className="form-grid">
                {selectedPrompt.arguments.map((argument) => (
                  <label key={argument.name}>
                    {argument.name}
                    {argument.required ? '' : ' (optional)'}
                    <input
                      value={promptArgs[argument.name] ?? ''}
                      onChange={(event) =>
                        setPromptArgs((current) => ({ ...current, [argument.name]: event.target.value }))
                      }
                      placeholder={argument.description ?? ''}
                    />
                  </label>
                ))}
              </div>
            )}
            <div className="form-row end">
              <button
                className="button primary"
                disabled={usingPrompt === selectedPrompt.name}
                onClick={() => void usePrompt()}
              >
                {usingPrompt === selectedPrompt.name ? 'Rendering…' : 'Insert into composer'}
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
