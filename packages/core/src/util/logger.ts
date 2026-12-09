import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export class Logger {
  constructor(
    private readonly options: {
      level?: LogLevel;
      file?: string;
      stderr?: boolean;
      scope?: string;
    } = {},
  ) {}

  child(scope: string): Logger {
    return new Logger({ ...this.options, scope });
  }

  private write(level: LogLevel, message: string, meta?: unknown): void {
    const threshold = LEVEL_ORDER[this.options.level ?? 'info'];
    if (LEVEL_ORDER[level] < threshold) return;

    const timestamp = new Date().toISOString();
    const scope = this.options.scope ? ` [${this.options.scope}]` : '';
    let line = `${timestamp} ${level.toUpperCase()}${scope} ${message}`;
    if (meta !== undefined) {
      try {
        line += ` ${JSON.stringify(meta)}`;
      } catch {
        line += ' [unserializable metadata]';
      }
    }

    if (this.options.file) {
      try {
        fs.mkdirSync(path.dirname(this.options.file), { recursive: true });
        fs.appendFileSync(this.options.file, `${line}\n`);
      } catch {
        // Logging must never crash the agent.
      }
    }

    const stderr = this.options.stderr ?? process.env.NERO_LOG_STDERR === '1';
    if (stderr && level !== 'debug') {
      process.stderr.write(`${line}\n`);
    }
  }

  debug(message: string, meta?: unknown): void {
    this.write('debug', message, meta);
  }

  info(message: string, meta?: unknown): void {
    this.write('info', message, meta);
  }

  warn(message: string, meta?: unknown): void {
    this.write('warn', message, meta);
  }

  error(message: string, meta?: unknown): void {
    this.write('error', message, meta);
  }
}

export function createLogger(options: { level?: LogLevel; file?: string; stderr?: boolean } = {}): Logger {
  return new Logger(options);
}
