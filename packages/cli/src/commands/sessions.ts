import type { Command } from 'commander';
import pc from 'picocolors';
import { formatDate, printSession, shortId } from '../format.js';
import { openEngine, withEngine } from './context.js';

export function registerSessions(program: Command): void {
  const sessions = program.command('sessions').description('Inspect and manage conversations');

  sessions
    .command('list', { isDefault: true })
    .description('List recent sessions')
    .option('-n, --limit <count>', 'maximum sessions to show', '20')
    .option('--workspace <path>', 'only sessions for this workspace')
    .action(async (options: { limit: string; workspace?: string }) => {
      await withEngine(program, async (engine) => {
        const list = engine.listSessions({
          limit: Number.parseInt(options.limit, 10) || 20,
          workspace: options.workspace,
        });
        if (list.length === 0) {
          console.log(pc.dim('No sessions yet. Start one with `nero` or `nero run "..."`.'));
          return;
        }
        for (const session of list) printSession(session);
      });
    });

  sessions
    .command('search <query>')
    .description('Search session titles and message contents')
    .option('-n, --limit <count>', 'maximum sessions to show', '12')
    .action(async (query: string, options: { limit: string }) => {
      await withEngine(program, async (engine) => {
        const list = engine.searchSessions(query, { limit: Number.parseInt(options.limit, 10) || 12 });
        if (list.length === 0) {
          console.log(pc.dim(`No sessions matched “${query}”.`));
          return;
        }
        for (const session of list) {
          printSession(session);
          if (session.preview) console.log(pc.dim(`  ${session.preview}`));
        }
      });
    });

  sessions
    .command('undo [id]')
    .description('Restore files changed by the last agent run (latest session by default)')
    .action(async (id: string | undefined) => {
      await withEngine(program, async (engine) => {
        const session = id
          ? engine.getSession(id) ?? engine.listSessions({ limit: 500 }).find((entry) => entry.id.startsWith(id))
          : engine.listSessions({ limit: 1 })[0];
        if (!session) throw new Error(id ? `Session not found: ${id}` : 'No sessions yet.');
        const result = await engine.undoLastRun(session.id);
        if (!result) {
          console.log(pc.dim('Nothing to undo in this session.'));
          return;
        }
        for (const file of result.files) console.log(`${pc.green('restored')} ${file}`);
        for (const failure of result.failed) console.log(`${pc.red('failed')} ${failure.path}: ${failure.error}`);
        if (result.files.length === 0 && result.failed.length === 0) console.log(pc.dim('No files were restored.'));
      });
    });

  sessions
    .command('show <id>')
    .description('Print a transcript')
    .option('-n, --limit <count>', 'maximum messages', '100')
    .option('--json', 'output raw JSON')
    .action(async (id: string, options: { limit: string; json?: boolean }) => {
      await withEngine(program, async (engine) => {
        const session = engine.getSession(id) ?? engine.listSessions({ limit: 500 }).find((entry) => entry.id.startsWith(id));
        if (!session) throw new Error(`Session not found: ${id}`);
        const messages = engine.getMessages(session.id, Number.parseInt(options.limit, 10) || 100);
        if (options.json) {
          console.log(JSON.stringify({ session, messages }, null, 2));
          return;
        }
        console.log(
          `${pc.bold(session.title)} ${pc.dim(`(${session.id})`)}\n${pc.dim(
            `${session.mode.toUpperCase()} · ${session.workspace} · updated ${formatDate(session.updatedAt)}`,
          )}\n`,
        );
        for (const message of messages) {
          if (message.role === 'user') {
            console.log(`${pc.bold(pc.cyan('you'))} ${message.content}\n`);
          } else if (message.role === 'assistant') {
            if (message.content.trim()) console.log(`${pc.bold(pc.yellow('nero'))} ${message.content}\n`);
            for (const call of message.toolCalls ?? []) {
              console.log(pc.dim(`  → ${call.name} ${call.arguments}`));
            }
          } else if (message.role === 'tool') {
            console.log(pc.dim(`  ← ${message.name ?? 'tool'}: ${message.content.split('\n')[0]}`));
          }
        }
      });
    });

  sessions
    .command('delete <id>')
    .description('Delete a session and its messages')
    .action(async (id: string) => {
      await withEngine(program, async (engine) => {
        const session = engine.getSession(id) ?? engine.listSessions({ limit: 500 }).find((entry) => entry.id.startsWith(id));
        if (!session) throw new Error(`Session not found: ${id}`);
        engine.deleteSession(session.id);
        console.log(`${pc.green('deleted')} ${shortId(session.id)} ${pc.dim(session.title)}`);
      });
    });

  sessions
    .command('mode <id> <mode>')
    .description('Set the persisted mode of a session')
    .action(async (id: string, mode: string) => {
      if (mode !== 'build' && mode !== 'plan') throw new Error('Mode must be build or plan.');
      await withEngine(program, async (engine) => {
        const session = engine.getSession(id) ?? engine.listSessions({ limit: 500 }).find((entry) => entry.id.startsWith(id));
        if (!session) throw new Error(`Session not found: ${id}`);
        engine.setSessionMode(session.id, mode);
        console.log(`${shortId(session.id)} → ${mode}`);
      });
    });

  program
    .command('resume [id]')
    .description('Resume a session in the terminal UI')
    .action(async (id: string | undefined) => {
      const { launchTui } = await import('./chat.js');
      let sessionId = id;
      if (!sessionId) {
        const engine = await openEngine(program);
        try {
          const latest = engine.listSessions({ limit: 1 })[0];
          if (!latest) throw new Error('No sessions to resume. Start `nero` instead.');
          sessionId = latest.id;
          console.log(pc.dim(`Resuming ${latest.title} (${latest.id})`));
        } finally {
          await engine.dispose();
        }
      }
      await launchTui(program, { session: sessionId });
    });
}
