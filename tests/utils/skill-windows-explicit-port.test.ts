import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';

// Run the shipped resolver under Windows without changing the host process.
function resolvePort(skill: string, activeSettings?: object, env: Record<string, string> = {}, savedPort?: number) {
  const home = 'C:/fixture/home';
  const active = 'C:/fixture/active';
  const files: Record<string, string> = {
    [path.win32.join(home, '.memindex/settings.json')]: JSON.stringify({
      MEMINDEX_DATA_DIR: active, MEMINDEX_WORKER_PORT: '51234',
    }),
  };
  if (activeSettings) files[path.win32.join(active, 'settings.json')] = JSON.stringify(activeSettings);
  if (savedPort) files[path.win32.join(active, 'state/worker-port.json')] = JSON.stringify({ port: savedPort, defaultPort: 39364 });
  const markdown = readFileSync(`plugin/skills/${skill}/SKILL.md`, 'utf8');
  const code = markdown.match(/node -e '([\s\S]*?)'/)![1];
  let output = '';
  runInNewContext(code, {
    require(name: string) {
      if (name === 'node:path') return path.win32;
      if (name === 'node:crypto') return crypto;
      if (name === 'node:os') return { homedir: () => home, tmpdir: () => 'C:/fixture/tmp' };
      if (name === 'node:fs') return { readFileSync(file: string) {
        if (!(file in files)) throw new Error('fixture file not found');
        return files[file];
      } };
      throw new Error(`Unexpected module: ${name}`);
    },
    process: { platform: 'win32', env, stdout: { write(text: string) { output += text; } } },
  });
  return output.split('\n')[0];
}

for (const skill of ['cloud-sync', 'weekly-digests', 'timeline-report']) {
  it(`${skill} ignores a home port when the redirected Windows settings do not pin one`, () => {
    expect(resolvePort(skill, {})).toBe('39364');
  });

  it(`${skill} uses the saved Windows fallback when redirected settings are missing`, () => {
    expect(resolvePort(skill, undefined, {}, 51001)).toBe('51001');
  });

  it(`${skill} keeps the home port when redirected settings explicitly pin a port`, () => {
    expect(resolvePort(skill, { MEMINDEX_WORKER_PORT: '52345' })).toBe('51234');
    expect(resolvePort(skill, { env: { AGENT_MEM_WORKER_PORT: '52345' } })).toBe('51234');
  });

  it(`${skill} preserves an explicit environment port without redirected settings`, () => {
    expect(resolvePort(skill, {}, { MEMINDEX_WORKER_PORT: '53456' })).toBe('53456');
  });
}
