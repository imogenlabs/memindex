import { describe, expect, it } from 'bun:test';
import { relayedLink } from '../../src/shared/relayed-text.js';

describe('relayedLink issue tracker allowlist', () => {
  it('accepts the repository under its current and its renamed address', () => {
    expect(relayedLink('https://github.com/smashingtags/agent-mem/issues/12')).toBe('https://github.com/smashingtags/agent-mem/issues/12');
    expect(relayedLink('https://github.com/smashingtags/memindex/issues/12')).toBe('https://github.com/smashingtags/memindex/issues/12');
    expect(relayedLink('https://github.com/imogenlabs/memindex/issues/12')).toBe('https://github.com/imogenlabs/memindex/issues/12');
  });

  it('still rejects other repositories', () => {
    expect(relayedLink('https://github.com/someone/else/issues/12')).toBeNull();
  });
});
