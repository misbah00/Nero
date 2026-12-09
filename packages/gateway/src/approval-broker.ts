import type { ApprovalHandler, ApprovalRequest } from '@nero/core';

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

/**
 * Lets a chat user approve or deny a pending tool action by replying
 * "yes" or "no". One pending approval per conversation at a time.
 */
export class ApprovalBroker {
  private readonly pending = new Map<string, PendingApproval>();

  constructor(
    private readonly options: {
      timeoutMs?: number;
      notify: (key: string, request: ApprovalRequest) => Promise<void>;
    },
  ) {}

  handler(key: string): ApprovalHandler {
    return async (request) => {
      await this.cancel(key, false);
      await this.options.notify(key, request);
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          const entry = this.pending.get(key);
          if (!entry) return;
          this.pending.delete(key);
          entry.resolve(false);
        }, this.options.timeoutMs ?? 5 * 60_000);
        timer.unref?.();
        this.pending.set(key, { request, resolve, timer });
      });
    };
  }

  /** Returns true when the message was consumed as an approval reply. */
  async resolveFromMessage(key: string, text: string): Promise<boolean> {
    const entry = this.pending.get(key);
    if (!entry) return false;
    const answer = text.trim().toLowerCase();
    if (['y', 'yes', 'approve', 'ok', 'allow', '1'].includes(answer)) {
      this.pending.delete(key);
      clearTimeout(entry.timer);
      entry.resolve(true);
      return true;
    }
    if (['n', 'no', 'deny', 'cancel', 'stop', '0'].includes(answer)) {
      this.pending.delete(key);
      clearTimeout(entry.timer);
      entry.resolve(false);
      return true;
    }
    return false;
  }

  has(key: string): boolean {
    return this.pending.has(key);
  }

  async cancel(key: string, approved = false): Promise<boolean> {
    const entry = this.pending.get(key);
    if (!entry) return false;
    this.pending.delete(key);
    clearTimeout(entry.timer);
    entry.resolve(approved);
    return true;
  }

  cancelAll(): void {
    for (const [key, entry] of this.pending) {
      this.pending.delete(key);
      clearTimeout(entry.timer);
      entry.resolve(false);
    }
  }
}
