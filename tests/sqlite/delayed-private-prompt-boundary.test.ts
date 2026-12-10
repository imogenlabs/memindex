// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

describe('delayed private prompt event ordering', () => {
  it('preserves the historical private boundary without replacing a later public boundary', () => {
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    try {
      const sid = store.createSDKSession('delayed-private', 'fixture', '');
      store.saveUserPrompt('delayed-private', 1, 'first public', sid, undefined, undefined, 50);
      store.saveUserPrompt('delayed-private', 2, 'newer public', sid, undefined, undefined, 200);
      expect(store.savePrivatePromptTurn('delayed-private', sid, 100)).toBe(3);
      expect(store.getPromptNumberFromUserPrompts('delayed-private', sid, 300)).toBe(2);
      expect(store.getPromptNumberFromUserPrompts('delayed-private', sid, 150)).toBe(3);
      expect(store.getUserPrompt('delayed-private', 3, sid)).toBe('');
      expect(store.db.query('SELECT prompt_number, created_at_epoch FROM private_prompt_turns').all())
        .toEqual([{ prompt_number: 3, created_at_epoch: 100 }]);
      // Allocation still advances past every stored number; it must not reuse private #3.
      expect(store.saveNativeUserPrompt('delayed-private', sid, 'next-public', 'next public', 'next public', 400).promptNumber).toBe(4);
      expect(store.savePrivatePromptTurn('delayed-private', sid, 500)).toBe(5);
      expect(store.getPromptNumberFromUserPrompts('delayed-private', sid, 600)).toBe(5);
      expect(store.getPromptNumberFromUserPrompts('delayed-private', sid, 600, { includePrivateTurns: false })).toBe(4);
    } finally { store.close(); }
  });
});
