import { describe, expect, it, spyOn } from 'bun:test';
import * as spawner from '../../src/services/worker-spawner.js';
import { ensureWorkerStarted } from '../../src/services/worker-service.js';

describe('worker start wait policy', () => {
  it('keeps direct hook starts bounded and opts CLI starts into extended waiting', async () => {
    const start = spyOn(spawner, 'ensureWorkerStarted').mockResolvedValue('warming');
    try {
      expect(await ensureWorkerStarted(38777)).toBe('warming');
      expect(start.mock.calls[0][2]?.waitWhileInitializing).toBe(false);
      expect(await ensureWorkerStarted(38777, true)).toBe('warming');
      expect(start.mock.calls[1][2]?.waitWhileInitializing).toBe(true);
    } finally { start.mockRestore(); }
  });
});
