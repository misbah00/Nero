import fs from 'node:fs';
import type { Command } from 'commander';
import pc from 'picocolors';
import type { ProfileScope } from '@nero/core';
import { formatDate, printSkill } from '../format.js';
import { readStdin, withEngine } from './context.js';

interface SkillCreateOptions {
  name: string;
  description: string;
  tags?: string;
  file?: string;
  source?: string;
  profile?: string;
}

const SCOPES: ProfileScope[] = ['dev', 'offensive', 'defensive', 'shared'];

function parseScope(raw: string | undefined): ProfileScope | undefined {
  if (!raw) return undefined;
  if (!SCOPES.includes(raw as ProfileScope)) {
    throw new Error(`Profile scope must be one of: ${SCOPES.join(', ')}.`);
  }
  return raw as ProfileScope;
}

export function registerSkills(program: Command): void {
  const skills = program.command('skills').description('Manage Nero reusable skills');

  skills
    .command('list', { isDefault: true })
    .description('List installed skills')
    .option('-q, --query <text>', 'filter by name or description')
    .option('--profile <scope>', 'filter by dev | offensive | defensive | shared')
    .option('--json', 'output JSON')
    .action(async (options: { query?: string; profile?: string; json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const scope = parseScope(options.profile);
        const all = options.query
          ? await engine.searchSkills(options.query, 50, scope)
          : engine.listSkills(scope);
        if (options.json) {
          console.log(JSON.stringify(all, null, 2));
          return;
        }
        if (all.length === 0) {
          console.log(pc.dim('No skills yet. Nero creates them after reusable multi-step tasks, or use `nero skills new`.'));
          return;
        }
        for (const skill of all) {
          printSkill(skill);
          if (!skill.available) {
            console.log(
              pc.dim(`  only applies in the ${skill.profile} profile (active: ${engine.config.profile})`),
            );
          }
        }
      });
    });

  skills
    .command('search <query...>')
    .description('Search skills')
    .option('--profile <scope>', 'search within dev | offensive | defensive | shared')
    .action(async (parts: string[], options: { profile?: string }) => {
      await withEngine(program, async (engine) => {
        const matches = await engine.searchSkills(parts.join(' '), 10, parseScope(options.profile));
        if (matches.length === 0) {
          console.log(pc.dim('No matching skills.'));
          return;
        }
        for (const skill of matches) printSkill(skill);
      });
    });

  skills
    .command('show <name>')
    .description('Print a skill guide')
    .option('--json', 'output JSON')
    .action(async (name: string, options: { json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const skill = engine.getSkillAny(name);
        if (!skill) throw new Error(`Skill not found: ${name}`);
        if (options.json) {
          console.log(JSON.stringify(skill, null, 2));
          return;
        }
        printSkill(skill, true);
        console.log(pc.dim(`updated ${formatDate(skill.updatedAt)} · uses ${skill.uses} · profile ${skill.profile}`));
        if (!skill.available) {
          console.log(
            pc.dim(`only applies in the ${skill.profile} profile (active: ${engine.config.profile})`),
          );
        }
      });
    });

  skills
    .command('move <name> <scope>')
    .description('Move a skill to another profile scope (dev | offensive | defensive | shared)')
    .action(async (name: string, scope: string) => {
      await withEngine(program, async (engine) => {
        const target = parseScope(scope);
        if (!target) throw new Error('A target scope is required.');
        const skill = await engine.setSkillProfile(name, target);
        if (!skill) throw new Error(`Skill not found: ${name}`);
        console.log(`${pc.green('moved')} ${skill.name} → ${skill.profile}\n${pc.dim(skill.path)}`);
      });
    });

  skills
    .command('refresh')
    .description('Re-index skill directories (SKILL.md files)')
    .action(async () => {
      await withEngine(program, async (engine) => {
        const result = await engine.refreshSkills();
        console.log(`${pc.green('refreshed')} ${result.found} skill file(s), ${result.indexed} indexed`);
      });
    });

  skills
    .command('new')
    .description('Create a skill from a Markdown file or stdin')
    .requiredOption('--name <name>', 'skill name')
    .requiredOption('--description <text>', 'when should Nero use this skill?')
    .option('--file <path>', 'Markdown file with the guide')
    .option('--tags <tags>', 'comma-separated tags')
    .option('--profile <scope>', 'file under dev | offensive | defensive | shared (default: active profile)')
    .action(async (options: SkillCreateOptions) => {
      await withEngine(program, async (engine) => {
        const content = options.file
          ? fs.readFileSync(options.file, 'utf8')
          : (await readStdin()).trim();
        if (!content) throw new Error('Provide the skill guide with --file <path> or pipe Markdown on stdin.');
        const skill = await engine.createSkill({
          name: options.name,
          description: options.description,
          content,
          tags: (options.tags ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
          source: options.source === 'auto' ? 'auto' : 'manual',
          profile: parseScope(options.profile),
        });
        console.log(`${pc.green('created')} ${skill.name}\n${pc.dim(skill.path)}`);
      });
    });

  skills
    .command('import')
    .description('Import a skill from a URL, a SKILL.md/Markdown file, or a directory tree')
    .option('--url <url>', 'raw Markdown/SKILL.md URL to download')
    .option('--file <path>', 'local Markdown/SKILL.md file')
    .option('--dir <path>', 'directory containing SKILL.md files (scanned recursively)')
    .option('--tags <tags>', 'extra comma-separated tags')
    .option('--no-overwrite', 'fail instead of replacing an existing skill with the same name')
    .action(async (options: { url?: string; file?: string; dir?: string; tags?: string; overwrite?: boolean }) => {
      await withEngine(program, async (engine) => {
        if (!options.url && !options.file && !options.dir) {
          throw new Error('Provide --url <url>, --file <path>, or --dir <path>.');
        }
        const imported = await engine.importSkills({
          url: options.url,
          file: options.file,
          dir: options.dir,
          tags: (options.tags ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
          overwrite: options.overwrite,
        });
        for (const skill of imported) {
          console.log(`${pc.green('imported')} ${skill.name}\n${pc.dim(skill.path)}`);
        }
      });
    });

  skills
    .command('enable <name>')
    .description('Enable a skill for search and injection')
    .action(async (name: string) => {
      await withEngine(program, async (engine) => {
        const skill = engine.setSkillEnabled(name, true);
        if (!skill) throw new Error(`Skill not found: ${name}`);
        console.log(`${pc.green('enabled')} ${skill.name}`);
      });
    });

  skills
    .command('disable <name>')
    .description('Disable a skill without deleting it')
    .action(async (name: string) => {
      await withEngine(program, async (engine) => {
        const skill = engine.setSkillEnabled(name, false);
        if (!skill) throw new Error(`Skill not found: ${name}`);
        console.log(`${pc.yellow('disabled')} ${skill.name}`);
      });
    });

  skills
    .command('delete <name>')
    .description('Delete a skill and its SKILL.md directory')
    .action(async (name: string) => {
      await withEngine(program, async (engine) => {
        const removed = await engine.deleteSkill(name);
        if (!removed) throw new Error(`Skill not found: ${name}`);
        console.log(`${pc.green('deleted')} ${name}`);
      });
    });
}
