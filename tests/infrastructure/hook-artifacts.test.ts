import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refreshHookArtifacts } from '../../src/npx-cli/install/hook-artifacts.js';

test('repair replaces old hook artifacts in an existing cache without overwriting user files', () => {
  const root = mkdtempSync(join(tmpdir(), 'hook-repair-'));
  const source = join(root, 'package');
  const cache = join(root, 'cache');
  for (const dir of [source, cache]) {
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });
  }
  for (const file of ['hooks.json', 'hooks/hooks.json', 'hooks/codex-hooks.json', 'scripts/hook-runner.cjs', 'scripts/windows-hook-launcher.cjs', 'scripts/qoder-hook-launcher.cjs']) {
    writeFileSync(join(source, file), `new ${file}`);
    writeFileSync(join(cache, file), `old ${file}`);
  }
  writeFileSync(join(cache, 'settings.json'), 'keep');
  writeFileSync(join(cache, 'scripts/worker-service.cjs'), 'worker');
  refreshHookArtifacts(source, cache);
  refreshHookArtifacts(source, cache);
  expect(readFileSync(join(cache, 'hooks/hooks.json'), 'utf8')).toBe('new hooks/hooks.json');
  expect(readFileSync(join(cache, 'hooks/codex-hooks.json'), 'utf8')).toBe('new hooks/codex-hooks.json');
  expect(readFileSync(join(cache, 'scripts/hook-runner.cjs'), 'utf8')).toBe('new scripts/hook-runner.cjs');
  expect(readFileSync(join(cache, 'scripts/windows-hook-launcher.cjs'), 'utf8')).toBe('new scripts/windows-hook-launcher.cjs');
  expect(readFileSync(join(cache, 'scripts/worker-service.cjs'), 'utf8')).toBe('worker');
  expect(readFileSync(join(cache, 'hooks.json'), 'utf8')).toBe('new hooks.json');
  expect(readFileSync(join(cache, 'scripts/qoder-hook-launcher.cjs'), 'utf8')).toBe('new scripts/qoder-hook-launcher.cjs');
  expect(readFileSync(join(cache, 'settings.json'), 'utf8')).toBe('keep');
});
