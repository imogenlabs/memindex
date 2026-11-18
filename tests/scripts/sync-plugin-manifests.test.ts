import { removeTree } from '../../src/shared/safe-remove.js';
import { describe, it, expect } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { spawnSync } from 'child_process';

const projectRoot = join(import.meta.dir, '..', '..');
const marketplacePath = '.claude-plugin/marketplace.json';

const rootVersionManifests = [
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
  '.grok-plugin/plugin.json',
  'integrations/dsh/package.json',
  'integrations/openclaw/openclaw.plugin.json',
  'plugin/.claude-plugin/plugin.json',
  'plugin/.codex-plugin/plugin.json',
  'plugin/.qoder-plugin/plugin.json',
  'integrations/cursor/.cursor-plugin/plugin.json',
  'integrations/grok-bot/.cursor-plugin/plugin.json',
];

describe('sync-plugin-manifests', () => {
  it('writes the root version to every shipped manifest', () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'memindex-sync-manifests-'));

    try {
      const packageJson = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
      packageJson.version = '9.9.9';
      writeFileSync(
        join(fixtureRoot, 'package.json'),
        `${JSON.stringify(packageJson, null, 2)}\n`,
      );

      mkdirSync(join(fixtureRoot, 'scripts'), { recursive: true });
      cpSync(
        join(projectRoot, 'scripts', 'sync-plugin-manifests.js'),
        join(fixtureRoot, 'scripts', 'sync-plugin-manifests.js'),
      );

      for (const manifestPath of [...rootVersionManifests, marketplacePath]) {
        const destination = join(fixtureRoot, manifestPath);
        mkdirSync(dirname(destination), { recursive: true });
        cpSync(join(projectRoot, manifestPath), destination);
      }

      // Every other marketplace entry carries its own version; the sync must
      // leave each one exactly as it was.
      const otherPluginVersions = (marketplacePlugins: any[]) => Object.fromEntries(
        marketplacePlugins
          .filter((plugin) => plugin.name !== 'memindex')
          .map((plugin) => [plugin.name, plugin.version]),
      );
      const otherVersionsBefore = otherPluginVersions(
        JSON.parse(readFileSync(join(fixtureRoot, marketplacePath), 'utf8')).plugins,
      );

      const result = spawnSync(
        process.execPath,
        [join(fixtureRoot, 'scripts', 'sync-plugin-manifests.js')],
        { cwd: fixtureRoot, encoding: 'utf8' },
      );
      expect(result.status, result.stderr).toBe(0);

      for (const manifestPath of rootVersionManifests) {
        const manifest = JSON.parse(readFileSync(join(fixtureRoot, manifestPath), 'utf8'));
        expect(manifest.version, manifestPath).toBe('9.9.9');
      }

      const marketplace = JSON.parse(
        readFileSync(join(fixtureRoot, marketplacePath), 'utf8'),
      );
      const memindexPlugin = marketplace.plugins.find((plugin: any) => plugin.name === 'memindex');
      expect(memindexPlugin?.version).toBe('9.9.9');
      expect(otherPluginVersions(marketplace.plugins)).toEqual(otherVersionsBefore);
    } finally {
      removeTree(fixtureRoot, tmpdir());
    }
  });
});
