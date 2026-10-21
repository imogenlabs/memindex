import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const SCRIPT_RESOLVER = join(import.meta.dir, '../../scripts/resolve-data-dir.cjs');
const WORKER_PATHS = pathToFileURL(join(import.meta.dir, '../../src/shared/paths.ts')).href;

type ParityCase = {
  name: string;
  dataDirEnv?: (home: string) => string;
  settings?: (home: string) => string;
  expected: (home: string) => string;
};

const CASES: ParityCase[] = [
  { name: 'no settings file', expected: home => join(home, '.memindex') },
  {
    name: 'an absolute environment directory',
    dataDirEnv: home => join(home, 'env-data'),
    expected: home => join(home, 'env-data'),
  },
  {
    name: 'a home-relative environment directory',
    dataDirEnv: () => '~/env-data',
    expected: home => join(home, 'env-data'),
  },
  {
    name: 'BOM-prefixed flat settings',
    settings: home => '\uFEFF' + JSON.stringify({ MEMINDEX_DATA_DIR: join(home, 'flat-data') }),
    expected: home => join(home, 'flat-data'),
  },
  {
    name: 'nested settings over a stale root copy',
    settings: home => JSON.stringify({ MEMINDEX_DATA_DIR: join(home, 'stale-data'), env: { MEMINDEX_DATA_DIR: '~/nested-data' } }),
    expected: home => join(home, 'nested-data'),
  },
  {
    name: 'the environment over settings',
    dataDirEnv: home => join(home, 'env-data'),
    settings: home => JSON.stringify({ env: { MEMINDEX_DATA_DIR: join(home, 'stale-data') } }),
    expected: home => join(home, 'env-data'),
  },
  { name: 'an array settings document', settings: () => '[]', expected: home => join(home, '.memindex') },
  { name: 'corrupt settings JSON', settings: () => '{"MEMINDEX_DATA_DIR": ', expected: home => join(home, '.memindex') },
];

describe('scripts/resolve-data-dir.cjs matches resolveDataDir() in src/shared/paths.ts', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'memindex-data-dir-parity-'));
    mkdirSync(join(home, '.memindex'), { recursive: true });
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function resolveThrough(command: string, script: string, dataDirEnv: string | undefined): string {
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.MEMINDEX_DATA_DIR;
    if (dataDirEnv !== undefined) env.MEMINDEX_DATA_DIR = dataDirEnv;
    const result = spawnSync(command, ['-e', script], { env, encoding: 'utf-8' });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  }

  for (const parityCase of CASES) {
    it(`resolves ${parityCase.name} the same way`, () => {
      if (parityCase.settings) {
        writeFileSync(join(home, '.memindex', 'settings.json'), parityCase.settings(home));
      }
      const dataDirEnv = parityCase.dataDirEnv?.(home);

      const fromScript = resolveThrough(
        'node',
        `process.stdout.write(require(${JSON.stringify(SCRIPT_RESOLVER)}).resolveDataDir())`,
        dataDirEnv,
      );
      const fromWorker = resolveThrough(
        process.execPath,
        `const { resolveDataDir } = await import(${JSON.stringify(WORKER_PATHS)}); process.stdout.write(resolveDataDir());`,
        dataDirEnv,
      );

      expect(fromScript).toBe(fromWorker);
      expect(fromScript).toBe(parityCase.expected(home));
    });
  }
});
