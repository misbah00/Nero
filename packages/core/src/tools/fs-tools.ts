import fs from 'node:fs';
import path from 'node:path';
import type { Dirent } from 'node:fs';
import { ToolError } from '../util/errors.js';
import { simpleUnifiedDiff } from '../util/diff.js';
import { matchesGlob } from '../util/glob.js';
import { resolveWorkspacePath, relativeTo } from '../util/paths.js';
import { truncate } from '../util/text.js';
import { objectSchema, optionalBoolean, optionalNumber, optionalString, recordArgs, requiredString } from './args.js';
import { requireApproval, textResult, type Tool, type ToolContext } from './types.js';

export const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  '.idea',
  '.vscode',
  '.DS_Store',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.pdf', '.zip', '.gz', '.tar', '.tgz',
  '.7z', '.rar', '.exe', '.dll', '.so', '.dylib', '.bin', '.woff', '.woff2', '.ttf', '.otf', '.mp3',
  '.mp4', '.mov', '.avi', '.mkv', '.sqlite', '.db', '.wasm', '.class', '.jar', '.lock',
]);

interface WalkOptions {
  maxFiles?: number;
  maxDepth?: number;
}

async function* walkFiles(
  workspace: string,
  startRelative: string,
  options: WalkOptions = {},
): AsyncGenerator<{ relative: string; absolute: string; depth: number }> {
  const maxFiles = options.maxFiles ?? 50_000;
  let seen = 0;
  const queue: Array<{ relative: string; depth: number }> = [{ relative: startRelative, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    if (seen >= maxFiles) return;
    const absolute = path.resolve(workspace, current.relative);
    let entries: Dirent[];
    try {
      entries = await fs.promises.readdir(absolute, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = current.relative === '.' ? entry.name : path.join(current.relative, entry.name);
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        if (options.maxDepth !== undefined && current.depth + 1 > options.maxDepth) continue;
        queue.push({ relative, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        seen += 1;
        yield { relative, absolute: path.join(absolute, entry.name), depth: current.depth + 1 };
        if (seen >= maxFiles) return;
      }
    }
  }
}

function isProbablyBinary(filePath: string, buffer: Buffer): boolean {
  if (BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return true;
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000));
  return sample.includes(0);
}

function guardSensitiveWrite(relative: string): void {
  const normalized = relative.replace(/\\/g, '/');
  if (normalized === '.git' || normalized.startsWith('.git/') || normalized.includes('/.git/')) {
    throw new ToolError('Refusing to modify Git internals.');
  }
}

export const listFilesTool: Tool = {
  readOnly: true,
  definition: {
    name: 'list_files',
    description:
      'List files and directories in the workspace as a compact tree. Use this to orient yourself before reading files.',
    parameters: objectSchema(
      {
        path: { type: 'string', description: 'Directory relative to the workspace. Defaults to ".".' },
        depth: { type: 'number', description: 'Maximum directory depth (1-6). Defaults to 2.' },
      },
      [],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const base = optionalString(input, 'path', '.') ?? '.';
    const depth = Math.min(Math.max(Math.floor(optionalNumber(input, 'depth', 2) ?? 2), 1), 6);
    const resolved = resolveWorkspacePath(context.workspace, base);
    const stat = await fs.promises.stat(resolved.absolute).catch(() => undefined);
    if (!stat?.isDirectory()) throw new ToolError(`Not a directory: ${base}`);

    const lines: string[] = [`${resolved.relative === '.' ? '.' : resolved.relative}/`];
    let count = 0;
    const limit = 600;

    const render = async (relative: string, currentDepth: number, prefix: string): Promise<void> => {
      if (currentDepth > depth || count >= limit) return;
      let entries: Dirent[];
      try {
        entries = await fs.promises.readdir(path.resolve(context.workspace, relative), { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      for (const entry of entries) {
        if (count >= limit) return;
        if (entry.isDirectory() && IGNORE_DIRS.has(entry.name)) continue;
        if (entry.name === '.DS_Store') continue;
        const childRelative = path.join(relative, entry.name);
        const label = entry.isDirectory() ? `${entry.name}/` : entry.name;
        lines.push(`${prefix}${label}`);
        count += 1;
        if (entry.isDirectory()) await render(childRelative, currentDepth + 1, `${prefix}  `);
      }
    };

    await render(resolved.relative, 1, '  ');
    if (count >= limit) lines.push(`… output capped at ${limit} entries`);
    return lines.join('\n');
  },
};

export const readFileTool: Tool = {
  readOnly: true,
  definition: {
    name: 'read_file',
    description:
      'Read a UTF-8 text file with line numbers. Always read a file before editing it. Use offset/limit for large files.',
    parameters: objectSchema(
      {
        path: { type: 'string', description: 'File path relative to the workspace.' },
        offset: { type: 'number', description: 'First line (1-based). Defaults to 1.' },
        limit: { type: 'number', description: 'Number of lines to read (max 2000). Defaults to 400.' },
      },
      ['path'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const rawPath = requiredString(input, 'path');
    const offset = Math.max(1, Math.floor(optionalNumber(input, 'offset', 1) ?? 1));
    const limit = Math.min(Math.max(Math.floor(optionalNumber(input, 'limit', 400) ?? 400), 1), 2000);
    const resolved = resolveWorkspacePath(context.workspace, rawPath);

    const buffer = await fs.promises.readFile(resolved.absolute).catch((error: unknown) => {
      throw new ToolError(`Could not read ${rawPath}: ${error instanceof Error ? error.message : String(error)}`);
    });
    if (buffer.length > 5_000_000) throw new ToolError(`File is too large (${buffer.length} bytes).`);
    if (isProbablyBinary(resolved.absolute, buffer)) {
      throw new ToolError(`Refusing to read binary file: ${rawPath}`);
    }

    const text = buffer.toString('utf8');
    const lines = text.split('\n');
    const selected = lines.slice(offset - 1, offset - 1 + limit);
    const width = String(Math.min(lines.length, offset + limit - 1)).length;
    const numbered = selected
      .map((line, index) => `${String(offset + index).padStart(width, ' ')} │ ${line}`)
      .join('\n');

    const footer =
      offset - 1 + limit < lines.length
        ? `\n\n[showing lines ${offset}-${Math.min(lines.length, offset + limit - 1)} of ${lines.length}; use offset/limit to continue]`
        : '';
    return truncate(`${numbered}${footer}`, 80_000);
  },
};

export const writeFileTool: Tool = {
  readOnly: false,
  definition: {
    name: 'write_file',
    description:
      'Create a new file or replace an entire file. Parent directories are created automatically. Prefer edit_file for small changes to existing files.',
    parameters: objectSchema(
      {
        path: { type: 'string', description: 'File path relative to the workspace.' },
        content: { type: 'string', description: 'Complete UTF-8 file content.' },
      },
      ['path', 'content'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const rawPath = requiredString(input, 'path');
    const rawContent = input.content;
    if (typeof rawContent !== 'string') throw new ToolError('Argument "content" must be a string.');
    if (rawContent.length > 2_000_000) throw new ToolError('Refusing to write more than 2 MB in one call.');

    const resolved = resolveWorkspacePath(context.workspace, rawPath);
    guardSensitiveWrite(resolved.relative);
    const previous = await fs.promises.readFile(resolved.absolute, 'utf8').catch(() => undefined);
    const diff = simpleUnifiedDiff(previous ?? '', rawContent, resolved.relative);

    await requireApproval(context, {
      action: 'write',
      key: `write:${resolved.relative}`,
      summary: `Write ${rawPath}`,
      detail: `${rawContent.split('\n').length} lines, ${rawContent.length} bytes`,
      diff: diff.slice(0, 12_000),
      risk: 'medium',
    });

    await context.checkpoint?.(resolved.absolute);
    await fs.promises.mkdir(path.dirname(resolved.absolute), { recursive: true });
    await fs.promises.writeFile(resolved.absolute, rawContent, 'utf8');
    return `Wrote ${resolved.relative} (${rawContent.length} bytes, ${rawContent.split('\n').length} lines).`;
  },
};

export const editFileTool: Tool = {
  readOnly: false,
  definition: {
    name: 'edit_file',
    description:
      'Edit an existing file by replacing an exact string. old_string must match exactly once unless replace_all is true. Read the file first, then make focused edits.',
    parameters: objectSchema(
      {
        path: { type: 'string', description: 'File path relative to the workspace.' },
        old_string: { type: 'string', description: 'Exact text to replace (include enough context to be unique).' },
        new_string: { type: 'string', description: 'Replacement text. Empty string deletes the match.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence. Defaults to false.' },
      },
      ['path', 'old_string', 'new_string'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const rawPath = requiredString(input, 'path');
    const oldString = requiredString(input, 'old_string');
    const newString = input.new_string;
    if (typeof newString !== 'string') throw new ToolError('Argument "new_string" must be a string.');
    const replaceAll = optionalBoolean(input, 'replace_all', false);

    const resolved = resolveWorkspacePath(context.workspace, rawPath);
    guardSensitiveWrite(resolved.relative);
    const original = await fs.promises.readFile(resolved.absolute, 'utf8').catch((error: unknown) => {
      throw new ToolError(`Could not read ${rawPath}: ${error instanceof Error ? error.message : String(error)}`);
    });

    let updated = original;
    let count = original.split(oldString).length - 1;
    if (count === 0) {
      const crlfOld = oldString.replace(/\n/g, '\r\n');
      if (original.includes(crlfOld)) {
        const crlfCount = original.split(crlfOld).length - 1;
        if (!replaceAll && crlfCount > 1) {
          throw new ToolError(`old_string matches ${crlfCount} times. Add more context or set replace_all=true.`);
        }
        updated = replaceAll
          ? original.split(crlfOld).join(newString.replace(/\n/g, '\r\n'))
          : (() => {
              const index = original.indexOf(crlfOld);
              return (
                original.slice(0, index) +
                newString.replace(/\n/g, '\r\n') +
                original.slice(index + crlfOld.length)
              );
            })();
        count = crlfCount;
      } else {
        throw new ToolError(
          `old_string was not found in ${rawPath}. Read the file again and copy the exact text, including indentation.`,
        );
      }
    } else {
      if (!replaceAll && count > 1) {
        throw new ToolError(`old_string matches ${count} times in ${rawPath}. Add more context or set replace_all=true.`);
      }
      updated = replaceAll
        ? original.split(oldString).join(newString)
        : (() => {
            const index = original.indexOf(oldString);
            return original.slice(0, index) + newString + original.slice(index + oldString.length);
          })();
    }

    const diff = simpleUnifiedDiff(original, updated, resolved.relative);
    await requireApproval(context, {
      action: 'write',
      key: `write:${resolved.relative}`,
      summary: `Edit ${resolved.relative}`,
      detail: diff.slice(0, 2000),
      diff: diff.slice(0, 12_000),
      risk: 'medium',
    });

    await context.checkpoint?.(resolved.absolute);
    await fs.promises.writeFile(resolved.absolute, updated, 'utf8');
    return truncate(`Updated ${resolved.relative} (${count} replacement${count === 1 ? '' : 's'}).\n\n${diff}`, 20_000);
  },
};

export const globTool: Tool = {
  readOnly: true,
  definition: {
    name: 'glob',
    description:
      'Find files by glob pattern, e.g. "src/**/*.ts", "**/*.test.ts", "package.json". Results are relative to the workspace.',
    parameters: objectSchema(
      {
        pattern: { type: 'string', description: 'Glob pattern.' },
        path: { type: 'string', description: 'Directory to search under. Defaults to the workspace root.' },
        limit: { type: 'number', description: 'Maximum results (default 100, max 500).' },
      },
      ['pattern'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const pattern = requiredString(input, 'pattern');
    const start = optionalString(input, 'path', '.') ?? '.';
    const limit = Math.min(Math.max(Math.floor(optionalNumber(input, 'limit', 100) ?? 100), 1), 500);
    const resolved = resolveWorkspacePath(context.workspace, start);
    const stat = await fs.promises.stat(resolved.absolute).catch(() => undefined);
    if (!stat?.isDirectory()) throw new ToolError(`Not a directory: ${start}`);

    const results: string[] = [];
    for await (const file of walkFiles(context.workspace, resolved.relative)) {
      const relToBase = file.relative === '.' ? '' : path.relative(resolved.relative, file.relative).replace(/\\/g, '/');
      const candidate = relToBase || file.relative;
      if (matchesGlob(candidate, pattern) || matchesGlob(file.relative, pattern)) {
        results.push(relativeTo(context.workspace, file.absolute).replace(/\\/g, '/'));
        if (results.length >= limit) break;
      }
    }
    results.sort();
    if (results.length === 0) return `No files matched ${JSON.stringify(pattern)} under ${resolved.relative}.`;
    return `${results.join('\n')}${results.length >= limit ? `\n… capped at ${limit} results` : ''}`;
  },
};

export const grepTool: Tool = {
  readOnly: true,
  definition: {
    name: 'grep',
    description:
      'Search file contents using a JavaScript regular expression. Returns file:line matches and skips binaries, node_modules and build output.',
    parameters: objectSchema(
      {
        pattern: { type: 'string', description: 'Regular expression to search for.' },
        path: { type: 'string', description: 'File or directory to search. Defaults to the workspace root.' },
        include: { type: 'string', description: 'Optional glob filter, e.g. "**/*.ts".' },
        case_sensitive: { type: 'boolean', description: 'Default false.' },
        max_results: { type: 'number', description: 'Maximum matching lines (default 100, max 500).' },
      },
      ['pattern'],
    ),
  },
  async execute(args, context) {
    const input = recordArgs(args);
    const pattern = requiredString(input, 'pattern', 2000);
    const start = optionalString(input, 'path', '.') ?? '.';
    const include = optionalString(input, 'include');
    const caseSensitive = optionalBoolean(input, 'case_sensitive', false);
    const maxResults = Math.min(Math.max(Math.floor(optionalNumber(input, 'max_results', 100) ?? 100), 1), 500);
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, caseSensitive ? '' : 'i');
    } catch (error) {
      throw new ToolError(`Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
    }

    const resolved = resolveWorkspacePath(context.workspace, start);
    const stat = await fs.promises.stat(resolved.absolute).catch(() => undefined);
    if (!stat) throw new ToolError(`Path not found: ${start}`);

    const files: Array<{ relative: string; absolute: string }> = [];
    if (stat.isFile()) {
      files.push({ relative: resolved.relative, absolute: resolved.absolute });
    } else {
      for await (const file of walkFiles(context.workspace, resolved.relative)) {
        if (include && !matchesGlob(file.relative, include)) continue;
        if (BINARY_EXTENSIONS.has(path.extname(file.absolute).toLowerCase())) continue;
        files.push(file);
      }
    }

    const output: string[] = [];
    for (const file of files) {
      if (output.length >= maxResults) break;
      let buffer: Buffer;
      try {
        const fileStat = await fs.promises.stat(file.absolute);
        if (fileStat.size > 1_500_000) continue;
        buffer = await fs.promises.readFile(file.absolute);
      } catch {
        continue;
      }
      if (isProbablyBinary(file.absolute, buffer)) continue;
      const lines = buffer.toString('utf8').split('\n');
      for (let index = 0; index < lines.length && output.length < maxResults; index += 1) {
        const line = lines[index] ?? '';
        if (line.length > 5000) continue;
        regex.lastIndex = 0;
        if (regex.test(line)) {
          const relative = path.relative(context.workspace, file.absolute).replace(/\\/g, '/');
          output.push(`${relative}:${index + 1}:${truncate(line.trim(), 260, '…')}`);
        }
      }
    }

    if (output.length === 0) return `No matches for /${pattern}/.`;
    return `${output.join('\n')}${output.length >= maxResults ? `\n… capped at ${maxResults} matching lines` : ''}`;
  },
};

export function createFileTools(): Tool[] {
  return [listFilesTool, readFileTool, writeFileTool, editFileTool, globTool, grepTool];
}

export { walkFiles };
