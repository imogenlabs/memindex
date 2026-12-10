import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../src/shared/safe-remove.js';

const BUN_RUNNER = resolve(import.meta.dir, '../plugin/scripts/bun-runner.js');

describe('bun-runner UTF-8 BOM settings.json handling', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'memindex-bun-runner-bom-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  it('exits 0 without spawning Bun when Claude settings.json disables the plugin after a UTF-8 BOM', () => {
    const claudeDir = join(root, 'claude');
    const dataDir = join(root, 'data');
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(claudeDir, 'settings.json'),
      '\uFEFF' + JSON.stringify({ enabledPlugins: { 'memindex@memindex': false } }),
      'utf-8',
    );
    const probeScript = join(root, 'probe.js');
    writeFileSync(probeScript, 'console.log("RAN"); process.exit(1);\n');

    const result = spawnSync('node', [BUN_RUNNER, probeScript, 'start'], {
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: claudeDir,
        MEMINDEX_DATA_DIR: dataDir,
      },
      encoding: 'utf-8',
      timeout: 15_000,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });
});
