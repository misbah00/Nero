import type { NeroConfig } from '../types.js';
import { ProviderError, ToolError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import {
  asArray,
  asRecord,
  asString,
  clampTemperature,
  fetchProviderResponse,
  joinUrl,
  trimBaseUrl,
} from '../providers/util.js';

export interface VisionServiceOptions {
  config: NeroConfig;
  logger?: Logger;
}

export interface VisionRequest {
  /** Base64-encoded image bytes. */
  data: string;
  mimeType: string;
  prompt: string;
  signal?: AbortSignal;
}

export interface VisionProviderInfo {
  provider: string;
  model: string;
  baseUrl: string;
}

export const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  return asArray(content)
    .map((part) => {
      const record = asRecord(part);
      return asString(record.text) ?? '';
    })
    .join('');
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Sends an image to a separately configured vision model and returns its text
 * answer. Keeping vision out of the primary chat path means a text-only agent
 * can still inspect screenshots and images through an inexpensive multimodal
 * model, and no base64 payloads end up in conversation history.
 */
export class VisionService {
  constructor(private readonly options: VisionServiceOptions) {}

  isEnabled(): boolean {
    return this.options.config.vision.enabled;
  }

  providerInfo(): VisionProviderInfo | undefined {
    if (!this.options.config.vision.enabled) return undefined;
    try {
      return this.resolve();
    } catch {
      return undefined;
    }
  }

  async describe(request: VisionRequest): Promise<string> {
    if (!this.options.config.vision.enabled) {
      throw new ToolError('Vision is disabled. Set vision.enabled to true in ~/.nero/config.json.');
    }
    if (!request.data) throw new ToolError('No image data supplied.');
    if (request.mimeType !== 'image/png' && request.mimeType !== 'image/jpeg' && request.mimeType !== 'image/webp' && request.mimeType !== 'image/gif') {
      throw new ToolError(`Unsupported image type ${request.mimeType}. Use PNG, JPEG, WebP or GIF.`);
    }

    const info = this.resolve();
    const settings = this.options.config.providers[info.provider] ?? {};
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(settings.headers ?? {}),
    };
    const signal = withTimeout(request.signal, this.options.config.vision.timeoutMs);
    const maxTokens = this.options.config.vision.maxTokens;
    const isOpenAIReasoning = /^(o[1-9]|gpt-5)/i.test(info.model);
    let url: string;
    let body: Record<string, unknown>;

    if (info.provider === 'anthropic') {
      if (settings.apiKey) headers['x-api-key'] = settings.apiKey;
      headers['anthropic-version'] = headers['anthropic-version'] ?? '2023-06-01';
      const base = trimBaseUrl(info.baseUrl);
      url = /\/v1$/i.test(base) ? `${base}/messages` : `${base}/v1/messages`;
      body = {
        model: info.model,
        max_tokens: maxTokens,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: request.mimeType, data: request.data },
              },
              { type: 'text', text: request.prompt },
            ],
          },
        ],
      };
    } else if (info.provider === 'google') {
      if (settings.apiKey) headers['x-goog-api-key'] = settings.apiKey;
      const base = trimBaseUrl(info.baseUrl);
      url = `${base}/models/${encodeURIComponent(info.model.replace(/^models\//, ''))}:generateContent`;
      body = {
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: request.mimeType, data: request.data } },
              { text: request.prompt },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0 },
      };
    } else {
      if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
      url = joinUrl(info.baseUrl, 'chat/completions');
      body = {
        model: info.model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: request.prompt },
              {
                type: 'image_url',
                image_url: { url: `data:${request.mimeType};base64,${request.data}` },
              },
            ],
          },
        ],
      };
      if (isOpenAIReasoning) body.max_completion_tokens = maxTokens;
      else {
        body.max_tokens = maxTokens;
        const temperature = clampTemperature(0);
        if (temperature !== undefined) body.temperature = temperature;
      }
    }

    this.options.logger?.debug('Vision request', {
      provider: info.provider,
      model: info.model,
      mimeType: request.mimeType,
    });
    const response = await fetchProviderResponse(info.provider, url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
    const json = asRecord(await response.json());

    let text = '';
    if (info.provider === 'anthropic') {
      text = asArray(json.content)
        .map((block) => asString(asRecord(block).text) ?? '')
        .join('')
        .trim();
    } else if (info.provider === 'google') {
      const candidate = asRecord(asArray(json.candidates)[0]);
      const content = asRecord(candidate.content);
      text = asArray(content.parts)
        .map((part) => asString(asRecord(part).text) ?? '')
        .join('')
        .trim();
    } else {
      const choice = asRecord(asArray(json.choices)[0]);
      const message = asRecord(choice.message);
      text = contentText(message.content).trim();
      if (!text) {
        const refusal = asString(message.refusal);
        if (refusal) throw new ProviderError(`Vision model refused: ${refusal}`, undefined, info.provider);
      }
    }

    if (!text) {
      throw new ProviderError(
        `Vision model ${info.provider}/${info.model} returned no text.`,
        undefined,
        info.provider,
      );
    }
    return text;
  }

  private resolve(): VisionProviderInfo {
    const [defaultProvider, ...defaultModelParts] = this.options.config.defaultModel.split('/');
    const provider = this.options.config.vision.provider?.trim() || defaultProvider || 'openai';
    const settings = this.options.config.providers[provider];
    if (!settings?.baseUrl) {
      throw new ToolError(
        `No baseUrl configured for vision provider "${provider}". Set providers.${provider}.baseUrl or vision.provider in ~/.nero/config.json.`,
      );
    }
    const defaultModel = defaultModelParts.join('/');
    const model =
      this.options.config.vision.model?.trim() ||
      settings.model?.trim() ||
      defaultModel ||
      'gpt-4o-mini';
    return { provider, model, baseUrl: settings.baseUrl };
  }
}
