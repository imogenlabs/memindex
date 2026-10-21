import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { spawn, spawnSync } from 'child_process';
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const SCRIPT = join(import.meta.dir, '..', '..', 'scripts', 'worker-logs.cjs');

function logStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

describe('worker-logs', () => {
  let home: string;
  let logPath: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'memindex-worker-logs-'));
    mkdirSync(join(home, '.memindex', 'logs'), { recursive: true });
    logPath = join(home, '.memindex', 'logs', `memindex-${logStamp()}.log`);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function run(nodeArgs: string[] = [], overrides: Record<string, string> = {}) {
    return spawnSync('node', [...nodeArgs, SCRIPT], {
      encoding: 'utf-8',
      env: { ...process.env, MEMINDEX_DATA_DIR: '', HOME: home, USERPROFILE: home, TZ: 'UTC', ...overrides },
    });
  }

  function outputLines(stdout: string): string[] {
    const lines = stdout.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  it('prints the last 50 lines of a 60-line log', () => {
    writeFileSync(logPath, Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');

    const result = run();
    const lines = outputLines(result.stdout);

    expect(result.status).toBe(0);
    expect(lines.length).toBe(50);
    expect(lines[0]).toBe('line 11');
    expect(lines[49]).toBe('line 60');
  });

  it('prints the whole log when it has fewer than 50 lines', () => {
    writeFileSync(logPath, 'only\ntwo\n');

    const result = run();

    expect(result.status).toBe(0);
    expect(outputLines(result.stdout)).toEqual(['only', 'two']);
  });

  it('exits 1 with the path when there is no log for today', () => {
    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(logPath);
  });

  it('tails a log far larger than the heap it is given', () => {
    const fd = openSync(logPath, 'w');
    let line = 0;
    let written = 0;
    try {
      while (written < 64 * 1024 * 1024) {
        let block = '';
        for (let i = 0; i < 20000; i++) {
          line++;
          block += `line ${line}${' '.repeat(40)}payload\n`;
        }
        const buffer = Buffer.from(block);
        writeSync(fd, buffer);
        written += buffer.length;
      }
    } finally {
      closeSync(fd);
    }

    const result = run(['--max-old-space-size=16']);
    const lines = outputLines(result.stdout);

    expect({ status: result.status, stderr: result.stderr.slice(0, 2000) }).toEqual({ status: 0, stderr: '' });
    expect(lines.length).toBe(50);
    expect(lines[49].startsWith(`line ${line} `)).toBe(true);
    expect(lines[0].startsWith(`line ${line - 49} `)).toBe(true);
  }, 60000);

  function customLog(dataDir: string): void {
    mkdirSync(join(dataDir, 'logs'), { recursive: true });
    writeFileSync(join(dataDir, 'logs', `memindex-${logStamp()}.log`), 'custom worker log\n');
    writeFileSync(logPath, 'stale default log\n');
  }

  it('reads the effective environment data directory', () => {
    const custom = join(home, 'custom-data');
    customLog(custom);
    const result = run([], { MEMINDEX_DATA_DIR: custom });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('custom worker log\n');
  });

  it('expands a home-relative environment data directory', () => {
    customLog(join(home, 'custom-data'));
    const result = run([], { MEMINDEX_DATA_DIR: '~/custom-data' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('custom worker log\n');
  });

  it('reads a BOM-prefixed flat settings data directory', () => {
    const custom = join(home, 'custom-data');
    customLog(custom);
    writeFileSync(join(home, '.memindex', 'settings.json'), '\uFEFF' + JSON.stringify({ MEMINDEX_DATA_DIR: custom }));
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('custom worker log\n');
  });

  it('uses the nested settings target over stale root copies', () => {
    customLog(join(home, 'custom-data'));
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify({ MEMINDEX_DATA_DIR: join(home, 'stale-data'), env: { MEMINDEX_DATA_DIR: '~/custom-data' } }));
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('custom worker log\n');
  });

  it('preserves environment precedence over settings', () => {
    const custom = join(home, 'custom-data');
    customLog(custom);
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify({ env: { MEMINDEX_DATA_DIR: join(home, 'stale-data') } }));
    const result = run([], { MEMINDEX_DATA_DIR: custom });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('custom worker log\n');
  });

  it('retains the default directory for invalid settings documents', () => {
    writeFileSync(logPath, 'default worker log\n');
    writeFileSync(join(home, '.memindex', 'settings.json'), '[]');
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('default worker log\n');
  });

  it('follows across a rename-and-recreate rotation to a same-size replacement', async () => {
    writeFileSync(logPath, 'old line 1\n');

    const child = spawn('node', [SCRIPT, '--follow'], {
      env: { ...process.env, MEMINDEX_DATA_DIR: '', HOME: home, USERPROFILE: home, TZ: 'UTC' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });

    const waitFor = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return predicate();
    };

    try {
      expect(await waitFor(() => output.includes('old line 1'), 15_000)).toBe(true);

      renameSync(logPath, `${logPath}.1`);
      writeFileSync(logPath, 'new line A\n');

      expect(await waitFor(() => output.includes('new line A'), 15_000)).toBe(true);
    } finally {
      child.kill();
    }
  }, 40_000);

  it('sees a rotation and an append that land before any watcher baseline exists', async () => {
    writeFileSync(logPath, 'old line 1\n');
    const preload = join(home, 'delay-watchfile.cjs');
    writeFileSync(preload, "const fs = require('fs'); const w = fs.watchFile; fs.watchFile = (...a) => { setTimeout(() => w(...a), 3000); };\n");

    const child = spawn('node', ['-r', preload, SCRIPT, '--follow'], {
      env: { ...process.env, MEMINDEX_DATA_DIR: '', HOME: home, USERPROFILE: home, TZ: 'UTC' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });

    const waitFor = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return predicate();
    };

    try {
      expect(await waitFor(() => output.includes('old line 1'), 15_000)).toBe(true);
      renameSync(logPath, `${logPath}.1`);
      writeFileSync(logPath, 'new line A\n');
      appendFileSync(logPath, 'new line B\n');
      expect(await waitFor(() => output.includes('new line A') && output.includes('new line B'), 15_000)).toBe(true);
    } finally {
      child.kill();
    }
  }, 40_000);
});
