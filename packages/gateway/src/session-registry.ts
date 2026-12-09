import fs from 'node:fs';
import path from 'node:path';
import type { Logger, Mode } from '@nero/core';

export interface ChannelSession {
  sessionId: string;
  mode: Mode;
  model?: string;
}

interface StateFile {
  version: 1;
  channels: Record<string, ChannelSession>;
}

/**
 * Maps a stable conversation key (telegram chat id, discord channel id) to a
 * Nero session so messaging conversations survive gateway restarts.
 */
export class SessionRegistry {
  private readonly channels: Record<string, ChannelSession> = {};

  constructor(
    private readonly file: string,
    private readonly logger: Logger,
  ) {
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StateFile>;
        if (parsed.channels && typeof parsed.channels === 'object') {
          for (const [key, value] of Object.entries(parsed.channels)) {
            if (value && typeof value.sessionId === 'string' && (value.mode === 'build' || value.mode === 'plan')) {
              this.channels[key] = { sessionId: value.sessionId, mode: value.mode, model: value.model };
            }
          }
        }
      }
    } catch (error) {
      this.logger.warn('Could not read gateway session registry', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  get(key: string): ChannelSession | undefined {
    return this.channels[key];
  }

  set(key: string, value: ChannelSession): void {
    this.channels[key] = value;
    this.persist();
  }

  update(key: string, patch: Partial<ChannelSession>): ChannelSession | undefined {
    const current = this.channels[key];
    if (!current) return undefined;
    this.channels[key] = { ...current, ...patch };
    this.persist();
    return this.channels[key];
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${JSON.stringify({ version: 1, channels: this.channels }, null, 2)}\n`, {
        mode: 0o600,
      });
    } catch (error) {
      this.logger.warn('Could not persist gateway session registry', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
