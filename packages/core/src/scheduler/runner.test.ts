import { describe, expect, it } from 'vitest';
import { humanizeCron, nextRunFor, validateCron } from './runner.js';

describe('cron helpers', () => {
  it('validates good and bad expressions', () => {
    expect(() => validateCron('0 8 * * *', 'UTC')).not.toThrow();
    expect(() => validateCron('*/15 * * * *', 'Europe/Berlin')).not.toThrow();
    expect(() => validateCron('not a cron', 'UTC')).toThrow();
  });

  it('computes the next run in a timezone', () => {
    const next = nextRunFor('0 9 * * *', 'UTC');
    expect(next).toBeTruthy();
    const date = new Date(next as string);
    expect(date.getUTCHours()).toBe(9);
    expect(date.getUTCMinutes()).toBe(0);
  });

  it('humanizes common expressions', () => {
    expect(humanizeCron('* * * * *')).toBe('Every minute');
    expect(humanizeCron('30 * * * *')).toBe('Every hour at :30');
    expect(humanizeCron('0 8 * * *')).toBe('Every day at 08:00');
    expect(humanizeCron('0 9 * * 1')).toBe('Weekly (day 1) at 09:00');
    expect(humanizeCron('*/5 * * * *')).toBe('Every 5 minutes');
  });
});
