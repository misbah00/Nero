import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import type { ProfileScope, Skill, SkillSettings } from '../types.js';
import { normalizeScope } from '../storage/memories.js';
import type { SkillStore } from '../storage/skills.js';
import type { Embedder } from '../memory/memory-service.js';
import { newSkillId } from '../util/ids.js';
import type { Logger } from '../util/logger.js';
import { truncate } from '../util/text.js';

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'skill'
  );
}

function renderSkillFile(skill: {
  name: string;
  description: string;
  tags: string[];
  source: string;
  createdAt: string;
  updatedAt: string;
  content: string;
}): string {
  const frontmatter = [
    '---',
    `name: ${JSON.stringify(skill.name)}`,
    `description: ${JSON.stringify(skill.description)}`,
    `tags: ${JSON.stringify(skill.tags)}`,
    `source: ${JSON.stringify(skill.source)}`,
    `created: ${JSON.stringify(skill.createdAt)}`,
    `updated: ${JSON.stringify(skill.updatedAt)}`,
    '---',
    '',
  ].join('\n');
  return `${frontmatter}${skill.content.trim()}\n`;
}

interface CreateSkillInput {
  name: string;
  description: string;
  content: string;
  tags?: string[];
  source?: Skill['source'];
  origin?: string;
  enabled?: boolean;
  overwrite?: boolean;
  /** Profile scope; defaults to the active profile. */
  profile?: ProfileScope;
}

const PROFILE_DIRS = new Set(['dev', 'offensive', 'defensive', 'shared']);

export interface ImportSkillsInput {
  url?: string;
  file?: string;
  dir?: string;
  tags?: string[];
  overwrite?: boolean;
}

interface ParsedSkillFile {
  name: string;
  description: string;
  tags: string[];
  content: string;
  origin: string;
}

export class SkillsService {
  private readonly searchDirs: string[];
  /** Active profile scope. Reads see this profile plus the shared pool. */
  private profile: ProfileScope = 'shared';

  constructor(
    private readonly store: SkillStore,
    private readonly settings: SkillSettings,
    private readonly homeSkillsDir: string,
    private readonly workspace: string,
    private readonly logger: Logger,
    private embedder?: Embedder,
  ) {
    this.searchDirs = [
      homeSkillsDir,
      path.join(workspace, '.nero', 'skills'),
      ...settings.dirs,
    ].filter((dir, index, all) => all.indexOf(dir) === index);
  }

  setEmbedder(embedder: Embedder | undefined): void {
    this.embedder = embedder;
  }

  /** Switch the active profile scope; new skills are filed under it. */
  setProfile(profile: ProfileScope): void {
    this.profile = profile;
  }

  get activeProfile(): ProfileScope {
    return this.profile;
  }

  /**
   * Skills live in `<homeSkillsDir>/<profile>/<slug>/SKILL.md`. Files sitting
   * directly under the home skills dir predate profiles and count as `shared`.
   */
  private profileForPath(file: string): ProfileScope {
    const relative = path.relative(this.homeSkillsDir, file);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return 'shared';
    const first = relative.split(path.sep)[0];
    return first && PROFILE_DIRS.has(first) ? (first as ProfileScope) : 'shared';
  }

  private profileDir(profile: ProfileScope): string {
    return profile === 'shared' ? this.homeSkillsDir : path.join(this.homeSkillsDir, profile);
  }

  get enabled(): boolean {
    return this.settings.enabled;
  }

