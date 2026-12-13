import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// npm ci compiles several tree-sitter grammars at once. Each node-gyp build downloaded Node's
// headers into the same ~/.cache/node-gyp folder, and a build that read them while another was
// still unpacking failed with "napi_typeof was not declared" (12 Dec 2026, twice). Every Linux
// and macOS install now builds against the headers that ship with the runner's own Node.
const workflows = ['ci.yml', 'macos.yml', 'plugin-bundles.yml'];

describe('native add-ons build against the runner Node headers', () => {
  for (const file of workflows) {
    it(`${file}: every npm ci sets npm_config_nodedir to this Node's install`, () => {
      const text = readFileSync(resolve(import.meta.dir, '../../.github/workflows', file), 'utf8');
      const installs = text.split('\n').filter(line => /\bnpm ci --no-audit --no-fund\b/.test(line));
      expect(installs.length).toBeGreaterThan(0);
      for (const line of installs) {
        expect(line).toContain('npm_config_nodedir="$(dirname "$(dirname "$(command -v node)")")" npm ci');
      }
    });
  }

  it('the same expression finds node_api.h for the Node on this machine', () => {
    const child = Bun.spawnSync(['sh', '-c', 'cat "$(dirname "$(dirname "$(command -v node)")")/include/node/node_api.h"'], { stdout: 'pipe' });
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toContain('napi_typeof');
  });
});
