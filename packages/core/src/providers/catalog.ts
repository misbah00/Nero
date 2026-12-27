export interface CatalogProvider {
  id: string;
  label: string;
  requiresApiKey: boolean;
  local: boolean;
  description: string;
  models: string[];
}

export const PROVIDER_CATALOG: CatalogProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    requiresApiKey: true,
    local: false,
    description: 'GPT models and o-series reasoning models.',
    models: ['gpt-5', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    requiresApiKey: true,
    local: false,
    description: 'Claude models, strong at coding and long context.',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5', 'claude-3-7-sonnet-latest'],
  },
  {
    id: 'google',
    label: 'Google Gemini',
    requiresApiKey: true,
    local: false,
    description: 'Gemini models via the Generative Language API.',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    requiresApiKey: true,
    local: false,
    description: 'One key for hundreds of hosted models.',
    models: [
      'anthropic/claude-sonnet-4.5',
      'openai/gpt-5',
      'google/gemini-2.5-pro',
      'deepseek/deepseek-chat',
      'qwen/qwen3-coder',
    ],
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    requiresApiKey: true,
    local: false,
    description: 'OpenCode Zen gateway. Free-tier models are listed; paid models need account balance.',
    models: [
      'big-pickle',
      'mimo-v2.6-flash-free',
      'deepseek-v4.1-flash-free',
      'iceman-free',
      'nemotron-3.5-super-vl-free',
      'nemotron-3.5-lightning-free',
      'hy4-flash-free',
      'flint-v1.1-free',
      'subq-savant-1.4-free',
      'muse-ember-1.1-free',
      'jev-1.13-free',
    ],
  },
  {
    id: '9router',
    label: '9Router',
    requiresApiKey: true,
    local: false,
    description: 'Smart routing and failover across providers.',
    models: ['auto', 'kr/claude-sonnet-4.5', 'cc/claude-opus-4-7', 'oc/gpt-4o'],
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    requiresApiKey: false,
    local: true,
    description: 'Local models through Ollama’s OpenAI-compatible endpoint.',
    models: ['qwen2.5-coder:7b', 'qwen2.5-coder:14b', 'deepseek-coder-v2', 'llama3.3', 'devstral'],
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    requiresApiKey: false,
    local: true,
    description: 'Local models served by LM Studio.',
    models: ['local-model'],
  },
];

export function catalogFor(providerId: string): CatalogProvider | undefined {
  return PROVIDER_CATALOG.find((provider) => provider.id === providerId);
}

export function suggestedModels(providerId: string): string[] {
  return catalogFor(providerId)?.models ?? [];
}

export function allModelSelections(): string[] {
  return PROVIDER_CATALOG.flatMap((provider) => provider.models.map((model) => `${provider.id}/${model}`));
}
