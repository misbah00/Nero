import type { LLMProvider, ModelSelection, NeroConfig } from '../types.js';
import { ConfigError } from '../util/errors.js';
import { DEFAULT_MODELS, LOCAL_PROVIDERS, isProviderConfigured } from '../config/index.js';
import { AnthropicProvider } from './anthropic.js';
import { GoogleProvider } from './google.js';
import { OpenAIProvider } from './openai.js';
import { trimBaseUrl } from './util.js';

export * from './anthropic.js';
export * from './google.js';
export * from './openai.js';
export * from './catalog.js';
export * from './collect.js';
export * from './util.js';

export function parseModelSelection(config: NeroConfig, raw?: string): ModelSelection {
  const value = (raw ?? config.defaultModel).trim();
  if (!value) {
    const fallback = config.defaultModel;
    const slash = fallback.indexOf('/');
    return slash > 0
      ? { provider: fallback.slice(0, slash), model: fallback.slice(slash + 1) }
      : { provider: 'openai', model: fallback };
  }

  const slash = value.indexOf('/');
  if (slash > 0) {
    return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
  }

  if (config.providers[value]) {
    return {
      provider: value,
      model: config.providers[value]?.model ?? DEFAULT_MODELS[value] ?? value,
    };
  }

  const defaultProvider = config.defaultModel.includes('/')
    ? config.defaultModel.split('/')[0] ?? 'openai'
    : 'openai';
  return { provider: defaultProvider, model: value };
}

export function formatModelSelection(selection: ModelSelection): string {
  return `${selection.provider}/${selection.model}`;
}

export function providerKeyEnv(providerId: string): string {
  const mapping: Record<string, string> = {
    openai: 'OPENAI_API_KEY',
    anthropic: 'ANTHROPIC_API_KEY',
    google: 'GOOGLE_API_KEY',
    openrouter: 'OPENROUTER_API_KEY',
    opencode: 'OPENCODE_API_KEY',
    custom: 'CUSTOM_API_KEY',
  };
  return mapping[providerId] ?? `${providerId.toUpperCase()}_API_KEY`;
}

function providerSettings(config: NeroConfig, providerId: string) {
  const settings = config.providers[providerId];
  if (!settings) {
    throw new ConfigError(
      `Unknown provider "${providerId}". Add it to ~/.nero/config.json with a baseUrl (OpenAI-compatible).`,
    );
  }
  if (!settings.baseUrl) {
    throw new ConfigError(`Provider "${providerId}" has no baseUrl configured.`);
  }
  if (!LOCAL_PROVIDERS.has(providerId) && providerId !== 'openai' && providerId !== 'anthropic' && providerId !== 'google') {
    if (!settings.baseUrl) {
      throw new ConfigError(
        `Provider "${providerId}" needs an OpenAI-compatible baseUrl (Ollama, LM Studio, or a custom endpoint).`,
      );
    }
  }
  if (!isProviderConfigured(config, providerId)) {
    throw new ConfigError(
      `Provider "${providerId}" is not configured. Set ${providerKeyEnv(providerId)} in .env or add apiKey in ~/.nero/config.json.`,
    );
  }
  return settings;
}

export function createProvider(config: NeroConfig, selection: ModelSelection): LLMProvider {
  const settings = providerSettings(config, selection.provider);
  const baseUrl = trimBaseUrl(settings.baseUrl ?? '');
  const apiKey = settings.apiKey?.trim();
  const model = selection.model.trim();

  if (!model) throw new ConfigError('Model name cannot be empty.');

  if (selection.provider === 'anthropic') {
    if (!apiKey) {
      throw new ConfigError('Anthropic requires ANTHROPIC_API_KEY.');
    }
    return new AnthropicProvider({
      model,
      baseUrl,
      apiKey,
      headers: settings.headers,
    });
  }

  if (selection.provider === 'google' || selection.provider === 'gemini') {
    if (!apiKey) {
      throw new ConfigError('Google Gemini requires GOOGLE_API_KEY (or GEMINI_API_KEY).');
    }
    return new GoogleProvider({
      model,
      baseUrl,
      apiKey,
      headers: settings.headers,
    });
  }

  if (!LOCAL_PROVIDERS.has(selection.provider) && !apiKey) {
    throw new ConfigError(
      `Provider "${selection.provider}" requires ${providerKeyEnv(selection.provider)}. For a local model, use ollama/<model> or lmstudio/<model>.`,
    );
  }

  return new OpenAIProvider({
    id: selection.provider,
    model,
    baseUrl,
    apiKey,
    headers: settings.headers,
  });
}

/**
 * Create an embedder for memory retrieval. Uses the configured embedding provider
 * and falls back to no embeddings (keyword-only memory) when unsupported.
 */
export function createEmbeddingProvider(
  config: NeroConfig,
  selection: ModelSelection,
): LLMProvider | undefined {
  if (!config.memory.enabled) return undefined;
  const providerId = config.memory.embeddingProvider || selection.provider;
  if (['anthropic', 'google', 'openrouter'].includes(providerId)) return undefined;
  if (!isProviderConfigured(config, providerId)) return undefined;

  const settings = config.providers[providerId];
  if (!settings?.baseUrl) return undefined;

  const model =
    config.memory.embeddingModel ||
    (providerId === 'openai' ? 'text-embedding-3-small' : 'nomic-embed-text');

  if (!LOCAL_PROVIDERS.has(providerId) && !settings.apiKey) return undefined;

  return new OpenAIProvider({
    id: providerId,
    model,
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    headers: settings.headers,
  });
}

export function providerLabel(selection: ModelSelection): string {
  return `${selection.provider}/${selection.model}`;
}
