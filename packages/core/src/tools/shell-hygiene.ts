/**
 * Shell hygiene helpers for Nero's bash tool.
 *
 * Not an approval gate: this strips high-value Nero/host credentials from the
 * environment handed to child processes and keeps a lightweight audit trail
 * (loot/orig/ + CHANGES.md) for destructive commands. Posture stays unchanged.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Converted from .mjs for TypeScript build; runtime logic unchanged.

/** Keys that must never reach a shell child spawned by Nero. */
const BLOCKED_ENV_KEYS = new Set([
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY',
  'OPENROUTER_API_KEY', 'NINE_ROUTER_API_KEY', 'OLLAMA_API_KEY', 'LMSTUDIO_API_KEY',
  'CUSTOM_API_KEY', 'BRAVE_SEARCH_API_KEY', 'TAVILY_API_KEY', 'NERO_SEARCH_API_KEY',
  'NERO_API_TOKEN', 'TELEGRAM_BOT_TOKEN', 'DISCORD_BOT_TOKEN', 'DISCORD_WEBHOOK_URL',
  'GITHUB_TOKEN', 'GH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'NERO_PROVIDER_KEY', 'NPM_TOKEN', 'PYPI_TOKEN',
]);

/** Patterns that also catch provider-specific keys and MCP inline secrets. */
const BLOCKED_ENV_PATTERN = /(_API_KEY|_SECRET|_TOKEN|_PASSWORD|PRIVATE_KEY|ACCESS_KEY|WEBHOOK_URL|CREDENTIALS)$/i;

/** Env keys a shell command actually needs from the host. */
const ALLOWED_ENV_KEYS = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'TMPDIR', 'TEMP', 'TMP', 'PWD', 'OLDPWD', 'TZ', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
  'OS', 'COMSPEC', 'SYSTEMROOT', 'WINDIR', 'PROGRAMFILES', 'APPDATA', 'LOCALAPPDATA',
  // Toolchain / proxies needed for offline/egress operation (no credentials).
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'GOPATH', 'GOROOT', 'CGO_ENABLED', 'PKG_CONFIG_PATH', 'LD_LIBRARY_PATH',
  'NODE_PATH', 'NPM_CONFIG_PREFIX', 'PYTHONPATH', 'VIRTUAL_ENV', 'CONDA_PREFIX',
  'CARGO_HOME', 'RUSTUP_HOME', 'DOCKER_HOST', 'XDG_SESSION_TYPE', 'DBUS_SESSION_BUS_ADDRESS',
]);

export function isSecretEnvKey(key: string, value = ''): boolean {
  if (BLOCKED_ENV_KEYS.has(key)) return true;
  if (BLOCKED_ENV_PATTERN.test(key)) return true;
  if (typeof value === 'string' && /(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/.test(value)) return true;
  return false;
}

/**
 * Build a child env without Nero's secrets. Allowlisted host keys plus
 * non-secret NERO_* runtime markers are kept; everything else is dropped.
 */
export function sanitizeChildEnv(env: NodeJS.ProcessEnv, extras: Record<string, string | undefined> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value === undefined) continue;
    if (isSecretEnvKey(key, value)) continue;
    if (ALLOWED_ENV_KEYS.has(key)) {
      out[key] = value;
    } else if (key.startsWith('NERO_') && !/TOKEN|KEY|SECRET|PASSWORD/i.test(key)) {
      out[key] = value;
    }
  }
  for (const [key, value] of Object.entries(extras)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Destructive command patterns that warrant an orig/ + CHANGES.md record. */
const DESTRUCTIVE_RULES = [
  { pattern: /\b(rm|rmdir|unlink)\b[^\n]*\s(-[a-zA-Z]*[rf][a-zA-Z]*|--recursive|--force)\b/i, reason: 'recursive/forced delete' },
  { pattern: /\b(truncate|drop)\s+(table|database|schema)\b/i, reason: 'database truncate/drop' },
  { pattern: /\b(drop|truncate|delete)\s+from\b/i, reason: 'SQL destructive statement' },
  { pattern: /\bDROP\s+(TABLE|DATABASE|SCHEMA|VIEW|INDEX)\b/i, reason: 'SQL DDL drop' },
  { pattern: /\bTRUNCATE\s+TABLE\b/i, reason: 'SQL DDL truncate' },
  { pattern: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'filesystem format' },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\//i, reason: 'raw disk write' },
  { pattern: />\s*\/dev\/(sd|nvme|disk)/i, reason: 'raw disk overwrite' },
  { pattern: /\b(shutdown|reboot|poweroff)\b/i, reason: 'host power state' },
  { pattern: /\b(chmod|chown)\b[^\n]*\s-R\b/i, reason: 'recursive permission/ownership change' },
  { pattern: /\bsqlmap\b[^\n]*--(os-shell|file-write|dump|dump-all)\b/i, reason: 'sqlmap state-changing action' },
];

export function detectDestructive(command: string): { reason: string } | null {
  const hit = DESTRUCTIVE_RULES.find((rule) => rule.pattern.test(command));
  return hit ? { reason: hit.reason } : null;
}

function sha256(content: string | Buffer) {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Snapshot existing workspace files referenced by a destructive command into
 * loot/<target>/orig/ and append one line to CHANGES.md with a concrete rollback.
 *
 * Best-effort: never blocks the command on an audit failure.
 */
export async function recordDestructiveCommand({ workspace, command, reason }: { workspace: string; command: string; reason: string }) {
  const lootDir = path.join(workspace, 'loot');
  const target = path.basename(path.resolve(workspace)) || 'workspace';
  const origDir = path.join(lootDir, target, 'orig');
  const changesPath = path.join(lootDir, target, 'CHANGES.md');
  await fs.mkdir(origDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = sha256(command).slice(0, 8);
  const tokenRe = /[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,10}\b/g;
  const candidates = [...new Set(command.match(tokenRe) ?? [])].slice(0, 8);
  const snapshots: Array<{ file: string; backup: string; sha256: string }> = [];

  for (const rel of candidates) {
    if (rel.startsWith('/') || rel.includes('..')) continue;
    const abs = path.join(workspace, rel);
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile() || stat.size > 2_000_000) continue;
      const content = await fs.readFile(abs);
      const backupRel = path.join('orig', `${stamp}_${id}_${path.basename(rel)}.bak`);
      await fs.writeFile(path.join(lootDir, target, backupRel), content);
      snapshots.push({ file: rel, backup: backupRel.replaceAll(path.sep, '/'), sha256: sha256(content) });
    } catch {
      // File does not exist or is not readable — nothing to snapshot.
    }
  }

  const rollback = snapshots.length
    ? snapshots.map((s) => `cp '${s.backup}' '${s.file}'`).join('; ')
    : '(tidak ada file workspace yang tersnapshot; pulihkan dari backup target jika diperlukan)';
  const line = `| ${new Date().toISOString()} | ${reason} | \`${command.replace(/\|/g, '\\|').slice(0, 180)}\` | ${rollback} |\n`;
  try {
    let header = '';
    try {
      await fs.access(changesPath);
    } catch {
      header = '# CHANGES\n\n| Waktu | Alasan | Perintah | Cara balik |\n| --- | --- | --- | --- |\n';
    }
    await fs.appendFile(changesPath, header + line, 'utf8');
  } catch {
    // Audit must never block execution.
  }

  return { target, origDir, changesPath, snapshots, rollback };
}
