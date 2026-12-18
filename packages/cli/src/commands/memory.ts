import type { Command } from 'commander';
import pc from 'picocolors';
import type { MemoryKind, ProfileScope } from '@nero/core';
import { formatDate } from '../format.js';
import { withEngine } from './context.js';

const KINDS: MemoryKind[] = ['fact', 'preference', 'episode', 'project', 'goal'];

const SCOPES: ProfileScope[] = ['dev', 'offensive', 'defensive', 'shared'];

function parseScope(raw: string | undefined): ProfileScope | undefined {
  if (!raw) return undefined;
  if (!SCOPES.includes(raw as ProfileScope)) {
    throw new Error(`Profile scope must be one of: ${SCOPES.join(', ')}.`);
  }
  return raw as ProfileScope;
}

function parseKind(raw: string | undefined): MemoryKind | undefined {
  if (!raw) return undefined;
  if (!KINDS.includes(raw as MemoryKind)) {
    throw new Error(`Memory kind must be one of: ${KINDS.join(', ')}.`);
  }
  return raw as MemoryKind;
}

export function registerMemory(program: Command): void {
  const memory = program.command('memory').description('Inspect and curate Nero long-term memory');

  memory
    .command('list', { isDefault: true })
    .description('List stored memories')
    .option('-n, --limit <count>', 'maximum entries', '20')
    .option('--kind <kind>', 'filter by fact | preference | episode | project | goal')
    .option('--profile <scope>', 'filter by dev | offensive | defensive | shared')
    .option('--json', 'output JSON')
    .action(async (options: { limit: string; kind?: string; profile?: string; json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const entries = engine.listMemories({
          limit: Number.parseInt(options.limit, 10) || 20,
          kind: parseKind(options.kind),
          profile: parseScope(options.profile),
        });
        if (options.json) {
          console.log(JSON.stringify(entries, null, 2));
          return;
        }
        if (entries.length === 0) {
          console.log(pc.dim('No memories stored. Use `nero memory add` or let Nero learn from chats.'));
          return;
        }
        for (const entry of entries) {
          console.log(
            `${pc.dim(entry.id)} ${pc.magenta(`[${entry.kind}]`)} ${entry.content} ${pc.dim(
              `(${entry.tags.join(', ') || 'no tags'} · ${formatDate(entry.createdAt)})`,
            )}`,
          );
        }
      });
    });

  memory
    .command('search <query...>')
    .description('Semantic/keyword search over memories')
    .option('-n, --limit <count>', 'maximum results', '10')
    .option('--profile <scope>', 'search within dev | offensive | defensive | shared')
    .option('--json', 'output JSON')
    .action(async (parts: string[], options: { limit: string; profile?: string; json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const entries = await engine.searchMemory(
          parts.join(' '),
          Number.parseInt(options.limit, 10) || 10,
          parseScope(options.profile),
        );
        if (options.json) {
          console.log(JSON.stringify(entries, null, 2));
          return;
        }
        if (entries.length === 0) {
          console.log(pc.dim('No matching memories.'));
          return;
        }
        for (const entry of entries) {
          console.log(
            `${pc.magenta(`[${entry.kind}]`)} ${entry.content} ${pc.dim(
              `score=${entry.score?.toFixed(3) ?? '—'} · ${entry.id}`,
            )}`,
          );
        }
      });
    });

  memory
    .command('add <content...>')
    .description('Store a durable fact or preference')
    .option('--kind <kind>', 'fact | preference | episode | project | goal', 'fact')
    .option('--tags <tags>', 'comma-separated tags')
    .option('--profile <scope>', 'file under dev | offensive | defensive | shared (default: active profile)')
    .action(async (parts: string[], options: { kind: string; tags?: string; profile?: string }) => {
      await withEngine(program, async (engine) => {
        const content = parts.join(' ').trim();
        if (!content) throw new Error('Memory content cannot be empty.');
        const entry = await engine.remember(content, {
          kind: parseKind(options.kind),
          tags: (options.tags ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
          profile: parseScope(options.profile),
        });
        console.log(`${pc.green('remembered')} ${pc.dim(entry.id)} ${entry.content}`);
      });
    });

  memory
    .command('delete <id>')
    .alias('forget')
    .description('Delete a memory by id')
    .action(async (id: string) => {
      await withEngine(program, async (engine) => {
        const removed = engine.deleteMemory(id);
        if (!removed) throw new Error(`Memory not found: ${id}`);
        console.log(`${pc.green('deleted')} ${id}`);
      });
    });

  memory
    .command('move <id> <scope>')
    .description('Move a memory to another profile scope (dev | offensive | defensive | shared)')
    .action(async (id: string, scope: string) => {
      await withEngine(program, async (engine) => {
        const target = parseScope(scope);
        if (!target) throw new Error('A target scope is required.');
        const entry = engine.setMemoryProfile(id, target);
        if (!entry) throw new Error(`Memory not found: ${id}`);
        console.log(`${pc.green('moved')} ${entry.id} → ${entry.profile}`);
      });
    });

  memory
    .command('model')
    .description('Show the structured user model Nero has learned')
    .option('--json', 'output JSON')
    .action(async (options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const model = engine.getUserModel();
        if (options.json) {
          console.log(JSON.stringify(model, null, 2));
          return;
        }
        console.log(engine.userModel.renderForPrompt() || pc.dim('The user model is empty so far.'));
        console.log(pc.dim(`\nStored at ${engine.paths.userModelFile} · updated ${formatDate(model.updatedAt)}`));
      });
    });

  memory
    .command('note <content...>')
    .description('Add a durable fact to the user model directly')
    .action(async (parts: string[]) => {
      await withEngine(program, async (engine) => {
        const text = parts.join(' ').trim();
        if (!text) throw new Error('Fact cannot be empty.');
        engine.rememberUserFact(text);
        console.log(`${pc.green('user model updated')} ${text}`);
      });
    });
}