  /** Index SKILL.md files from the home skills dir and the workspace. */
  async refresh(): Promise<{ found: number; indexed: number }> {
    let found = 0;
    let indexed = 0;
    const seenPaths = new Set<string>();

    const scan = async (dir: string, depth: number): Promise<void> => {
      if (depth > 4) return;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (['node_modules', '.git', 'dist', 'build'].includes(entry.name)) continue;
          await scan(absolute, depth + 1);
        } else if (entry.isFile() && /^skill\.md$/i.test(entry.name)) {
          found += 1;
          seenPaths.add(absolute);
          try {
            const raw = await fs.promises.readFile(absolute, 'utf8');
            const parsed = matter(raw);
            const data = parsed.data as Record<string, unknown>;
            const name = normalizeName(
              typeof data.name === 'string' && data.name.trim()
                ? data.name
                : path.basename(path.dirname(absolute)),
            );
            const description =
              typeof data.description === 'string' ? data.description.trim() : truncate(parsed.content.trim(), 160);
            const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
            const source: Skill['source'] =
              data.source === 'auto' || data.source === 'builtin' || data.source === 'imported'
                ? data.source
                : 'manual';
            const profile = this.profileForPath(absolute);
            const existing = this.store.getByName(name, profile);
            const skill = this.store.upsert({
              id: existing?.id ?? newSkillId(profile === 'shared' ? slugify(name) : `${profile}-${slugify(name)}`),
              name,
              description,
              tags,
              content: parsed.content.trim(),
              path: absolute,
              source,
              profile,
            });
            indexed += 1;
            if (this.embedder) {
              void this.embedSkill(skill);
            }
          } catch (error) {
            this.logger.warn('Could not index skill file', {
              file: absolute,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    };

    for (const dir of this.searchDirs) {
      await fs.promises.mkdir(dir, { recursive: true });
      await scan(dir, 0);
    }

    // Remove DB rows whose backing file disappeared.
    for (const skill of this.store.list()) {
      if (!fs.existsSync(skill.path) && skill.source !== 'builtin') {
        this.store.delete(skill.id);
      }
    }

    return { found, indexed };
  }

  private async embedSkill(skill: Skill): Promise<void> {
    if (!this.embedder) return;
    try {
      const [embedding] = await this.embedder([`${skill.name}\n${skill.description}\n${skill.tags.join(' ')}\n${skill.content}`]);
      if (embedding?.length) this.store.setEmbedding(skill.id, embedding);
    } catch (error) {
      this.logger.debug('Skill embedding failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async create(input: CreateSkillInput): Promise<Skill> {
    const name = normalizeName(input.name);
    if (!name) throw new Error('Skill name is required.');
    if (!input.content.trim()) throw new Error('Skill content is required.');

    const profile = input.profile ?? this.profile;
    if (profile !== this.profile && profile !== 'shared') {
      throw new Error(
        `Cannot create a skill for the ${profile} profile while the active profile is ${this.profile}. ` +
          `Switch to the ${profile} profile first (nero config set profile ${profile}).`,
      );
    }
    const existing = this.store.getByName(name, profile);
    if (existing && !input.overwrite && existing.source !== 'auto') {
      throw new Error(`A skill named "${name}" already exists at ${existing.path}.`);
    }

    const slug = slugify(name);
    const directory = path.join(this.profileDir(profile), slug);
    const filePath = path.join(directory, 'SKILL.md');
    const now = new Date().toISOString();
    const id = existing?.id ?? newSkillId(profile === 'shared' ? slug : `${profile}-${slug}`);

    const skill = this.store.upsert({
      id,
      name,
      description: input.description.trim() || truncate(input.content.trim(), 160),
      tags: input.tags ?? [],
      content: input.content.trim(),
      path: filePath,
      source: input.source ?? 'manual',
      origin: input.origin,
      enabled: input.enabled ?? true,
      profile,
    });

    await fs.promises.mkdir(directory, { recursive: true });
    await fs.promises.writeFile(
      filePath,
      renderSkillFile({
        ...skill,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        source: skill.source,
      }),
      'utf8',
    );

    if (this.embedder) await this.embedSkill(skill);
    return skill;
  }

  /** Toggle whether a skill participates in search/injection and listing filters. */
  setEnabled(idOrName: string, enabled: boolean): Skill | undefined {
    const skill = this.store.get(idOrName);
    if (!skill) return undefined;
    return this.store.upsert({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags,
      content: skill.content,
      path: skill.path,
      source: skill.source,
      origin: skill.origin,
      profile: skill.profile,
      enabled,
    });
  }

  /**
   * Import one or more skills from a raw URL, a single Markdown/SKILL.md file,
   * or a directory tree (e.g. a cloned skills repo). Imported skills become
   * local SKILL.md files under the Nero home, so they work offline afterwards.
   */
  async importSkills(input: ImportSkillsInput): Promise<Skill[]> {
    const parsed: ParsedSkillFile[] = [];
    if (input.url?.trim()) {
      parsed.push(await this.parseFromUrl(input.url.trim()));
    }
    const target = input.dir?.trim() || input.file?.trim();
    if (target) {
      const resolved = path.resolve(target);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(resolved);
      } catch {
        throw new Error(`Path not found: ${resolved}`);
      }
      if (stat.isDirectory()) {
        parsed.push(...(await this.collectFromDirectory(resolved)));
      } else {
        const raw = await fs.promises.readFile(resolved, 'utf8');
        parsed.push(this.parseSkillMarkdown(raw, resolved, path.basename(resolved)));
      }
    }
    if (parsed.length === 0) {
      throw new Error('Nothing to import. Provide a URL, a SKILL.md/Markdown file, or a directory.');
    }

    const imported: Skill[] = [];
    for (const entry of parsed) {
      const tags = [...new Set([...entry.tags, ...(input.tags ?? [])])];
      const skill = await this.create({
        name: entry.name,
        description: entry.description,
        content: entry.content,
        tags,
        source: 'imported',
        origin: entry.origin,
        overwrite: input.overwrite ?? true,
      });
      imported.push(skill);
    }
    return imported;
  }

  private parseSkillMarkdown(raw: string, origin: string, fallbackName: string): ParsedSkillFile {
    const parsed = matter(raw);
    const data = parsed.data as Record<string, unknown>;
    const heading = parsed.content.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const name = normalizeName(
      typeof data.name === 'string' && data.name.trim()
        ? data.name
        : heading || fallbackName.replace(/\.md$/i, '').replace(/[-_]+/g, ' '),
    );
    const description =
      typeof data.description === 'string' && data.description.trim()
        ? data.description.trim()
        : truncate(parsed.content.trim(), 160);
    const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
    const content = parsed.content.trim();
    if (!content) throw new Error(`Skill file has no content: ${origin}`);
    return { name, description, tags, content, origin };
  }

  private async parseFromUrl(url: string): Promise<ParsedSkillFile> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error(`Invalid skill URL: ${url}`);
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error('Skill URLs must be http(s).');
    }
    const response = await fetch(parsedUrl, {
      headers: { 'user-agent': 'nero-agent' },
      redirect: 'follow',
    });
    if (!response.ok) {
      throw new Error(`Could not download skill (${response.status} ${response.statusText}) from ${url}`);
    }
    const raw = await response.text();
    const fallback = decodeURIComponent(parsedUrl.pathname.split('/').filter(Boolean).pop() ?? 'skill');
    return this.parseSkillMarkdown(raw, url, fallback);
  }

  private async collectFromDirectory(root: string): Promise<ParsedSkillFile[]> {
    const found: ParsedSkillFile[] = [];
    const scan = async (dir: string, depth: number): Promise<void> => {
      if (depth > 4) return;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await scan(absolute, depth + 1);
        } else if (entry.isFile() && /^skill\.md$/i.test(entry.name)) {
          const raw = await fs.promises.readFile(absolute, 'utf8');
          found.push(this.parseSkillMarkdown(raw, absolute, path.basename(path.dirname(absolute))));
        }
      }
    };
    await scan(root, 0);
    if (found.length === 0) {
      throw new Error(`No SKILL.md files found under ${root}`);
    }
    return found;
  }

