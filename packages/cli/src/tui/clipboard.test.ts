import { describe, expect, it } from 'vitest';
import { copyToClipboard, osc52Sequence, type ClipboardWriter } from './clipboard.js';

function fakeStdout(isTTY: boolean): ClipboardWriter & { output: string[] } {
  const output: string[] = [];
  return {
    isTTY,
    output,
    write(chunk: string) {
      output.push(chunk);
      return true;
    },
  };
}

describe('clipboard', () => {
  it('encodes OSC 52 payloads as base64', () => {
    expect(osc52Sequence('hi')).toBe('\u001b]52;c;aGk=\u0007');
    expect(osc52Sequence('halo 👋')).toBe(
      `\u001b]52;c;${Buffer.from('halo 👋').toString('base64')}\u0007`,
    );
  });

  it('uses the first native clipboard command that succeeds', async () => {
    const calls: string[] = [];
    const stdout = fakeStdout(true);
    const copied = await copyToClipboard('result', {
      platform: 'linux',
      env: {},
      stdout,
      run: async (command) => {
        calls.push(command);
        return command === 'xsel';
      },
    });

    expect(copied).toBe(true);
    expect(calls).toEqual(['xclip', 'xsel']);
    expect(stdout.output).toEqual([]);
  });

  it('falls back to OSC 52 when no native tool works', async () => {
    const stdout = fakeStdout(true);
    const copied = await copyToClipboard('result', {
      platform: 'linux',
      env: {},
      stdout,
      run: async () => false,
    });

    expect(copied).toBe(true);
    expect(stdout.output).toEqual([osc52Sequence('result')]);
  });

  it('reports failure when there is no native tool and no TTY', async () => {
    const stdout = fakeStdout(false);
    const copied = await copyToClipboard('result', {
      platform: 'linux',
      env: {},
      stdout,
      run: async () => false,
    });

    expect(copied).toBe(false);
    expect(stdout.output).toEqual([]);
  });
});
