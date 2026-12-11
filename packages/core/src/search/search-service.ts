import type { NeroConfig, SearchProvider, SearchSettings, SearchStatus } from '../types.js';
import type { Logger } from '../util/logger.js';
import { ProviderError, ToolError } from '../util/errors.js';
import { asArray, asRecord, asString, fetchProviderResponse, trimBaseUrl } from '../providers/util.js';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchServiceOptions {
  config: NeroConfig;
  logger?: Logger;
}

const DEFAULT_BASE_URLS: Record<Exclude<SearchProvider, 'searxng'>, string> = {
  duckduckgo: 'https://html.duckduckgo.com',
  brave: 'https://api.search.brave.com/res/v1',
  tavily: 'https://api.tavily.com',
};

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function textFromHtml(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value: unknown, max = 600): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function duckDuckGoUrl(raw: string): string | undefined {
  let href = decodeEntities(raw).trim();
  if (!href) return undefined;
  if (href.startsWith('//')) href = `https:${href}`;
  try {
    const url = new URL(href, 'https://duckduckgo.com');
    const redirect = url.searchParams.get('uddg');
    if (redirect) return redirect;
    if (url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com')) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function parseDuckDuckGo(html: string, limit: number): SearchResult[] {
  const results: SearchResult[] = [];
  const anchor = /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const matches: Array<{ url: string; title: string; end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = anchor.exec(html)) !== null) {
    const url = duckDuckGoUrl(match[1] ?? '');
    if (!url) continue;
    matches.push({ url, title: textFromHtml(match[2] ?? ''), end: anchor.lastIndex });
  }
  for (let index = 0; index < matches.length && results.length < limit; index += 1) {
    const current = matches[index]!;
    const next = matches[index + 1];
    const slice = html.slice(current.end, next?.end ?? current.end + 6_000);
    const snippetMatch =
      /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(slice) ??
      /<div\b[^>]*result__snippet[^>]*>([\s\S]*?)<\/div>/i.exec(slice);
    results.push({
      title: current.title || current.url,
      url: current.url,
      snippet: snippetMatch ? textFromHtml(snippetMatch[1] ?? '') : '',
    });
  }
  return results;
}

function parseBrave(json: Record<string, unknown>, limit: number): SearchResult[] {
  const web = asRecord(json.web);
  return asArray(web.results)
    .slice(0, limit)
    .map((entry) => {
      const result = asRecord(entry);
      return {
        title: cleanText(result.title) || cleanText(result.url),
        url: cleanText(result.url, 2_000),
        snippet: cleanText(result.description),
      };
    })
    .filter((result) => Boolean(result.url));
}

function parseTavily(json: Record<string, unknown>, limit: number): SearchResult[] {
  return asArray(json.results)
    .slice(0, limit)
    .map((entry) => {
      const result = asRecord(entry);
      return {
        title: cleanText(result.title) || cleanText(result.url),
        url: cleanText(result.url, 2_000),
        snippet: cleanText(result.content),
      };
    })
    .filter((result) => Boolean(result.url));
}

function parseSearxng(json: Record<string, unknown>, limit: number): SearchResult[] {
  return asArray(json.results)
    .slice(0, limit)
    .map((entry) => {
      const result = asRecord(entry);
      return {
        title: cleanText(result.title) || cleanText(result.url),
        url: cleanText(result.url, 2_000),
        snippet: cleanText(result.content),
      };
    })
    .filter((result) => Boolean(result.url));
}

/**
 * Small, dependency-free web search facade. DuckDuckGo works without a key as
 * a best-effort fallback; Brave, Tavily and SearXNG are the reliable options.
 */
export class SearchService {
  constructor(private readonly options: SearchServiceOptions) {}

  settings(): SearchSettings {
    return this.options.config.search;
  }

  isEnabled(): boolean {
    return this.options.config.search.enabled;
  }

  resolveBaseUrl(): string | undefined {
    const settings = this.options.config.search;
    if (settings.baseUrl?.trim()) return trimBaseUrl(settings.baseUrl.trim());
    return settings.provider === 'searxng' ? undefined : DEFAULT_BASE_URLS[settings.provider];
  }

  configured(): boolean {
    const settings = this.options.config.search;
    switch (settings.provider) {
      case 'duckduckgo':
        return true;
      case 'searxng':
        return Boolean(this.resolveBaseUrl());
      case 'brave':
      case 'tavily':
        return Boolean(settings.apiKey?.trim());
      default:
        return false;
    }
  }

  status(): SearchStatus {
    return {
      enabled: this.settings().enabled,
      provider: this.settings().provider,
      configured: this.configured(),
      hasApiKey: Boolean(this.settings().apiKey?.trim()),
      baseUrl: this.resolveBaseUrl(),
    };
  }

  async search(query: string, options: { maxResults?: number; signal?: AbortSignal } = {}): Promise<SearchResult[]> {
    const settings = this.settings();
    if (!settings.enabled) {
      throw new ToolError('Web search is disabled. Set search.enabled to true in ~/.nero/config.json.');
    }
    const needle = query.trim();
    if (!needle) throw new ToolError('Search query cannot be empty.');
    if (!this.configured()) {
      throw new ToolError(
        settings.provider === 'searxng'
          ? 'SearXNG needs search.baseUrl (for example https://searx.example.com).'
          : `${settings.provider} needs search.apiKey. Set it in settings or use NERO_SEARCH_API_KEY.`,
      );
    }
    const baseUrl = this.resolveBaseUrl();
    if (!baseUrl) throw new ToolError('Web search base URL is not configured.');

    const limit = Math.min(Math.max(Math.round(options.maxResults ?? settings.maxResults), 1), 20);
    const signal = withTimeout(options.signal, settings.timeoutMs);
    this.options.logger?.debug('Web search', { provider: settings.provider, query: needle, limit });

    try {
      switch (settings.provider) {
        case 'duckduckgo': {
          const url = new URL(`${baseUrl}/html/`);
          url.searchParams.set('q', needle);
          url.searchParams.set('kl', 'wt-wt');
          const response = await fetchProviderResponse('duckduckgo', url.toString(), {
            headers: {
              'User-Agent': BROWSER_USER_AGENT,
              Accept: 'text/html,application/xhtml+xml',
            },
            signal,
          });
          const html = await response.text();
          const results = parseDuckDuckGo(html, limit);
          if (
            results.length === 0 &&
            (response.status === 202 || /anomaly-modal|challenge-form|not a robot/i.test(html))
          ) {
            throw new ToolError(
              'DuckDuckGo refused the search (rate limit or bot protection). Configure Brave, Tavily or a SearXNG instance for reliable web search.',
            );
          }
          return results;
        }
        case 'brave': {
          const url = new URL(`${baseUrl}/web/search`);
          url.searchParams.set('q', needle);
          url.searchParams.set('count', String(limit));
          url.searchParams.set('text_decorations', 'false');
          const response = await fetchProviderResponse('brave', url.toString(), {
            headers: {
              Accept: 'application/json',
              'X-Subscription-Token': settings.apiKey!.trim(),
            },
            signal,
          });
          return parseBrave(asRecord(await response.json()), limit);
        }
        case 'tavily': {
          const response = await fetchProviderResponse('tavily', `${baseUrl}/search`, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              Authorization: `Bearer ${settings.apiKey!.trim()}`,
            },
            body: JSON.stringify({
              query: needle,
              max_results: limit,
              search_depth: 'basic',
              include_answer: false,
            }),
            signal,
          });
          return parseTavily(asRecord(await response.json()), limit);
        }
        case 'searxng': {
          const url = new URL(`${baseUrl}/search`);
          url.searchParams.set('q', needle);
          url.searchParams.set('format', 'json');
          url.searchParams.set('language', 'all');
          url.searchParams.set('safesearch', '0');
          const response = await fetchProviderResponse('searxng', url.toString(), {
            headers: { Accept: 'application/json' },
            signal,
          });
          return parseSearxng(asRecord(await response.json()), limit);
        }
        default:
          throw new ToolError(`Unsupported search provider: ${settings.provider satisfies never}`);
      }
    } catch (error) {
      if (error instanceof ToolError || error instanceof ProviderError) throw error;
      throw new ToolError(
        `Web search failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
