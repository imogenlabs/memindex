import { removeTree } from '../src/shared/safe-remove.js';
import { describe, it, expect } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { dirname, join, win32 } from 'path';

const BUN_RUNNER_PATH = join(import.meta.dir, '..', 'plugin', 'scripts', 'bun-runner.js');
const source = readFileSync(BUN_RUNNER_PATH, 'utf-8');
const findBunSource = source.slice(
  source.indexOf('function findBun() {'),
  source.indexOf('\nfunction isPluginDisabledInClaudeSettings() {')
);
type FindBun = () => string | null;
const createFindBun = new Function(
  'deps',
  `const { IS_WINDOWS, dirname, existsSync, homedir, join, spawnSync } = deps;\n${findBunSource}\nreturn findBun;`
) as (deps: {
  IS_WINDOWS: boolean;
  dirname: typeof win32.dirname;
  existsSync: (path: string) => boolean;
  homedir: () => string;
  join: typeof join;
  spawnSync: typeof spawnSync;
}) => FindBun;

interface WhereResult {
  status: number | null;
  stdout: string;
}

function runFindBun(
  whereResult: WhereResult,
  { isWindows = true, existingPaths = [] as string[] } = {}
): string | null {
  const factory = new Function(
    'spawnSync',
    'IS_WINDOWS',
    'join',
    'dirname',
    'homedir',
    'existsSync',
    `${findBunSource}\nreturn findBun();`
  );
  return factory(
    () => whereResult,
    isWindows,
    isWindows ? win32.join : join,
    isWindows ? win32.dirname : dirname,
    () => (isWindows ? 'C:\\Users\\test' : '/home/test'),
    (p: string) => existingPaths.includes(p)
  );
}

