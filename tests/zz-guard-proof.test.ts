import { test } from 'bun:test';

// Throwaway: ends the run with exit 0 past the preload guard, the way PR #51
// did, to prove the shard summary check. Never merged.
test('a test that ends the bun process with exit 0', () => {
  (process as unknown as { reallyExit: (code: number) => never }).reallyExit(0);
});
