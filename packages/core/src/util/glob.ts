import path from 'node:path';

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/** Convert a practical subset of glob syntax to a RegExp. */
export function globToRegExp(glob: string): RegExp {
  let pattern = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  if (pattern.startsWith('/')) pattern = pattern.slice(1);
  const matchBasename = !pattern.includes('/');

  let regex = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? '';
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          regex += '(?:[^/]+/)*';
        } else {
          regex += '.*';
        }
      } else {
        regex += '[^/]*';
      }
    } else if (char === '?') {
      regex += '[^/]';
    } else if (char === '{') {
      const end = pattern.indexOf('}', index);
      if (end > index) {
        const options = pattern
          .slice(index + 1, end)
          .split(',')
          .map((option) => escapeRegex(option));
        regex += `(?:${options.join('|')})`;
        index = end;
      } else {
        regex += '\\{';
      }
    } else if (char === '[') {
      const end = pattern.indexOf(']', index);
      if (end > index) {
        regex += pattern.slice(index, end + 1);
        index = end;
      } else {
        regex += '\\[';
      }
    } else {
      regex += escapeRegex(char);
    }
  }

  const prefix = matchBasename ? '(?:.*/)?' : '';
  return new RegExp(`^${prefix}${regex}$`);
}

export function matchesGlob(relativePath: string, glob: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  if (globToRegExp(glob).test(normalized)) return true;
  // Also allow directory prefix patterns such as src/**.
  if (glob.endsWith('/**')) {
    const prefix = glob.slice(0, -3);
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  }
  return false;
}

export function ensurePosix(relativePath: string): string {
  return relativePath.split(path.sep).join('/');
}
