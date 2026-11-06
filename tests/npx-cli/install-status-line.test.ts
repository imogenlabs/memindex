import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { claudeHasStatusLine, installClaudeStatusLine, statusLineCommand } from '../../src/npx-cli/install/status-line.js';

let configDir: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'memindex-claude-config-'));
  process.env.CLAUDE_CONFIG_DIR = configDir;
});

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

const settingsFile = () => join(configDir, 'settings.json');
const readSettings = () => JSON.parse(readFileSync(settingsFile(), 'utf-8'));

describe('installClaudeStatusLine', () => {
  it('sets the status line when the user has none and keeps their other settings', () => {
    writeFileSync(settingsFile(), JSON.stringify({ theme: 'dark', env: { A: '1' } }));
    expect(claudeHasStatusLine()).toBe(false);
    expect(installClaudeStatusLine()).toBe('set');
    const settings = readSettings();
    expect(settings.statusLine).toEqual({ type: 'command', command: statusLineCommand(), padding: 0 });
    expect(settings.theme).toBe('dark');
    expect(settings.env).toEqual({ A: '1' });
  });

  it('creates settings.json when there is none', () => {
    expect(installClaudeStatusLine()).toBe('set');
    expect(readSettings().statusLine.command).toContain('statusline.cjs');
  });

  it('never replaces a status line the user already has', () => {
    const mine = { type: 'command', command: '~/my-statusline.sh' };
    writeFileSync(settingsFile(), JSON.stringify({ statusLine: mine }));
    expect(claudeHasStatusLine()).toBe(true);
    expect(installClaudeStatusLine()).toBe('kept-existing');
    expect(readSettings().statusLine).toEqual(mine);
  });

  it('leaves its own status line alone on a second run', () => {
    installClaudeStatusLine();
    const before = readFileSync(settingsFile(), 'utf-8');
    expect(installClaudeStatusLine()).toBe('already-set');
    expect(readFileSync(settingsFile(), 'utf-8')).toBe(before);
  });

  it('points at the script inside the installed plugin', () => {
    expect(statusLineCommand()).toMatch(/^node ".*memindex.*plugin.*scripts.*statusline\.cjs"$/);
  });
});
