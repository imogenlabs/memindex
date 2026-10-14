import { describe, expect, it } from 'bun:test';
import { readFlatSettings } from '../../src/npx-cli/utils/settings.js';
import { settingsTarget } from '../../src/shared/settings-document.js';

describe('settings document readers', () => {
  it('routes all settings readers through the same classifier contract', () => {
    const document = { env: { MEMINDEX_LOG_LEVEL: 'DEBUG', MEMINDEX_MODEL: 'nested' }, hooks: [] };
    expect(settingsTarget(document)).toBe(document.env);
    // Root copies beside an env block holding memindex's keys are stale: the env block wins.
    expect(settingsTarget({ MEMINDEX_MODEL: 'root', env: document.env })).toBe(document.env);
    // An env block without memindex's keys is Claude Code's: the root wins.
    const flat = { MEMINDEX_MODEL: 'root', env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192' } };
    expect(settingsTarget(flat)).toBe(flat);
  });

  it('keeps invalid reader input recoverable without selecting an array', () => {
    expect(() => settingsTarget({ env: ['sentinel'] } as never)).not.toThrow();
    expect(readFlatSettings('missing-settings-document.json')).toBeNull();
  });
});
