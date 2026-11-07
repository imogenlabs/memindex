import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(import.meta.dir, '..', '..');
const INSTALLER_SOURCES = ['src/npx-cli/install/setup-runtime.ts', 'src/npx-cli/install/error-taxonomy.ts', '.github/workflows/windows.yml'];

describe('installer commands that are piped into a shell fetch over https', () => {
  for (const file of INSTALLER_SOURCES) {
    it(`${file} names a scheme on every downloaded script`, () => {
      const source = readFileSync(join(ROOT, file), 'utf8');
      const downloads = [...source.matchAll(/\b(?:irm|curl -fsSL)\s+(\S+)/g)].map(match => match[1]);
      expect(downloads.length).toBeGreaterThan(0);
      expect(downloads.filter(url => !url.startsWith('https://'))).toEqual([]);
    });
  }
});
