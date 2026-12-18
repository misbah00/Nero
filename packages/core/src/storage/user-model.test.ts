import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserModelService } from '../memory/user-model-service.js';
import { NeroDatabase } from './database.js';
import { UserModelStore, parseUserModelMarkdown, renderUserModelMarkdown } from './user-model.js';

let home: string;
let db: NeroDatabase;
let file: string;
let store: UserModelStore;
let service: UserModelService;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'nero-user-model-'));
  db = new NeroDatabase(':memory:');
  file = path.join(home, 'USER.md');
  store = new UserModelStore(db, file);
  service = new UserModelService(store);
});

afterEach(() => {
  db.db.close();
  rmSync(home, { recursive: true, force: true });
});

describe('UserModelStore two-way sync', () => {
  it('imports manual USER.md edits into SQLite and preserves them on later saves', () => {
    service.rememberFact('Initial fact');

    writeFileSync(
      file,
      [
        '# Nero · User Model',
        '',
        '> human note in the header is ignored',
        '',
        '**Name:** Nara',
        '',
        'Indonesian security researcher.',
        '',
        '## Communication style',
        '',
        '- Prefers Indonesian _(confidence 90%)_',
        '- Writes short prompts',
        '',
        '## Facts',
        '',
        '- Initial fact _(confidence 95%)_',
        '- Manually added fact',
        '',
        '## Custom notes',
        '',
        '- Kept in facts',
        '',
        '_Updated 2020-01-01T00:00:00.000Z_',
        '',
      ].join('\n'),
    );

    const imported = service.get();
    expect(imported.name).toBe('Nara');
    expect(imported.summary).toBe('Indonesian security researcher.');
    expect(imported.communication.map((note) => [note.text, note.confidence])).toEqual([
      ['Prefers Indonesian', 0.9],
      ['Writes short prompts', 1],
    ]);
    expect(imported.facts.map((note) => note.text)).toEqual([
      'Initial fact',
      'Manually added fact',
      'Kept in facts',
    ]);
    expect(imported.facts.find((note) => note.text === 'Initial fact')?.confidence).toBe(0.95);
    expect(imported.updatedAt).not.toBe('2020-01-01T00:00:00.000Z');

    const rendered = readFileSync(file, 'utf8');
    expect(rendered).toContain('**Name:** Nara');
    expect(rendered).toContain('- Writes short prompts _(confidence 100%)_');

    service.rememberFact('Another fact later');
    const finalModel = service.get();
    expect(finalModel.facts.map((note) => note.text)).toContain('Manually added fact');
    expect(finalModel.facts.map((note) => note.text)).toContain('Another fact later');
    expect(readFileSync(file, 'utf8')).toContain('Manually added fact');
  });

  it('merges extraction over manual edits without overwriting them', () => {
    service.rememberFact('Existing fact');
    const edited = readFileSync(file, 'utf8').replace(
      '## Facts',
      '## Communication style\n\n- Prefers Indonesian _(confidence 80%)_\n\n## Facts',
    );
    writeFileSync(file, edited);

    const updated = service.applyExtraction({ techStack: ['Rust'], facts: ['Extracted fact'] });
    expect(updated.communication.map((note) => note.text)).toEqual(['Prefers Indonesian']);
    expect(updated.techStack.map((note) => note.text)).toEqual(['Rust']);
    expect(updated.facts.map((note) => note.text)).toEqual(['Existing fact', 'Extracted fact']);
    expect(readFileSync(file, 'utf8')).toContain('Prefers Indonesian');
  });

  it('parses rendered markdown back into the same model content', () => {
    service.save({
      version: 1,
      name: 'Nara',
      summary: 'Line one\nLine two',
      communication: [{ text: 'Prefers Indonesian', confidence: 0.9, updatedAt: '2026-01-01T00:00:00.000Z' }],
      codingPreferences: [{ text: 'Uses `pnpm`', confidence: 0.7, updatedAt: '2026-01-01T00:00:00.000Z' }],
      techStack: [{ text: 'TypeScript', confidence: 1, updatedAt: '2026-01-01T00:00:00.000Z' }],
      goals: [{ text: 'Ship reports', confidence: 0.8, updatedAt: '2026-01-01T00:00:00.000Z' }],
      habits: [{ text: 'Reads code first', confidence: 0.75, updatedAt: '2026-01-01T00:00:00.000Z' }],
      facts: [{ text: 'Uses Arch Linux', confidence: 0.7, updatedAt: '2026-01-01T00:00:00.000Z' }],
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const parsed = parseUserModelMarkdown(readFileSync(file, 'utf8'));
    expect(parsed.name).toBe('Nara');
    expect(parsed.summary).toBe('Line one\nLine two');
    expect(parsed.communication[0]).toMatchObject({ text: 'Prefers Indonesian', confidence: 0.9 });
    expect(parsed.codingPreferences[0]).toMatchObject({ text: 'Uses `pnpm`', confidence: 0.7 });
    expect(parsed.facts[0]).toMatchObject({ text: 'Uses Arch Linux', confidence: 0.7 });
  });

  it('regenerates a deleted USER.md from SQLite', () => {
    service.rememberFact('Persist me');
    rmSync(file);
    expect(existsSync(file)).toBe(false);

    const model = service.get();
    expect(model.facts.map((note) => note.text)).toEqual(['Persist me']);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('Persist me');
  });

  it('normalizes header-only edits without growing history', () => {
    service.rememberFact('Stable fact');
    const historyBefore = service.history().length;
    const current = service.get();
    writeFileSync(file, readFileSync(file, 'utf8').replace('synced both ways.', 'edited header text.'));

    const model = service.get();
    expect(model.facts.map((note) => note.text)).toEqual(['Stable fact']);
    expect(service.history()).toHaveLength(historyBefore);
    expect(readFileSync(file, 'utf8')).toBe(renderUserModelMarkdown(model));
  });

  it('treats an emptied USER.md as clearing the model and then stays stable', () => {
    service.rememberFact('Remove me');
    writeFileSync(file, '');

    expect(service.get().facts).toEqual([]);
    expect(service.isEmpty()).toBe(true);
    const historyAfterClear = service.history().length;
    service.get();
    expect(service.history()).toHaveLength(historyAfterClear);
  });


  it('saves edited USER.md markdown through saveMarkdown', () => {
    service.rememberFact('Old fact');
    const current = service.markdown();
    const edited = current
      .replace('- Old fact _(confidence 95%)_', '- Old fact _(confidence 95%)_\n- GUI edited fact _(confidence 100%)_')
      .replace(/\n_Updated/, '\n## Tech stack\n\n- TypeScript _(confidence 90%)_\n\n_Updated');

    const saved = service.saveMarkdown(edited);
    expect(saved.facts.map((note) => note.text)).toEqual(['Old fact', 'GUI edited fact']);
    expect(saved.techStack.map((note) => note.text)).toEqual(['TypeScript']);
    expect(readFileSync(file, 'utf8')).toContain('GUI edited fact');
    expect(service.saveMarkdown(service.markdown())).toEqual(saved);
  });

  it('coalesces indented continuation lines and plain lines inside sections', () => {
    writeFileSync(
      file,
      [
        '# Nero · User Model',
        '',
        '## Facts',
        '',
        '- Works from a long artifact path',
        '  under loot/target/',
        'Plain manually typed fact',
        '',
      ].join('\n'),
    );

    const model = service.get();
    expect(model.facts.map((note) => note.text)).toEqual([
      'Works from a long artifact path under loot/target/',
      'Plain manually typed fact',
    ]);
  });
});
