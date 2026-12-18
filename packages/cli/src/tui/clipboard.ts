import { spawn } from 'node:child_process';

/** Keep OSC 52 payloads small enough for terminals that cap clipboard writes. */
const OSC52_MAX_CHARS = 100_000;

export type ClipboardRunner = (
  command: string,
  args: string[],
  text: string,
) => Promise<boolean>;

export interface ClipboardWriter {
  isTTY?: boolean;
  write(chunk: string): unknown;
}

export interface CopyToClipboardOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  stdout?: ClipboardWriter;
  run?: ClipboardRunner;
}

export function osc52Sequence(text: string): string {
  return `\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`;
}

function clipboardCommands(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Array<{ command: string; args: string[] }> {
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [] }];
  if (platform === 'win32') return [{ command: 'clip', args: [] }];

  const commands: Array<{ command: string; args: string[] }> = [];
  // Inside tmux, `load-buffer -w` asks tmux to forward the buffer to the
  // terminal clipboard, which also works over SSH when set-clipboard is on.
  if (env.TMUX) commands.push({ command: 'tmux', args: ['load-buffer', '-w', '-'] });
  if (env.WAYLAND_DISPLAY) commands.push({ command: 'wl-copy', args: [] });
  commands.push({ command: 'xclip', args: ['-selection', 'clipboard'] });
  commands.push({ command: 'xsel', args: ['--clipboard', '--input'] });
  return commands;
}

function runClipboardCommand(
  command: string,
  args: string[],
  text: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, 1_500);

    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
    child.stdin?.on('error', () => finish(false));
    child.stdin?.end(text);
  });
}

function writeOsc52(text: string, stdout: ClipboardWriter): boolean {
  if (!stdout.isTTY || text.length > OSC52_MAX_CHARS) return false;
  try {
    stdout.write(osc52Sequence(text));
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy text to the system clipboard. Native tools are tried first because
 * they report success; OSC 52 is the fallback for SSH and minimal terminals.
 */
export async function copyToClipboard(
  text: string,
  options: CopyToClipboardOptions = {},
): Promise<boolean> {
  if (!text) return false;

  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? process.stdout;
  const run = options.run ?? runClipboardCommand;

  for (const candidate of clipboardCommands(platform, env)) {
    if (await run(candidate.command, candidate.args, text)) return true;
  }

  return writeOsc52(text, stdout);
}
