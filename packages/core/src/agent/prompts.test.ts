import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, type PromptContext } from './prompts.js';

function context(overrides: Partial<PromptContext> = {}): PromptContext {
  return {
    mode: 'build',
    workspace: '/tmp/ws',
    model: 'openai/gpt-4o-mini',
    source: { channel: 'cli' },
    timezone: 'UTC',
    userModel: '',
    memories: '',
    skills: '',
    projectInstructions: '',
    toolNames: ['read_file'],
    ...overrides,
  };
}

describe('buildSystemPrompt verbosity', () => {
  it('omits the concise contract by default', () => {
    const prompt = buildSystemPrompt(context());
    expect(prompt).not.toContain('Answer style: CONCISE');
    expect(prompt).toContain('Keep answers concise but complete');
  });

  it('injects the concise contract when verbosity is concise', () => {
    const prompt = buildSystemPrompt(context({ verbosity: 'concise' }));
    expect(prompt).toContain('## Answer style: CONCISE');
    expect(prompt).toContain('Lead with the verdict');
    expect(prompt).toContain('say "untested"');
  });

  it('keeps the concise contract in plan mode too', () => {
    const prompt = buildSystemPrompt(context({ mode: 'plan', verbosity: 'concise' }));
    expect(prompt).toContain('## Active mode: PLAN');
    expect(prompt).toContain('## Answer style: CONCISE');
  });
});
