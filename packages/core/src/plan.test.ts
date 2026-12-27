import { describe, expect, it } from 'vitest';
import { extractPlanSteps, splitPlanSection } from './plan.js';

describe('extractPlanSteps', () => {
  it('returns the numbered steps under a ## Plan heading', () => {
    const text = ['## Plan', '', '1. Read the file.', '2. Patch the bug.', '3. Run tests.'].join('\n');
    expect(extractPlanSteps(text)).toEqual(['Read the file.', 'Patch the bug.', 'Run tests.']);
  });

  it('ignores a single bullet (needs at least two steps)', () => {
    expect(extractPlanSteps('## Plan\n1. Only one step.')).toEqual([]);
  });

  it('stops at the next heading', () => {
    const text = ['## Plan', '1. Step one.', '2. Step two.', '', '## Notes', 'extra'].join('\n');
    expect(extractPlanSteps(text)).toEqual(['Step one.', 'Step two.']);
  });
});

describe('splitPlanSection', () => {
  it('removes the plan block and keeps the surrounding prose', () => {
    const text = ['Intro line.', '', '## Plan', '', '1. Read the file.', '2. Patch the bug.', '', 'Outro line.'].join(
      '\n',
    );
    const split = splitPlanSection(text);
    expect(split.steps).toEqual(['Read the file.', 'Patch the bug.']);
    expect(split.body).toBe('Intro line.\n\nOutro line.');
  });

  it('returns an empty body when the reply is only a plan', () => {
    const split = splitPlanSection('## Plan\n\n1. First.\n2. Second.');
    expect(split.steps).toEqual(['First.', 'Second.']);
    expect(split.body).toBe('');
  });

  it('leaves replies without a plan untouched', () => {
    const split = splitPlanSection('Just an answer.\n\nWith two paragraphs.');
    expect(split.steps).toEqual([]);
    expect(split.body).toBe('Just an answer.\n\nWith two paragraphs.');
  });

  it('handles CRLF input and bold headings', () => {
    const text = 'Before\r\n\r\n**Plan**\r\n\r\n1. One\r\n2. Two\r\n\r\nAfter';
    const split = splitPlanSection(text);
    expect(split.steps).toEqual(['One', 'Two']);
    expect(split.body).toBe('Before\n\nAfter');
  });
});
