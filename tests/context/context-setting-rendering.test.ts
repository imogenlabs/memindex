import { afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import path from 'path';
import { paths } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { loadContextConfig } from '../../src/services/context/ContextConfigLoader.js';
import { renderAgentTimeline } from '../../src/services/context/sections/TimelineRenderer.js';
import { renderHumanContextEconomics } from '../../src/services/context/formatters/HumanFormatter.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { Observation, TokenEconomics } from '../../src/services/context/types.js';

const roots: string[] = [];
beforeAll(() => { ModeManager.getInstance().loadMode('code'); });
afterEach(() => {
  for (const root of roots.splice(0)) removeTree(root, process.cwd());
});

function config(overrides: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(process.cwd(), '.tmp-context-'));
  roots.push(root);
  const settingsPath = path.join(root, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify(overrides));
  const settingsPathSpy = spyOn(paths, 'settings').mockReturnValue(settingsPath);
  try {
    return loadContextConfig();
  } finally {
    settingsPathSpy.mockRestore();
  }
}

const economics: TokenEconomics = {
  totalObservations: 2, totalReadTokens: 100, totalDiscoveryTokens: 500, savings: 400, savingsPercent: 80,
};
const savingsLine = (overrides: Record<string, string> = {}) =>
  renderHumanContextEconomics(economics, config(overrides)).find(line => line.includes('Estimated savings:'));

describe('context settings reach rendered output', () => {
  it('MEMINDEX_CONTEXT_FULL_FIELD renders narrative by default and facts when overridden', () => {
    const observation: Observation = {
      id: 42, memory_session_id: 'test', type: 'discovery', title: 'A useful finding', subtitle: null,
      narrative: 'Narrative detail belongs here.', facts: '["First fact detail.","Second fact detail."]',
      concepts: '[]', files_read: '[]', files_modified: '[]', discovery_tokens: 500,
      created_at: '2026-09-16T12:00:00.000Z', created_at_epoch: Date.parse('2026-09-16T12:00:00.000Z'),
    };
    const render = (overrides: Record<string, string> = {}) => renderAgentTimeline(
      [{ type: 'observation', data: observation }], new Set([42]), config(overrides),
    ).join('\n');
    expect(config().fullObservationField).toBe('narrative');
    expect(render()).toContain('Narrative detail belongs here.');
    expect(render()).not.toContain('First fact detail.');
    const facts = render({ MEMINDEX_CONTEXT_FULL_FIELD: 'facts' });
    expect(facts).toContain('First fact detail.');
    expect(facts).toContain('Second fact detail.');
    expect(facts).not.toContain('Narrative detail belongs here.');
  });

  it('MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT hides the amount by default and renders it when overridden', () => {
    expect(config().showSavingsAmount).toBe(false);
    expect(savingsLine()).toContain('80% estimated reduction');
    expect(savingsLine()).not.toContain('400 tokens');
    expect(savingsLine({ MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT: 'true' })).toContain('400 tokens (80% estimated reduction)');
  });

  it('MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT renders the percent by default and hides the savings line when overridden', () => {
    expect(config().showSavingsPercent).toBe(true);
    expect(savingsLine()).toContain('80% estimated reduction');
    expect(savingsLine({ MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT: 'false' })).toBeUndefined();
    expect(savingsLine({
      MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT: 'false', MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT: 'true',
    })).toContain('400 tokens');
    expect(savingsLine({
      MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT: 'false', MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT: 'true',
    })).not.toContain('%');
  });
});

it('explains the assumption whenever human context shows estimated savings', () => {
  const text = renderHumanContextEconomics(economics, config()).join('\n');
  expect(text).toContain('Estimated savings assume that reading each note replaces repeating the work recorded for it.');
  expect(text).not.toContain('reduction from reuse');
});
