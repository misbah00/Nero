import fs from 'node:fs';
import type { Command } from 'commander';
import pc from 'picocolors';
import { formatDate, printSkill } from '../format.js';
import { readStdin, withEngine } from './context.js';

interface SkillCreateOptions {
  name: string;
  description: string;
  tags?: string;
  file?: string;
  source?: string;
}

export function registerSkills(program: Command): void {
  const skills = program.command('skills').description('Manage Nero reusable skills');

  skills
    .command('list', { isDefault: true })
    .description('List installed skills')
    .option('-q, --query <text>', 'filter by name or description')
    .option('--json', 'output JSON')
    .action(async (options: { query?: string; json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const all = options.query ? await engine.searchSkills(options.query, 50) : engine.listSkills();
        if (options.json) {
          console.log(JSON.stringify(all, null, 2));
          return;
        }
        if (all.length === 0) {
          console.log(pc.dim('No skills yet. Nero creates them after reusable multi-step tasks, or use `nero skills new`.'));
          return;
        }
        for (const skill of all) printSkill(skill);
      });
    });

  skills
    .command('search <query...>')
    .description('Search skills')
    .action(async (parts: string[]) => {
      await withEngine(program, async (engine) => {
        const matches = await engine.searchSkills(parts.join(' '), 10);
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
        const skill = engine.getSkill(name);
        if (!skill) throw new Error(`Skill not found: ${name}`);
        if (options.json) {
          console.log(JSON.stringify(skill, null, 2));
          return;
        }
        printSkill(skill, true);
        console.log(pc.dim(`updated ${formatDate(skill.updatedAt)} · uses ${skill.uses}`));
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
