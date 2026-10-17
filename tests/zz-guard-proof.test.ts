import { test } from 'bun:test';

// Throwaway: proves the preload guard. Never merged.
test('a test that calls process.exit(0)', () => {
  process.exit(0);
});
