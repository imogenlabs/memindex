import { describe, expect, it } from 'bun:test';
import { shouldYieldIdleSlot } from '../../src/services/worker/SessionManager.js';

describe('idle observer slot release', () => {
  it('yields the slot only when nothing is claimed and another session is waiting', () => {
    expect(shouldYieldIdleSlot(0, 1)).toBe(true);
    expect(shouldYieldIdleSlot(0, 0)).toBe(false);
  });

  it('never yields while the model is still answering a claimed batch', () => {
    expect(shouldYieldIdleSlot(3, 2)).toBe(false);
  });
});
