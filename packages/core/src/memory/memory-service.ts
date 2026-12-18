import type { MemoryEntry, MemoryKind, MemorySettings, ProfileScope } from '../types.js';
import type { MemoryStore } from '../storage/memories.js';
import type { Logger } from '../util/logger.js';

export type Embedder = (texts: string[], signal?: AbortSignal) => Promise<number[][]>;

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const av = a[index] ?? 0;
    const bv = b[index] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface RememberInput {
  content: string;
  kind?: MemoryKind;
  tags?: string[];
  sourceSession?: string;
  importance?: number;
  embed?: boolean;
  /** Profile scope; defaults to the active profile. */
  profile?: ProfileScope;
}

export class MemoryService {
  private embedder?: Embedder;
  /** Active profile scope. Reads see this profile plus the shared pool. */
  private profile: ProfileScope = 'shared';

  constructor(
    readonly store: MemoryStore,
    private readonly settings: MemorySettings,
    private readonly logger: Logger,
    embedder?: Embedder,
  ) {
    this.embedder = embedder;
  }

  setEmbedder(embedder: Embedder | undefined): void {
    this.embedder = embedder;
  }

  /** Switch the active profile scope; new memories are stamped with it. */
  setProfile(profile: ProfileScope): void {
    this.profile = profile;
  }

  get activeProfile(): ProfileScope {
    return this.profile;
  }

  get enabled(): boolean {
    return this.settings.enabled;
  }

  async remember(input: RememberInput): Promise<MemoryEntry> {
    const content = input.content.trim();
    if (!content) throw new Error('Cannot remember an empty memory.');
    const entry = this.store.insert({
      content,
      kind: input.kind ?? 'fact',
      tags: input.tags,
      sourceSession: input.sourceSession,
      profile: input.profile ?? this.profile,
      importance: input.importance ?? (input.kind === 'preference' ? 0.75 : 0.55),
    });

    if (this.settings.enabled && input.embed !== false && this.embedder) {
      try {
        const [embedding] = await this.embedder([content]);
        if (embedding?.length) this.store.setEmbedding(entry.id, embedding);
      } catch (error) {
        this.logger.debug('Memory embedding failed; keyword retrieval remains available', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return entry;
  }

  async search(
    query: string,
    limit = this.settings.maxInjected,
    profile?: ProfileScope,
  ): Promise<MemoryEntry[]> {
    if (!this.settings.enabled) return [];
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];
    const scope = profile ?? this.profile;

    const keyword = this.store.searchKeyword(cleanQuery, Math.max(limit * 4, 12), scope);
    const scores = new Map<string, number>();
    const entries = new Map<string, MemoryEntry>();

    const maxKeyword = Math.max(0, ...keyword.map((entry) => entry.score ?? 0));
    for (const entry of keyword) {
      entries.set(entry.id, entry);
      const normalized = maxKeyword > 0 ? (entry.score ?? 0) / maxKeyword : 0.5;
      scores.set(entry.id, (scores.get(entry.id) ?? 0) + normalized * 0.6);
    }

    if (this.embedder) {
      try {
        const [queryEmbedding] = await this.embedder([cleanQuery]);
        if (queryEmbedding?.length) {
          const semantic = this.store
            .withEmbeddings(2000, scope)
            .map(({ entry, embedding }) => ({
              entry,
              similarity: cosineSimilarity(queryEmbedding, embedding),
            }))
            .filter(({ similarity }) => similarity >= 0.25)
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, Math.max(limit * 4, 12));

          for (const { entry, similarity } of semantic) {
            entries.set(entry.id, entries.get(entry.id) ?? entry);
            scores.set(entry.id, (scores.get(entry.id) ?? 0) + similarity * 0.9);
          }
        }
      } catch (error) {
        this.logger.debug('Semantic memory search failed; using keyword results', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const ranked = [...scores.entries()]
      .map(([id, score]) => ({ entry: entries.get(id), score }))
      .filter((row): row is { entry: MemoryEntry; score: number } => Boolean(row.entry))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(limit, 1))
      .map(({ entry, score }) => ({ ...entry, score }));

    this.store.markUsed(ranked.map((entry) => entry.id));
    return ranked;
  }

  list(options: { kind?: MemoryKind; limit?: number; profile?: ProfileScope } = {}): MemoryEntry[] {
    return this.store.list({ ...options, profile: options.profile ?? this.profile });
  }

  count(profile?: ProfileScope): number {
    return this.store.count(profile ?? this.profile);
  }

  async update(id: string, patch: { content?: string; tags?: string[] }): Promise<MemoryEntry> {
    const entry = this.store.update(id, patch);
    if (!entry) throw new Error(`Memory not found: ${id}`);
    if (patch.content !== undefined && this.settings.enabled && this.embedder) {
      try {
        const [embedding] = await this.embedder([entry.content]);
        if (embedding?.length) this.store.setEmbedding(entry.id, embedding);
      } catch (error) {
        this.logger.debug('Memory re-embedding failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return entry;
  }

  async getTags(): Promise<string[]> {
    return this.store.getTags(this.profile);
  }

  /** Move a memory into another profile scope (or back to `shared`). */
  setProfileScope(id: string, profile: ProfileScope): MemoryEntry | undefined {
    return this.store.setProfile(id, profile);
  }

  delete(id: string): boolean {
    return this.store.delete(id);
  }

  async contextFor(query: string, maxChars = 3200): Promise<string> {
    if (!this.settings.enabled || this.settings.maxInjected === 0) return '';
    const entries = await this.search(query, this.settings.maxInjected);
    if (entries.length === 0) return '';
    const lines: string[] = ['## Relevant long-term memory', ''];
    for (const entry of entries) {
      const tags = entry.tags.length ? ` (${entry.tags.join(', ')})` : '';
      const line = `- [${entry.kind}] ${entry.content}${tags}`;
      if (lines.join('\n').length + line.length > maxChars) break;
      lines.push(line);
    }
    return lines.length > 2 ? lines.join('\n') : '';
  }
}
