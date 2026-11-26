import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';

let root: string;
let home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'memindex-grok-detection-'));
  home = join(root, 'home');
  for (const directory of [home, join(root, 'tmp'), join(root, 'data')]) mkdirSync(directory);
});
afterEach(() => removeTree(root, tmpdir()));

function detect(agentData?: string) {
  const child = Bun.spawnSync([process.execPath, '--eval', `
    const { detectInstalledIDEs, initialIDESelection } = await import(${JSON.stringify(join(import.meta.dir, '../../src/npx-cli/commands/ide-detection.ts'))});
    const hosts = detectInstalledIDEs();
    console.log(JSON.stringify({
      cursor: hosts.find(host => host.id === 'cursor').detected,
      grokBot: hosts.find(host => host.id === 'grok-bot').detected,
      selected: initialIDESelection(hosts),
    }));
  `], {
    cwd: root,
    env: sanitizeEnv({
      HOME: home, USERPROFILE: home, PATH: home, TMPDIR: join(root, 'tmp'),
      XDG_DATA_HOME: join(root, 'xdg'), MEMINDEX_DATA_DIR: join(root, 'data'),
      CLAUDE_CONFIG_DIR: join(home, '.claude'), MEMINDEX_TELEMETRY: '0',
      ...(agentData === undefined ? {} : { GROK_BOT_AGENT_DATA: agentData }),
    }),
    timeout: 10_000,
  });
  expect({ code: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ code: 0 });
  return JSON.parse(child.stdout.toString()) as { cursor: boolean; grokBot: boolean; selected: string[] };
}

it('keeps Cursor detection without selecting Grok Bot from the Cursor folder', () => {
  mkdirSync(join(home, '.cursor'));
  const result = detect(join(root, 'missing-agent-data'));
  expect(result.cursor).toBe(true);
  expect(result.grokBot).toBe(false);
  expect(result.selected).not.toContain('grok-bot');
});

it('detects the explicit Grok Bot data folder without Cursor', () => {
  const data = join(root, 'agent-data');
  mkdirSync(data);
  const result = detect(data);
  expect(result.cursor).toBe(false);
  expect(result.grokBot).toBe(true);
  expect(result.selected).toContain('grok-bot');
});

it('detects a known Grok Bot data folder with agents and transcripts without Cursor', () => {
  const data = join(home, '.grok-bot');
  mkdirSync(join(data, 'agents'), { recursive: true });
  mkdirSync(join(data, 'agent-transcripts'));
  const result = detect();
  expect(result.cursor).toBe(false);
  expect(result.grokBot).toBe(true);
});
