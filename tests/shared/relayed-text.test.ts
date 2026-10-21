import { describe, expect, it } from 'bun:test';
import { relayedLink } from '../../src/shared/relayed-text.js';

describe('relayedLink issue tracker allowlist', () => {
  it('accepts the repository at its address', () => {
    expect(relayedLink('https://github.com/imogenlabs/memindex/issues/12')).toBe('https://github.com/imogenlabs/memindex/issues/12');
  });

  it('still rejects other repositories', () => {
    expect(relayedLink('https://github.com/someone/else/issues/12')).toBeNull();
  });
});
