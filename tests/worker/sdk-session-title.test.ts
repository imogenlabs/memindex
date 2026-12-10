import { describe, expect, it } from 'bun:test';
import { buildHardenedSdkOptions, SDK_SESSION_TITLES } from '../../src/sdk/hardened-options.js';

describe('buildHardenedSdkOptions fixed session titles', () => {
  it('sets a fixed title for Observer sessions', () => {
    const opts = buildHardenedSdkOptions({
      source: 'Observer',
      model: 'claude-haiku-4-5',
      env: {},
      pathToClaudeCodeExecutable: '/mock/claude',
    });
    expect(opts.title).toBe(SDK_SESSION_TITLES.Observer);
    expect(opts.title).toBe('memindex observer');
  });

  it('sets a fixed title for KnowledgeAgent sessions', () => {
    const opts = buildHardenedSdkOptions({
      source: 'KnowledgeAgent',
      model: 'claude-haiku-4-5',
      env: {},
      pathToClaudeCodeExecutable: '/mock/claude',
    });
    expect(opts.title).toBe(SDK_SESSION_TITLES.KnowledgeAgent);
    expect(opts.title).toBe('memindex knowledge agent');
  });
});
