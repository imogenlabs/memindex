import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';

function resolvePort(skill: string, dataDir: string, options: {
  tempDir?: string;
  env?: Record<string, string>;
  realPaths?: Record<string, string>;
} = {}) {
  const home = 'C:\\fixture\\home';
  const files: Record<string, string> = {
    [path.win32.join(home, '.memindex', 'settings.json')]: JSON.stringify({
      MEMINDEX_DATA_DIR: dataDir, MEMINDEX_WORKER_PORT: '51234',
    }),
  };
  const markdown = readFileSync(`plugin/skills/${skill}/SKILL.md`, 'utf8');
  const code = markdown.match(/node -e '([\s\S]*?)'/)![1];
  let output = '';
  runInNewContext(code, {
    require(name: string) {
      if (name === 'node:path') return path.win32;
      if (name === 'node:crypto') return crypto;
      if (name === 'node:os') return {
        homedir: () => home,
        tmpdir: () => options.tempDir ?? 'C:\\fixture\\temp',
      };
      if (name === 'node:fs') return {
        readFileSync(file: string) {
          if (!(file in files)) throw new Error('fixture file not found');
          return files[file];
        },
        realpathSync: { native(file: string) {
          if (options.realPaths) {
            if (!(file in options.realPaths)) throw new Error('fixture path not found');
            return options.realPaths[file];
          }
          return file;
        } },
      };
      throw new Error(`Unexpected module: ${name}`);
    },
    process: { platform: 'win32', env: options.env ?? {}, stdout: { write(text: string) { output += text; } } },
  });
  return output.split('\n')[0];
}

for (const skill of ['cloud-sync', 'weekly-digests', 'timeline-report']) {
  it(`${skill} retains the configured port for a redirect inside the Windows temporary directory`, () => {
    expect(resolvePort(skill, 'C:\\fixture\\temp\\isolated')).toBe('51234');
    expect(resolvePort(skill, 'C:\\fixture\\temp')).toBe('51234');
  });

  it(`${skill} retains the port for a temporary redirect through an existing parent symlink`, () => {
    expect(resolvePort(skill, 'C:\\fixture\\linked\\not-created', { realPaths: {
      'C:\\fixture\\linked': 'C:\\fixture\\temp\\isolated',
      'C:\\fixture\\temp': 'C:\\fixture\\temp',
      'C:\\fixture\\home': 'C:\\fixture\\home',
    } })).toBe('51234');
  });

  it(`${skill} retains the port when the test isolation guard is set`, () => {
    expect(resolvePort(skill, 'C:\\fixture\\active', {
      env: { MEMINDEX_TEST_FORBIDDEN_DATA_DIR: 'C:\\fixture\\protected' },
    })).toBe('51234');
  });

  it(`${skill} still clears the home pin for non-temporary redirects and sibling prefixes`, () => {
    expect(resolvePort(skill, 'C:\\fixture\\active')).toBe('39364');
    expect(resolvePort(skill, 'C:\\fixture\\temp-other\\active')).toBe('39364');
  });

  it(`${skill} does not treat the home directory as a temporary root`, () => {
    expect(resolvePort(skill, 'C:\\fixture\\home\\active', {
      tempDir: 'C:\\fixture\\home',
    })).toBe('39364');
  });
}
