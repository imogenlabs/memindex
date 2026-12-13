import { describe, expect, it } from 'bun:test';
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeTree } from '../../src/shared/safe-remove.js';

// npx memindex 1.8.4 stopped at start with 'Dynamic require of "./impl/format" is not supported':
// bundling jsonc-parser's default UMD build into the ESM command-line bundle left run-time
// requires of its own files. This bundles the commented-JSON helper the same way (ESM, Node)
// and runs it under Node.
describe('the commented-JSON helper survives ESM bundling', () => {
  it('parses commented JSON from an ESM bundle run by Node', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'commented-json-bundle-'));
    try {
      const entry = join(dir, 'entry.ts');
      writeFileSync(entry, `import { parseCommentedJson } from ${JSON.stringify(resolve(import.meta.dir, '../../src/shared/commented-json.ts'))};\nconsole.log(JSON.stringify(parseCommentedJson('{ // note\\n "a": 1 }')));\n`);
      const out = join(dir, 'bundle.mjs');
      await build({ entryPoints: [entry], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node18', logLevel: 'silent' });
      const child = Bun.spawnSync(['node', out], { stdout: 'pipe', stderr: 'pipe' });
      expect(child.stderr.toString()).not.toContain('Dynamic require');
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(child.stdout.toString().trim())).toEqual({ a: 1 });
    } finally {
      removeTree(dir, tmpdir());
    }
  }, 60_000);
});
