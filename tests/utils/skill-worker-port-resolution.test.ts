import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';
import { usualWindowsWorkerPort } from '../../src/shared/worker-isolation.js';

const skills = ['cloud-sync', 'weekly-digests', 'timeline-report'];
function resolvePort(skill: string, env: Record<string, string> = {}, files: Record<string, string> = {}) {
  const markdown = readFileSync('plugin/skills/' + skill + '/SKILL.md', 'utf8');
  const match = markdown.match(/node -e (?:"([\s\S]*?)"|'([\s\S]*?)')/)!;
  let output = '';
  runInNewContext(match[1] ?? match[2], {
    require: (name: string) => {
      name = name.replace(/^node:/, '');
      if (name === 'path') return path;
      if (name === 'crypto') return crypto;
      if (name === 'os') return { homedir: () => '/fixture/home', tmpdir: () => '/fixture/tmp' };
      if (name === 'fs') return { readFileSync: (file: string) => {
        if (files[file] === undefined) throw new Error('not found');
        return files[file];
      } };
      throw new Error(name);
    },
    process: { platform: 'win32', env, stdout: { write: (text: string) => { output += text; } } },
  });
  return output.split('\n')[0];
}
for (const skill of skills) {
  it(skill + ' uses the Windows home-derived port and saved fallback', () => {
    const usual = usualWindowsWorkerPort('/fixture/home');
    expect(resolvePort(skill)).toBe(String(usual));
    expect(resolvePort(skill, {}, {
      [path.join('/fixture/home', '.memindex', 'state', 'worker-port.json')]: JSON.stringify({ port: 51001, defaultPort: usual }),
    })).toBe('51001');
  });
  it(skill + ' reads BOM-prefixed nested settings in the chosen data directory', () => {
    expect(resolvePort(skill, { MEMINDEX_DATA_DIR: '/custom' }, {
      [path.join('/custom', 'settings.json')]: '\uFEFF' + JSON.stringify({ env: { MEMINDEX_WORKER_PORT: '51234' } }),
    })).toBe('51234');
    expect(resolvePort(skill, { MEMINDEX_WORKER_PORT: '52345' })).toBe('52345');
  });
}
