// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

describe('prompt turn boundary clock', () => {
  it('stores a public prompt and a private turn on the same clock', () => {
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    const at = 1_700_000_000_000;
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const id = store.createSDKSession('boundary-clock', 'fixture', '', undefined, 'hermes');
      store.saveUserPrompt('boundary-clock', 1, 'repeat me', id);
      expect(store.latestPromptTurnBoundaryAt(id)).toBe(at);
      clock.mockReturnValue(at + 10);
      store.savePrivatePromptTurn('boundary-clock', id, undefined);
      expect(store.latestPromptTurnBoundaryAt(id)).toBe(at + 10);
    } finally {
      clock.mockRestore();
      store.close();
    }
  });
});
