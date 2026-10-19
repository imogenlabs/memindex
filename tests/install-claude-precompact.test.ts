import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { makeIDETask } from '../src/npx-cli/commands/install.js';
import { createInstallSummary } from '../src/npx-cli/install/error-reporter.js';

let hooksPath: string;
const originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'precompact-install-'));
  process.env.CLAUDE_CONFIG_DIR = dir;
  const hooksDir = join(dir, 'plugins/marketplaces/memindex/plugin/hooks');
  mkdirSync(hooksDir, { recursive: true });
  hooksPath = join(hooksDir, 'hooks.json');
});
afterEach(() => {
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
});

it('reports an incomplete Claude Code install when PreCompact was not copied', async () => {
  writeFileSync(hooksPath, JSON.stringify({ hooks: { Stop: [] } }));
  const summary = createInstallSummary();
  await makeIDETask('claude-code', summary)!.task(() => {});
  expect(summary.failedIDEs).toEqual(['claude-code']);
  expect(summary.warnings).toHaveLength(1);
});

it('rejects an asynchronous hook that could return before saving the turn', async () => {
  const manifest = JSON.parse(readFileSync('plugin/hooks/hooks.json', 'utf8'));
  manifest.hooks.PreCompact[0].hooks[0].async = true;
  writeFileSync(hooksPath, JSON.stringify(manifest));
  const summary = createInstallSummary();
  await makeIDETask('claude-code', summary)!.task(() => {});
  expect(summary.failedIDEs).toEqual(['claude-code']);
});

it('accepts the shipped synchronous PreCompact hook after copying the plugin', async () => {
  writeFileSync(hooksPath, readFileSync('plugin/hooks/hooks.json'));
  const summary = createInstallSummary();
  await makeIDETask('claude-code', summary)!.task(() => {});
  expect(summary.failedIDEs).toEqual([]);
  expect(summary.warnings).toEqual([]);
});
