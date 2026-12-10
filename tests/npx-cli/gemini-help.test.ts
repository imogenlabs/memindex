import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createCliFixture } from './data-cli-fixture.js';

test('Gemini install and uninstall help print help without creating or rewriting settings', async () => {
  const fixture = createCliFixture();
  try {
    const geminiHome = join(fixture.root, 'gemini');
    const directory = join(geminiHome, '.gemini');
    const file = join(directory, 'settings.json');
    const plugin = join(fixture.root, 'plugin');
    mkdirSync(join(plugin, 'scripts'), { recursive: true });
    writeFileSync(join(plugin, 'scripts/hook-runner.cjs'), '');
    const env = { GEMINI_CLI_HOME: geminiHome, CLAUDE_PLUGIN_ROOT: plugin, PLUGIN_ROOT: plugin };
    const help = await fixture.run(['--help'], env);
    const missing = await fixture.run(['gemini', 'install', '--help'], env);
    expect(missing.code).toBe(0); expect(missing.stdout).toBe(help.stdout);
    expect(existsSync(file)).toBe(false);
    mkdirSync(directory, { recursive: true });
    const original = '{\n  "theme": "light", "hooks": {}\n}\n';
    writeFileSync(file, original);
    for (const action of ['install', 'uninstall']) for (const flag of ['--help', '-h']) {
      const result = await fixture.run(['gemini', action, flag], env);
      expect(result.code).toBe(0); expect(result.stdout).toBe(help.stdout);
      expect(readFileSync(file, 'utf8')).toBe(original);
      expect(readdirSync(directory)).toEqual(['settings.json']);
    }
  } finally { fixture.dispose(); }
}, 30000);
