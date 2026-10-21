import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(import.meta.dir, '../..');
const SAFE = [1, 11, 0];

function atLeastSafe(version: string): boolean {
  const parts = version.replace(/^[^0-9]*/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((parts[i] ?? 0) !== SAFE[i]) return (parts[i] ?? 0) > SAFE[i]!;
  }
  return true;
}

describe('shell-quote is 1.11.0 or newer everywhere', () => {
  for (const file of ['package.json', 'plugin/package.json']) {
    it(file, () => {
      const pkg = JSON.parse(readFileSync(join(root, file), 'utf8'));
      const declared = pkg.dependencies?.['shell-quote'] ?? pkg.devDependencies?.['shell-quote'];
      expect(declared).toBeDefined();
      expect(atLeastSafe(declared)).toBe(true);
      expect(pkg.overrides['shell-quote']).toBe('$shell-quote');
    });
  }

  it('scripts/build-hooks.js, which writes plugin/package.json', () => {
    const src = readFileSync(join(root, 'scripts/build-hooks.js'), 'utf8');
    const pinned = src.match(/'shell-quote':\s*'([^']+)'/g) ?? [];
    expect(pinned.length).toBeGreaterThan(0);
    for (const line of pinned) {
      const value = line.match(/'shell-quote':\s*'([^']+)'/)![1]!;
      expect(value === '$shell-quote' || atLeastSafe(value)).toBe(true);
    }
  });
});
