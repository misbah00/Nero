import { describe, it, expect } from 'vitest';
import { sanitizeChildEnv, detectDestructive, isSecretEnvKey } from './shell-hygiene.js';

describe('shell hygiene env sanitization', () => {
  it('strips provider and host secrets while keeping toolchain env', () => {
    const env = {
      PATH: '/usr/bin:/bin',
      HOME: '/home/nara',
      TERM: 'dumb',
      OPENAI_API_KEY: 'sk-live-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      GITHUB_TOKEN: 'ghp_abcdefghijklmnopqrstuvwxyz',
      TELEGRAM_BOT_TOKEN: '123:ABC',
      NERO_API_TOKEN: 'tok',
      MY_CUSTOM_SECRET: 'internal',
      AWS_SECRET_ACCESS_KEY: 'aws',
      HTTP_PROXY: 'http://127.0.0.1:8788',
      NERO_SESSION_ID: 'ses_1',
      NERO_WORKSPACE: '/home/nara/nero',
    };
    const out = sanitizeChildEnv(env, { NERO_SESSION_ID: 'ses_2', TERM: 'dumb' });
    expect(out.PATH).toBe('/usr/bin:/bin');
    expect(out.HOME).toBe('/home/nara');
    expect(out.HTTP_PROXY).toBe('http://127.0.0.1:8788');
    expect(out.NERO_WORKSPACE).toBe('/home/nara/nero');
    expect(out.NERO_SESSION_ID).toBe('ses_2');
    for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'TELEGRAM_BOT_TOKEN', 'NERO_API_TOKEN', 'MY_CUSTOM_SECRET', 'AWS_SECRET_ACCESS_KEY']) {
      expect(out).not.toHaveProperty(key);
    }
  });

  it('detects secret-shaped values and keys', () => {
    expect(isSecretEnvKey('SOME_VAR', 'sk-abcdefghijklmnopqrst')).toBe(true);
    expect(isSecretEnvKey('PLAIN_VAR', 'hello')).toBe(false);
    expect(isSecretEnvKey('DATABASE_PASSWORD', 'x')).toBe(true);
  });
});

describe('destructive command detection', () => {
  it('flags recursive delete, SQL drops, disk writes and sqlmap os-shell', () => {
    expect(detectDestructive('rm -rf loot/old')?.reason).toMatch(/delete/);
    expect(detectDestructive('mysql -e "DROP TABLE users"')?.reason).toMatch(/database/);
    expect(detectDestructive('sqlmap -u https://x --os-shell')?.reason).toMatch(/sqlmap/);
    expect(detectDestructive('dd if=/dev/zero of=/dev/sdb')?.reason).toMatch(/disk/);
  });

  it('ignores read-only commands', () => {
    expect(detectDestructive('git status --short')).toBeNull();
    expect(detectDestructive('npm run typecheck')).toBeNull();
    expect(detectDestructive('curl -I https://example.com')).toBeNull();
  });
});