  /**
   * Every skill, annotated with `available`. Skills from another profile are
   * still listed so the user can see them, but they are marked as only
   * applying to their own profile.
   */
  list(profile?: ProfileScope): Skill[] {
    const active = profile ?? this.profile;
    return this.store.listAll().map((skill) => ({
      ...skill,
      available: skill.profile === 'shared' || skill.profile === active,
    }));
  }

  /** Skills usable in the active profile (own profile + shared). */
  listAvailable(profile?: ProfileScope): Skill[] {
    return this.list(profile).filter((skill) => skill.available);
  }

  get(idOrName: string, profile?: ProfileScope): Skill | undefined {
    const active = profile ?? this.profile;
    const skill = this.store.get(idOrName, active);
    return skill ? { ...skill, available: true } : undefined;
  }

  /** Look up a skill in any profile, annotated with `available`. */
  getAny(idOrName: string, profile?: ProfileScope): Skill | undefined {
    const active = profile ?? this.profile;
    const skill = this.store.get(idOrName);
    return skill
      ? { ...skill, available: skill.profile === 'shared' || skill.profile === active }
      : undefined;
  }

  async search(query: string, limit = 5, profile?: ProfileScope): Promise<Skill[]> {
    if (!this.enabled) return [];
    const scope = profile ?? this.profile;
    const tokens = query
      .toLowerCase()
      .match(/[\p{L}\p{N}_-]{2,}/gu)
      ?.slice(0, 16) ?? [];
    const skills = this.store.list(scope).filter((skill) => skill.enabled);
    if (skills.length === 0) return [];

    const scores = new Map<string, number>();
    for (const skill of skills) {
      const haystack = `${skill.name}\n${skill.description}\n${skill.tags.join(' ')}\n${skill.content}`.toLowerCase();
      if (tokens.length === 0) {
        scores.set(skill.id, 0.1);
        continue;
      }
      let score = 0;
      for (const token of tokens) {
        if (skill.name.toLowerCase().includes(token)) score += 4;
        if (skill.tags.some((tag) => tag.toLowerCase().includes(token))) score += 2.5;
        if (skill.description.toLowerCase().includes(token)) score += 1.2;
        const occurrences = haystack.split(token).length - 1;
        score += Math.min(occurrences * 0.2, 2);
      }
      // Small recency/use boost, without letting it dominate relevance.
      const ageDays = (Date.now() - new Date(skill.updatedAt).getTime()) / 86_400_000;
      score += Math.max(0, 0.5 - ageDays / 365) + Math.min(skill.uses, 10) * 0.02;
      if (score > 0) scores.set(skill.id, score);
    }

    if (this.embedder) {
      try {
        const [embedding] = await this.embedder([query]);
        if (embedding?.length) {
          for (const { skill, embedding: candidate } of this.store.withEmbeddings(scope)) {
            let dot = 0;
            let normA = 0;
            let normB = 0;
            for (let index = 0; index < embedding.length; index += 1) {
              const a = embedding[index] ?? 0;
              const b = candidate[index] ?? 0;
              dot += a * b;
              normA += a * a;
              normB += b * b;
            }
            const similarity = normA && normB ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
            if (similarity > 0.3) {
              scores.set(skill.id, (scores.get(skill.id) ?? 0) + similarity * 5);
            }
          }
        }
      } catch (error) {
        this.logger.debug('Skill semantic search failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const byId = new Map(skills.map((skill) => [skill.id, skill]));
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id, score]) => ({ ...(byId.get(id) as Skill), score }));
  }

