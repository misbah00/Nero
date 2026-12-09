/** Rough token estimate. Good enough for context budgeting without a tokenizer. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.8);
}

export function truncate(text: string, maxChars: number, marker = '\n… [truncated]'): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= marker.length) return text.slice(0, Math.max(0, maxChars));
  return text.slice(0, maxChars - marker.length) + marker;
}

export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor((maxChars - 20) / 2);
  return `${text.slice(0, half)}\n… [truncated] …\n${text.slice(-half)}`;
}

/** Keep only the last `maxLines` lines; useful for streaming terminal output. */
export function tailLines(text: string, maxLines: number): string {
  const lines = text.split('\n');
  if (lines.length <= maxLines) return text;
  return `… ${lines.length - maxLines} earlier lines hidden …\n${lines.slice(-maxLines).join('\n')}`;
}

export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```$/);
  if (fenced?.[1]) return fenced[1].trim();
  return trimmed;
}

/** Extract the first balanced JSON object from an LLM response. */
export function extractJson<T = unknown>(text: string): T | undefined {
  const cleaned = stripCodeFences(text);
  const candidates = [cleaned];

  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as T;
    } catch {
      // try next
    }
  }
  return undefined;
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'skill';
}

export function titleFromPrompt(prompt: string, maxLength = 64): string {
  const firstLine = prompt
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return 'New conversation';
  const cleaned = firstLine.replace(/^[#>*\-]+\s*/, '');
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

/** Split long messages for channels such as Telegram and Discord. */
export function splitMessage(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLength) {
    let cut = remaining.lastIndexOf('\n', maxLength);
    if (cut < maxLength * 0.5) cut = maxLength;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n+/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function simpleTitleFromMessages(messages: { role: string; content: string }[]): string {
  const firstUser = messages.find((message) => message.role === 'user');
  return titleFromPrompt(firstUser?.content ?? 'New conversation');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}
