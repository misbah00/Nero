import React from 'react';
import type { AgentUsage, Mode } from '@nero/core';
import type { ProviderList } from '../../shared/ipc';

export function Topbar(props: {
  title: string;
  workspace: string;
  mode: Mode;
  onMode: (mode: Mode) => void;
  model: string;
  providers: ProviderList;
  onModel: (model: string) => void;
  busy: boolean;
  usage: AgentUsage | null;
  onOpenSettings: () => void;
  onSearch: () => void;
}): React.ReactElement {
  const currentProvider = props.model.includes('/') ? props.model.slice(0, props.model.indexOf('/')) : '';
  const searchShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';
  const known = props.providers.providers.some((provider) =>
    [...provider.suggestedModels.map((model) => `${provider.id}/${model}`), provider.model ? `${provider.id}/${provider.model}` : ''].includes(
      props.model,
    ),
  );

  return (
    <header className="topbar">
      <div className="topbar-title">
        <div className="title">{props.title}</div>
        <div className="workspace" title={props.workspace}>
          {props.workspace}
        </div>
      </div>

      <div className="topbar-controls">
        <button className="topbar-search" onClick={props.onSearch} title="Search sessions, memories, skills and commands">
          <span className="topbar-search-glyph">⌕</span>
          <span className="topbar-search-label">Search</span>
          <kbd>{searchShortcut}</kbd>
        </button>

        <div className="mode-switch" role="group" aria-label="Mode">
          <button
            className={props.mode === 'build' ? 'active build' : ''}
            onClick={() => props.onMode('build')}
            title="Build mode: full autonomy"
          >
            Build
          </button>
          <button
            className={props.mode === 'plan' ? 'active plan' : ''}
            onClick={() => props.onMode('plan')}
            title="Plan mode: read-only, asks before writes"
          >
            Plan
          </button>
        </div>

        <select
          className="model-select"
          value={props.model}
          onChange={(event) => props.onModel(event.target.value)}
          disabled={props.busy}
          title="Provider and model"
        >
          {!known && currentProvider ? <option value={props.model}>{props.model}</option> : null}
          {props.providers.providers.map((provider) => (
            <optgroup key={provider.id} label={`${provider.label}${provider.configured ? '' : ' (not configured)'}`}>
              {provider.suggestedModels.map((model) => {
                const value = `${provider.id}/${model}`;
                return (
                  <option key={value} value={value}>
                    {model}
                  </option>
                );
              })}
            </optgroup>
          ))}
        </select>

        {props.usage ? (
          <div className="usage" title="Last run token usage">
            {props.usage.totalTokens.toLocaleString()} tok · {props.usage.steps} step{props.usage.steps === 1 ? '' : 's'}
          </div>
        ) : null}

        <button className="icon-button" title="Settings" onClick={props.onOpenSettings}>
          ⚙
        </button>
      </div>
    </header>
  );
}