  async injectForPrompt(query: string, pinnedSkillIds: string[] = [], maxChars = 6000): Promise<string> {
    if (!this.enabled) return '';
    const enabledSkills = this.store.list(this.profile).filter((skill) => skill.enabled);
    const byId = new Map(enabledSkills.map((skill) => [skill.id, skill]));
    const pinned = pinnedSkillIds
      .map((id) => byId.get(id))
      .filter((skill): skill is Skill => Boolean(skill));

    const searched = this.settings.maxInjected > 0 ? await this.search(query, this.settings.maxInjected) : [];
    const seen = new Set(pinned.map((skill) => skill.id));
    const relevant = searched.filter((skill) => skill.enabled && !seen.has(skill.id));
    const skills = [...pinned, ...relevant];

    if (skills.length === 0) return '';

    const lines: string[] = [
      '## Relevant skills',
      '',
      'These reusable procedures were learned from earlier work. Follow them when they fit the task; adapt rather than force them.',
      '',
      `Full skill files live in ${this.homeSkillsDir} and can be read with the read_skill tool.`,
      '',
    ];
    for (const skill of skills) {
      const isPinned = pinned.some((p) => p.id === skill.id);
      const header = isPinned ? `### ${skill.name} (pinned)` : `### ${skill.name}`;
      const section = `${header}\n${skill.description}\n\n${truncate(skill.content, 3000)}\n`;
      if (lines.join('\n').length + section.length > maxChars) break;
      lines.push(section);
      this.store.markUsed(skill.id);
    }
    return lines.join('\n');
  }

  /** Move a skill into another profile scope, relocating its SKILL.md file. */
  async setProfileScope(nameOrId: string, profile: ProfileScope): Promise<Skill | undefined> {
    const skill = this.store.get(nameOrId);
    if (!skill) return undefined;
    const target = normalizeScope(profile);
    if (skill.profile === target) return skill;

    const directory = path.join(this.profileDir(target), slugify(skill.name));
    const filePath = path.join(directory, 'SKILL.md');
    const updated = this.store.upsert({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags,
      content: skill.content,
      path: filePath,
      source: skill.source,
      origin: skill.origin,
      enabled: skill.enabled,
      profile: target,
    });

    try {
      await fs.promises.mkdir(directory, { recursive: true });
      await fs.promises.rename(skill.path, filePath);
    } catch {
      // The file may already be gone; the DB row is the source of truth.
    }
    return updated;
  }

  async delete(nameOrId: string): Promise<boolean> {
    const skill = this.store.get(nameOrId);
    if (!skill) return false;
    this.store.delete(skill.id);
    try {
      await fs.promises.rm(path.dirname(skill.path), { recursive: true, force: true });
    } catch {
      // database entry is gone regardless
    }
    return true;
  }
}