describe('bun-runner.js findBun: DEP0190 regression guard (#1503)', () => {
  it('does not use separate args array with shell:true (DEP0190 trigger pattern)', () => {
    const vulnerablePattern = /spawnSync\s*\(\s*(?:IS_WINDOWS\s*\?\s*['"]where['"]\s*:[^)]+|['"]where['"]),\s*\[[^\]]+\],\s*\{[^}]*shell\s*:\s*(?:true|IS_WINDOWS)/;
    expect(vulnerablePattern.test(source)).toBe(false);
  });

  it('uses a shell-free Windows where-bun lookup with hidden windows', () => {
    const windowsCallMatch = source.match(/spawnSync\(whereExe,\s*\['bun'\],\s*\{([^}]+)\}/);
    expect(windowsCallMatch).not.toBeNull();
    expect(windowsCallMatch![1]).toContain('windowsHide: true');
    expect(windowsCallMatch![1]).not.toContain('shell');
  });

  it('runs the System32 where.exe and drops current-directory hits', () => {
    // The binary itself must come from SystemRoot — a bare 'where' spawn can
    // execute a planted where.exe from the project dir — and its results must
    // exclude that same dir, or a planted bun.exe still wins.
    expect(source).toContain("'System32'");
    expect(source).toContain("'where.exe'");
    expect(source).toContain('notInCwd');
  });

  it('uses no shell option for Unix which-bun lookup', () => {
    const unixCallMatch = source.match(/spawnSync\('which',\s*\['bun'\],\s*\{([^}]+)\}/)
    if (unixCallMatch) {
      expect(unixCallMatch[1]).not.toContain('shell');
    }
    expect(source).toContain("spawnSync('which', ['bun']");
  });

  it('probes BUN_INSTALL and ~/.bun when Bun is not on PATH (#3224)', () => {
    expect(source).toContain('process.env.BUN_INSTALL');
    expect(source).toContain("join(homedir(), '.bun', 'bin', 'bun.exe')");
    expect(source).toContain("join(homedir(), '.bun', 'bin', 'bun')");
  });
});

const windowsDescribe = process.platform === 'win32' ? describe : describe.skip;

function findBunForWhereOutput(stdout: string) {
  const whereLines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return createFindBun({
    IS_WINDOWS: true,
    dirname: win32.dirname,
    existsSync: (p: string) => whereLines.includes(p),
    homedir: () => 'C:\\Users\\fixture',
    join,
    spawnSync: (() => ({
      status: 0,
      stdout,
      stderr: ''
    })) as typeof spawnSync
  })();
}

describe('bun-runner.js Windows PATH ordering', () => {
  it('keeps an earlier bun.cmd ahead of a later bun.exe', () => {
    expect(findBunForWhereOutput([
      'C:\\First\\bun.cmd',
      'C:\\Second\\bun.exe'
    ].join('\r\n'))).toBe('C:\\First\\bun.cmd');
  });

  it('prefers bun.exe when bun.cmd and bun.exe share the first directory', () => {
    expect(findBunForWhereOutput([
      'C:\\First\\bun.cmd',
      'C:\\First\\bun.exe',
      'C:\\Second\\bun.exe'
    ].join('\r\n'))).toBe('C:\\First\\bun.exe');
  });
});

windowsDescribe('bun-runner.js Windows executable resolution', () => {
  function withFixture<T>(files: Record<string, string | null>, run: (fixtureDir: string) => T) {
    const fixtureDir = mkdtempSync(join(tmpdir(), 'bun-runner-'));
    const scriptPath = join(fixtureDir, 'fixture.js');
    const bunExecutable = process.execPath;

    try {
      writeFileSync(scriptPath, 'console.log("fixture launched");\n');
      for (const [name, content] of Object.entries(files)) {
        const filePath = join(fixtureDir, name);
        if (name.toLowerCase().endsWith('.exe')) {
          cpSync(bunExecutable, filePath);
        } else {
          writeFileSync(filePath, content || '');
        }
      }

      return run(fixtureDir);
    } finally {
      removeTree(fixtureDir, tmpdir());
    }
  }

  function findBunBaseForWhereOutput(stdout: string) {
    const bunCmdPath = stdout.split('\n').find(line => line.trim().endsWith('bun.cmd'));
    if (bunCmdPath) {
      return bunCmdPath.trim();
    }
    return 'bun';
  }

  function runFixture(fixtureDir: string) {
    const scriptPath = join(fixtureDir, 'fixture.js');
    const systemPath = process.env.PATH || '';

    return spawnSync(process.execPath, [BUN_RUNNER_PATH, scriptPath, 'start'], {
        encoding: 'utf-8',
        env: {
          ...process.env,
          PATH: `${fixtureDir};${systemPath}`,
          CLAUDE_CONFIG_DIR: fixtureDir
        },
        windowsHide: true
      });
  }

  it('launches the resolved bun.exe from where', () => {
    withFixture({ 'bun.exe': null }, fixtureDir => {
      const bunExePath = join(fixtureDir, 'bun.exe');
      expect(findBunBaseForWhereOutput(`${bunExePath}\r\n`)).toBe('bun');
      expect(findBunForWhereOutput(`${bunExePath}\r\n`)).toBe(bunExePath);

      const result = runFixture(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('fixture launched');
      expect(result.stderr).not.toContain('Failed to start Bun');
      expect(result.stderr).not.toContain('doubled-quote');
    });
  });

  it('prefers bun.exe over bun.cmd from where', () => {
    withFixture({
      'bun.exe': null,
      'bun.cmd': '@echo off\r\nexit /b 91\r\n'
    }, fixtureDir => {
      const bunExePath = join(fixtureDir, 'bun.exe');
      const bunCmdPath = join(fixtureDir, 'bun.cmd');
      const whereOutput = `${bunExePath}\r\n${bunCmdPath}\r\n`;

      expect(findBunBaseForWhereOutput(whereOutput)).toBe(bunCmdPath);
      expect(findBunForWhereOutput(whereOutput)).toBe(bunExePath);

      const result = runFixture(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('fixture launched');
    });
  });

  it('keeps bun.cmd as the Windows fallback', () => {
    const bunExecutable = process.execPath.replace(/\\/g, '\\\\');
    withFixture({
      'bun.cmd': `@echo off\r\n"${bunExecutable}" %*\r\n`
    }, fixtureDir => {
      const bunCmdPath = join(fixtureDir, 'bun.cmd');
      expect(findBunBaseForWhereOutput(`${bunCmdPath}\r\n`)).toBe(bunCmdPath);
      expect(findBunForWhereOutput(`${bunCmdPath}\r\n`)).toBe(bunCmdPath);

      const result = runFixture(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('fixture launched');
    });
  });
});

describe('bun-runner.js findBun: absolute bun.exe resolution (#3196)', () => {
  it('returns the resolved absolute path when where finds only bun.exe (official installer)', () => {
    const result = runFindBun({
      status: 0,
      stdout: 'C:\\Users\\test\\.bun\\bin\\bun.exe\r\n'
    }, { existingPaths: ['C:\\Users\\test\\.bun\\bin\\bun.exe'] });
    expect(result).toBe('C:\\Users\\test\\.bun\\bin\\bun.exe');
  });

  it('still prefers bun.cmd when an npm shim is present', () => {
    const result = runFindBun({
      status: 0,
      stdout: 'C:\\npm\\bun.cmd\r\nC:\\Users\\test\\.bun\\bin\\bun.exe\r\n'
    }, { existingPaths: ['C:\\npm\\bun.cmd', 'C:\\Users\\test\\.bun\\bin\\bun.exe'] });
    expect(result).toBe('C:\\npm\\bun.cmd');
  });

  it('never returns the bare name when every where path is nonexistent (#4694)', () => {
    const result = runFindBun({
      status: 0,
      stdout: 'C:\\some dir with spaces\\bun.exe\r\n'
    });
    expect(result).toBeNull();
  });

  it('falls back to ~/.bun/bin/bun.exe when where fails', () => {
    const expected = win32.join('C:\\Users\\test', '.bun', 'bin', 'bun.exe');
    const result = runFindBun(
      { status: 1, stdout: '' },
      { existingPaths: [expected] }
    );
    expect(result).toBe(expected);
  });

  it('keeps returning bun for Unix which hits', () => {
    const result = runFindBun(
      { status: 0, stdout: '/usr/local/bin/bun\n' },
      { isWindows: false }
    );
    expect(result).toBe('bun');
  });
});

describe('bun-runner.js findBun: code-page-garbled where output (#4694)', () => {
  const GARBLED_BUN = 'C:\\Users\\\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\\.bun\\bin\\bun.exe';

  it('does not return a nonexistent where hit; falls through to ~/.bun/bin/bun.exe', () => {
    const fallback = win32.join('C:\\Users\\test', '.bun', 'bin', 'bun.exe');
    const result = runFindBun(
      { status: 0, stdout: `${GARBLED_BUN}\r\n` },
      { existingPaths: [fallback] }
    );
    expect(result).toBe(fallback);
  });

  it('still returns a where hit that exists on disk (#3196 absolute-path contract)', () => {
    const existing = 'C:\\Program Files\\bun\\bun.exe';
    const result = runFindBun(
      { status: 0, stdout: `${GARBLED_BUN}\r\n${existing}\r\n` },
      { existingPaths: [existing] }
    );
    expect(result).toBe(existing);
  });

  it('prefers an existing bun.exe over an earlier garbled bun.exe line', () => {
    const goodExe = 'C:\\Second\\bun.exe';
    const result = runFindBun(
      { status: 0, stdout: `${GARBLED_BUN}\r\nC:\\Second\\bun.cmd\r\n${goodExe}\r\n` },
      { existingPaths: [goodExe] }
    );
    expect(result).toBe(goodExe);
  });

  it('returns null when every where hit is nonexistent and no fallback exists', () => {
    const result = runFindBun({ status: 0, stdout: `${GARBLED_BUN}\r\n` });
    expect(result).toBeNull();
  });
});

describe('bun-runner.js spawn: no cmd.exe for .exe targets (#3196)', () => {
  it('gates the Windows shell spawn on a .cmd/.bat target', () => {
    expect(source).toMatch(
      /const needsCmdShell = IS_WINDOWS && \/\\\.\(cmd\|bat\)\$\/i\.test\(bunPath\)/
    );
    expect(source).toMatch(/if \(needsCmdShell\) \{[\s\S]*?spawnOptions\.shell = true/);
  });

  it('does not enable shell mode unconditionally on Windows', () => {
    const shellAssignments = source.match(/spawnOptions\.shell = true/g) ?? [];
    expect(shellAssignments.length).toBe(1);
    expect(source).not.toMatch(/if \(IS_WINDOWS\) \{\s*const quote/);
  });

  it('starts Bun outside the project, resolves a relative script, and passes the launch directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'bun-runner-cwd-'));
    const projectDir = join(root, 'project');
    const scriptsDir = join(root, 'scripts');
    try {
      mkdirSync(projectDir);
      mkdirSync(scriptsDir);
      writeFileSync(join(projectDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { moduleSuffixes: ['.native', ''] } }));
      writeFileSync(
        join(scriptsDir, 'report-cwd.js'),
        'console.log(JSON.stringify({ cwd: process.cwd(), launch: process.env.MEMINDEX_HOOK_ORIGINAL_CWD }));\n',
      );
      const dataDir = join(root, 'data');
      const res = spawnSync('node', [BUN_RUNNER_PATH, join('..', 'scripts', 'report-cwd.js')], {
        cwd: projectDir,
        env: { ...process.env, CLAUDE_CONFIG_DIR: projectDir, MEMINDEX_DATA_DIR: dataDir },
        input: '{"dummy": true}',
        encoding: 'utf-8',
        windowsHide: true,
      });
      if (res.status !== 0) console.error('DIAG bun-runner', JSON.stringify({ status: res.status, stderr: res.stderr, stdout: res.stdout, error: String(res.error ?? '') }));
      expect(res.status).toBe(0);
      expect(res.stderr).not.toContain('moduleSuffixes');
      const reported = JSON.parse(res.stdout.trim().split('\n').pop() as string);
      expect(realpathSync(reported.cwd)).toBe(realpathSync(join(dataDir, 'run')));
      expect(realpathSync(reported.launch)).toBe(realpathSync(projectDir));
    } finally {
      removeTree(root, tmpdir());
    }
  });

  function runReportCwd(root: string, dataDirSetting: string): { cwd: string; launch: string } {
    const projectDir = join(root, 'project');
    const scriptsDir = join(root, 'scripts');
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(scriptsDir, { recursive: true });
    writeFileSync(
      join(scriptsDir, 'report-cwd.js'),
      'console.log(JSON.stringify({ cwd: process.cwd(), launch: process.env.MEMINDEX_HOOK_ORIGINAL_CWD }));\n',
    );
    const res = spawnSync('node', [BUN_RUNNER_PATH, join('..', 'scripts', 'report-cwd.js')], {
      cwd: projectDir,
      // HOME/USERPROFILE point at the temp root, which hides the usual
      // ~/.bun install (Windows CI has Bun only there), so name this Bun.
      env: {
        ...process.env, HOME: root, USERPROFILE: root, BUN_PATH: process.execPath,
        CLAUDE_CONFIG_DIR: projectDir, MEMINDEX_DATA_DIR: dataDirSetting,
      },
      input: '{"dummy": true}',
      encoding: 'utf-8',
      windowsHide: true,
    });
    expect(res.status).toBe(0);
    return JSON.parse(res.stdout.trim().split('\n').pop() as string);
  }

  it('expands a ~-prefixed MEMINDEX_DATA_DIR under home, not inside the project', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bun-runner-tilde-')));
    try {
      const reported = runReportCwd(root, '~/mem-data');
      expect(realpathSync(reported.cwd)).toBe(join(root, 'mem-data', 'run'));
      expect(existsSync(join(root, 'project', '~'))).toBe(false);
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('tightens a pre-existing 0755 run dir to 0700', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bun-runner-mode-')));
    try {
      const dataDir = join(root, 'data');
      mkdirSync(join(dataDir, 'run'), { recursive: true, mode: 0o755 });
      chmodSync(join(dataDir, 'run'), 0o755);
      runReportCwd(root, dataDir);
      expect(statSync(join(dataDir, 'run')).mode & 0o777).toBe(0o700);
    } finally {
      removeTree(root, tmpdir());
    }
  });
});
