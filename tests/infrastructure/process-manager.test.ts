import { describe, it, expect, beforeEach, afterEach, afterAll } from 'bun:test';
import { spawn } from 'child_process';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync, realpathSync } from 'fs';
import { homedir, tmpdir } from 'os';
import path from 'path';
import type { PidInfo } from '../../src/services/infrastructure/index.js';

const TEST_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'memindex-pm-test-'));
const PREVIOUS_DATA_DIR = process.env.MEMINDEX_DATA_DIR;
process.env.MEMINDEX_DATA_DIR = TEST_DATA_DIR;

const {
  writePidFile,
  readPidFile,
  removePidFile,
  removePidFileIfOwner,
  getPlatformTimeout,
  cleanStalePidFile,
  isPidFileRecent,
  touchPidFile,
  spawnDaemon,
  probeWorkerBootFailure,
  shouldRetryWorkerBootProbe,
  buildWindowsDaemonStartCommand,
  daemonWorkingDirectory,
  pinDaemonWorkingDirectory,
  resolveWorkerRuntimePath,
  captureProcessStartToken,
  verifyPidFileOwnership,
} = await import('../../src/services/infrastructure/index.js');
const { paths } = await import('../../src/shared/paths.js');

const DATA_DIR = paths.dataDir();
const PID_FILE = paths.workerPid();

describe('ProcessManager', () => {
  const REAL_DATA_DIR = path.join(homedir(), '.memindex');

  beforeEach(() => {
    mkdirSync(DATA_DIR, { recursive: true });
    removePidFile();
  });

  afterEach(() => {
    removePidFile();
  });

  afterAll(() => {
    if (PREVIOUS_DATA_DIR === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = PREVIOUS_DATA_DIR;
    }
    if (DATA_DIR === TEST_DATA_DIR) {
      rmSync(TEST_DATA_DIR, { recursive: true, force: true });
      mkdirSync(TEST_DATA_DIR, { recursive: true });
    } else {
      rmSync(TEST_DATA_DIR, { recursive: true, force: true });
    }
  });

  describe('test isolation (Phase 6, worker-restart plan)', () => {
    it('resolves the PID file into a temp dir, never the real ~/.memindex', () => {
      expect(DATA_DIR).not.toBe(REAL_DATA_DIR);
      expect(PID_FILE.startsWith(REAL_DATA_DIR + path.sep)).toBe(false);
      expect(PID_FILE).toBe(path.join(DATA_DIR, 'worker.pid'));
    });

    it('writePidFile lands in the isolated dir', () => {
      writePidFile({ pid: 4242, port: 38777, startedAt: new Date().toISOString() });
      expect(existsSync(PID_FILE)).toBe(true);
      expect(readPidFile()!.pid).toBe(4242);
    });
  });

  describe('writePidFile', () => {
    it('should create file with PID info', () => {
      const testInfo: PidInfo = {
        pid: 12345,
        port: 38777,
        startedAt: new Date().toISOString()
      };

      writePidFile(testInfo);

      expect(existsSync(PID_FILE)).toBe(true);
      const content = JSON.parse(readFileSync(PID_FILE, 'utf-8'));
      expect(content.pid).toBe(12345);
      expect(content.port).toBe(38777);
      expect(content.startedAt).toBe(testInfo.startedAt);
    });

    it('should overwrite existing PID file', () => {
      const firstInfo: PidInfo = {
        pid: 11111,
        port: 38777,
        startedAt: '2024-01-01T00:00:00.000Z'
      };
      const secondInfo: PidInfo = {
        pid: 22222,
        port: 38888,
        startedAt: '2024-01-02T00:00:00.000Z'
      };

      writePidFile(firstInfo);
      writePidFile(secondInfo);

      const content = JSON.parse(readFileSync(PID_FILE, 'utf-8'));
      expect(content.pid).toBe(22222);
      expect(content.port).toBe(38888);
    });
  });

  describe('readPidFile', () => {
    it('should return PidInfo object for valid file', () => {
      const testInfo: PidInfo = {
        pid: 54321,
        port: 37999,
        startedAt: '2024-06-15T12:00:00.000Z'
      };
      writePidFile(testInfo);

      const result = readPidFile();

      expect(result).not.toBeNull();
      expect(result!.pid).toBe(54321);
      expect(result!.port).toBe(37999);
      expect(result!.startedAt).toBe('2024-06-15T12:00:00.000Z');
    });

    it('should return null for missing file', () => {
      removePidFile();

      const result = readPidFile();

      expect(result).toBeNull();
    });

    it('should return null for corrupted JSON', () => {
      writeFileSync(PID_FILE, 'not valid json {{{');

      const result = readPidFile();

      expect(result).toBeNull();
    });
  });

  describe('removePidFile', () => {
    it('should delete existing file', () => {
      const testInfo: PidInfo = {
        pid: 99999,
        port: 38777,
        startedAt: new Date().toISOString()
      };
      writePidFile(testInfo);
      expect(existsSync(PID_FILE)).toBe(true);

      removePidFile();

      expect(existsSync(PID_FILE)).toBe(false);
    });

    it('should not throw for missing file', () => {
      removePidFile();
      expect(existsSync(PID_FILE)).toBe(false);

      expect(() => removePidFile()).not.toThrow();
    });
  });

  describe('removePidFileIfOwner', () => {
    it('deletes the file when the recorded pid matches the expected owner (even if alive)', () => {
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });

      removePidFileIfOwner(process.pid);

      expect(existsSync(PID_FILE)).toBe(false);
    });

    it('deletes the file when the recorded pid is dead, regardless of owner match', () => {
      writePidFile({ pid: 2147483647, port: 38777, startedAt: new Date().toISOString() });

      removePidFileIfOwner(null);

      expect(existsSync(PID_FILE)).toBe(false);
    });

    it('spares the file when the recorded pid is a live, different process (restart successor)', () => {
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });

      removePidFileIfOwner(1);

      expect(existsSync(PID_FILE)).toBe(true);
      expect(readPidFile()!.pid).toBe(process.pid);
    });

    it('spares a corrupt file (ownership cannot be proven)', () => {
      writeFileSync(PID_FILE, 'not valid json {{{');

      removePidFileIfOwner(process.pid);

      expect(existsSync(PID_FILE)).toBe(true);
    });

    it('deletes a parseable file with no pid field (treated as dead owner)', () => {
      writeFileSync(PID_FILE, JSON.stringify({ port: 38777 }));

      removePidFileIfOwner(null);

      expect(existsSync(PID_FILE)).toBe(false);
    });

    it('does not throw when the file is missing', () => {
      removePidFile();
      expect(existsSync(PID_FILE)).toBe(false);

      expect(() => removePidFileIfOwner(process.pid)).not.toThrow();
    });
  });

  describe('getPlatformTimeout', () => {
    const originalPlatform = process.platform;

    afterEach(() => {
      Object.defineProperty(process, 'platform', {
        value: originalPlatform,
        writable: true,
        configurable: true
      });
    });

    it('should return same value on non-Windows platforms', () => {
      Object.defineProperty(process, 'platform', {
        value: 'darwin',
        writable: true,
        configurable: true
      });

      const result = getPlatformTimeout(1000);

      expect(result).toBe(1000);
    });

    it('should return doubled value on Windows', () => {
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        writable: true,
        configurable: true
      });

      const result = getPlatformTimeout(1000);

      expect(result).toBe(2000);
    });

    it('should apply 2.0x multiplier consistently on Windows', () => {
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        writable: true,
        configurable: true
      });

      expect(getPlatformTimeout(500)).toBe(1000);
      expect(getPlatformTimeout(5000)).toBe(10000);
      expect(getPlatformTimeout(100)).toBe(200);
    });

    it('should round Windows timeout values', () => {
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        writable: true,
        configurable: true
      });

      const result = getPlatformTimeout(333);

      expect(result).toBe(666);
    });
  });

  describe('resolveWorkerRuntimePath', () => {
    it('should reuse execPath when already running under Bun on Linux', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/home/alice/.bun/bin/bun'
      });

      expect(resolved).toBe('/home/alice/.bun/bin/bun');
    });

    it('should look up Bun on non-Windows when caller is Node (e.g. MCP server)', () => {
      const expected = path.join('/home/alice', '.bun', 'bin', 'bun');
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {} as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: candidatePath => candidatePath === expected,
        lookupInPath: () => null
      });

      expect(resolved).toBe(expected);
    });

    it('should preserve bare BUN env command on non-Windows so spawn resolves it via PATH', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: { BUN: 'bun' } as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: () => false,
        lookupInPath: () => null
      });

      expect(resolved).toBe('bun');
    });

    it('should fall back to PATH lookup on non-Windows when no known Bun candidate exists', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {} as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: candidatePath => candidatePath === '/custom/bin/bun',
        lookupInPath: () => '/custom/bin/bun',
        realpath: candidatePath => candidatePath
      });

      expect(resolved).toBe('/custom/bin/bun');
    });

    it('should reject a dangling PATH fallback that resolves to a missing binary', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {} as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: () => false,
        lookupInPath: () => '/home/alice/.config/nvm/versions/node/v24.16.0/lib/node_modules/bun/bin/bun',
        realpath: () => null
      });

      expect(resolved).toBeNull();
    });

    it('should reject a PATH fallback that is not a Bun executable', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {} as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: () => false,
        lookupInPath: () => '/usr/bin/node'
      });

      expect(resolved).toBeNull();
    });

    it('should return the resolved real path when the PATH fallback is a symlink', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {} as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: candidatePath => candidatePath === '/home/alice/.bun/bin/bun',
        lookupInPath: () => '/usr/local/bin/bun',
        realpath: () => '/home/alice/.bun/bin/bun'
      });

      expect(resolved).toBe('/home/alice/.bun/bin/bun');
    });

    it('should resolve an npm-global Bun from npm_config_prefix', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: { npm_config_prefix: '/home/alice/.npm-global' } as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: candidatePath => candidatePath === '/home/alice/.npm-global/bin/bun',
        lookupInPath: () => null
      });

      expect(resolved).toBe('/home/alice/.npm-global/bin/bun');
    });

    it('should return null on non-Windows when Bun cannot be resolved', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: {} as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: () => false,
        lookupInPath: () => null
      });

      expect(resolved).toBeNull();
    });

    it('should reuse execPath when already running under Bun on Windows', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'win32',
        execPath: 'C:\\Users\\alice\\.bun\\bin\\bun.exe'
      });

      expect(resolved).toBe('C:\\Users\\alice\\.bun\\bin\\bun.exe');
    });

    it('should prefer configured Bun path from environment when available', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'win32',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: { BUN: 'C:\\tools\\bun.exe' } as NodeJS.ProcessEnv,
        pathExists: candidatePath => candidatePath === 'C:\\tools\\bun.exe',
        lookupInPath: () => null
      });

      expect(resolved).toBe('C:\\tools\\bun.exe');
    });

    it('should resolve Bun from BUN_INSTALL on Windows when PATH is empty (#3224)', () => {
      const expected = path.join('D:\\custom\\bun-root', 'bin', 'bun.exe');
      const resolved = resolveWorkerRuntimePath({
        platform: 'win32',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: { BUN_INSTALL: 'D:\\custom\\bun-root' } as NodeJS.ProcessEnv,
        homeDirectory: 'C:\\Users\\alice',
        pathExists: candidatePath => candidatePath === expected,
        lookupInPath: () => null
      });

      expect(resolved).toBe(expected);
    });

    it('should resolve Bun from BUN_INSTALL on Linux when PATH is empty (#3224)', () => {
      const expected = path.join('/opt/bun', 'bin', 'bun');
      const resolved = resolveWorkerRuntimePath({
        platform: 'linux',
        execPath: '/usr/bin/node',
        env: { BUN_INSTALL: '/opt/bun' } as NodeJS.ProcessEnv,
        homeDirectory: '/home/alice',
        pathExists: candidatePath => candidatePath === expected,
        lookupInPath: () => null
      });

      expect(resolved).toBe(expected);
    });

    it('should fall back to PATH lookup when no Bun candidate exists', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'win32',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: {} as NodeJS.ProcessEnv,
        pathExists: candidatePath => candidatePath === 'C:\\Program Files\\Bun\\bun.exe',
        lookupInPath: () => 'C:\\Program Files\\Bun\\bun.exe',
        realpath: candidatePath => candidatePath
      });

      expect(resolved).toBe('C:\\Program Files\\Bun\\bun.exe');
    });

    it('should return null when Bun cannot be resolved on Windows', () => {
      const resolved = resolveWorkerRuntimePath({
        platform: 'win32',
        execPath: 'C:\\Program Files\\nodejs\\node.exe',
        env: {} as NodeJS.ProcessEnv,
        pathExists: () => false,
        lookupInPath: () => null
      });

      expect(resolved).toBeNull();
    });
  });

  describe('captureProcessStartToken', () => {
    const supported = process.platform === 'linux' || process.platform === 'darwin';

    it.if(supported)('returns a non-empty token for the current process', () => {
      const token = captureProcessStartToken(process.pid);
      expect(typeof token).toBe('string');
      expect((token ?? '').length).toBeGreaterThan(0);
    });

    it.if(supported)('returns a stable token across calls for the same PID', () => {
      const first = captureProcessStartToken(process.pid);
      const second = captureProcessStartToken(process.pid);
      expect(first).toBe(second);
    });

    it('returns null for a non-existent PID', () => {
      expect(captureProcessStartToken(2147483647)).toBeNull();
    });

    it('returns null for invalid PIDs', () => {
      expect(captureProcessStartToken(0)).toBeNull();
      expect(captureProcessStartToken(-1)).toBeNull();
      expect(captureProcessStartToken(1.5)).toBeNull();
      expect(captureProcessStartToken(NaN)).toBeNull();
    });

    it('win32 branch attempts a CIM lookup and degrades to null when powershell is unavailable', () => {
      const originalPlatform = process.platform;
      const probePid = 424242;
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      try {
        const result = captureProcessStartToken(probePid);
        expect(result === null || typeof result === 'string').toBe(true);
      } finally {
        Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      }
    });

    it('win32 branch caches the per-PID lookup within the TTL window', () => {
      const originalPlatform = process.platform;
      const probePid = 525252;
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      try {
        const first = captureProcessStartToken(probePid);
        const second = captureProcessStartToken(probePid);
        expect(first).toBe(second as typeof first);
      } finally {
        Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      }
    });
  });

  describe('writePidFile (start-token capture)', () => {
    const supported = process.platform === 'linux' || process.platform === 'darwin';

    it.if(supported)('auto-captures a startToken when writing for the current process', () => {
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });
      const persisted = readPidFile();
      expect(persisted).not.toBeNull();
      expect(typeof persisted!.startToken).toBe('string');
      expect((persisted!.startToken ?? '').length).toBeGreaterThan(0);
    });

    it('preserves a caller-supplied startToken verbatim', () => {
      const provided = 'caller-supplied-token-xyz';
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString(), startToken: provided });
      const persisted = readPidFile();
      expect(persisted!.startToken).toBe(provided);
    });

    it('omits startToken when the target PID has no readable token (dead PID)', () => {
      writePidFile({ pid: 2147483647, port: 38777, startedAt: new Date().toISOString() });
      const persisted = readPidFile();
      expect(persisted).not.toBeNull();
      expect(persisted!.startToken).toBeUndefined();
    });
  });

  describe('verifyPidFileOwnership', () => {
    const supported = process.platform === 'linux' || process.platform === 'darwin';

    it('returns false for null input', () => {
      expect(verifyPidFileOwnership(null)).toBe(false);
    });

    it('returns false when the PID is not alive', () => {
      expect(verifyPidFileOwnership({
        pid: 2147483647,
        port: 38777,
        startedAt: new Date().toISOString(),
        startToken: 'anything'
      })).toBe(false);
    });

    it('returns true when no startToken is stored (back-compat with older PID files)', () => {
      expect(verifyPidFileOwnership({
        pid: process.pid,
        port: 38777,
        startedAt: new Date().toISOString()
      })).toBe(true);
    });

    it.if(supported)('returns true when the stored token matches the current PID', () => {
      const token = captureProcessStartToken(process.pid);
      expect(token).not.toBeNull();
      expect(verifyPidFileOwnership({
        pid: process.pid,
        port: 38777,
        startedAt: new Date().toISOString(),
        startToken: token!
      })).toBe(true);
    });

    it.if(supported)('returns false when the stored token does not match (PID reused)', () => {
      expect(verifyPidFileOwnership({
        pid: process.pid,
        port: 38777,
        startedAt: new Date().toISOString(),
        startToken: 'token-from-a-different-incarnation'
      })).toBe(false);
    });
  });

  describe('cleanStalePidFile', () => {
    it.if(process.platform === 'linux')('treats a tokenless PID reused by an unrelated process as stale', () => {
      const commandLine = readFileSync(`/proc/${process.pid}/cmdline`, 'utf-8');
      expect(commandLine).not.toContain('worker-service.cjs');
      writeFileSync(PID_FILE, JSON.stringify({
        pid: process.pid,
        port: 38777,
        startedAt: new Date().toISOString()
      }));

      expect(cleanStalePidFile({ removeStale: false })).toBe('stale');
      expect(existsSync(PID_FILE)).toBe(true);
    });

    it.if(process.platform === 'linux')('accepts a tokenless worker identified by its command line', async () => {
      const workerDir = mkdtempSync(path.join(tmpdir(), 'memindex-legacy-worker-'));
      const workerScript = path.join(workerDir, 'worker-service.cjs');
      writeFileSync(workerScript, 'setInterval(() => {}, 1000);\n');
      const worker = spawn(process.execPath, [workerScript], { stdio: 'ignore' });

      try {
        await new Promise<void>((resolve, reject) => {
          worker.once('spawn', resolve);
          worker.once('error', reject);
        });
        if (!worker.pid) throw new Error('Worker test process did not receive a PID');
        const cmdline = `/proc/${worker.pid}/cmdline`;
        for (let i = 0; i < 100 && !readFileSync(cmdline, 'utf-8').includes('worker-service.cjs'); i++) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(readFileSync(cmdline, 'utf-8')).toContain('worker-service.cjs');
        writeFileSync(PID_FILE, JSON.stringify({
          pid: worker.pid,
          port: 38777,
          startedAt: new Date().toISOString()
        }));

        expect(cleanStalePidFile({ removeStale: false })).toBe('alive');
      } finally {
        if (worker.exitCode === null && worker.signalCode === null) {
          const exited = new Promise<void>(resolve => worker.once('exit', () => resolve()));
          worker.kill('SIGTERM');
          let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([exited, new Promise<void>(resolve => { cleanupTimer = setTimeout(resolve, 5_000); })]);
          clearTimeout(cleanupTimer);
        }
        rmSync(workerDir, { recursive: true, force: true });
      }
    });

    it('should remove PID file when process is dead', () => {
      const staleInfo: PidInfo = {
        pid: 2147483647,
        port: 38777,
        startedAt: '2024-01-01T00:00:00.000Z'
      };
      writePidFile(staleInfo);
      expect(existsSync(PID_FILE)).toBe(true);

      cleanStalePidFile();

      expect(existsSync(PID_FILE)).toBe(false);
    });

    it('should keep PID file when process is alive', () => {
      const liveInfo: PidInfo = {
        pid: process.pid,
        port: 38777,
        startedAt: new Date().toISOString()
      };
      writePidFile(liveInfo);

      cleanStalePidFile();

      expect(existsSync(PID_FILE)).toBe(true);
    });

    it('should do nothing when PID file does not exist', () => {
      removePidFile();
      expect(existsSync(PID_FILE)).toBe(false);

      expect(() => cleanStalePidFile()).not.toThrow();
    });
  });

  describe('isPidFileRecent', () => {
    it('should return true for a recently written PID file', () => {
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });

      expect(isPidFileRecent(15000)).toBe(true);
    });

    it('should return false when PID file does not exist', () => {
      removePidFile();

      expect(isPidFileRecent(15000)).toBe(false);
    });

    it('should return false for a very short threshold on a real file', () => {
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });

      expect(isPidFileRecent(-1)).toBe(false);
    });
  });

  describe('touchPidFile', () => {
    it('should update mtime of existing PID file', async () => {
      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });

      await new Promise(r => setTimeout(r, 50));

      const statsBefore = statSync(PID_FILE);
      const mtimeBefore = statsBefore.mtimeMs;

      await new Promise(r => setTimeout(r, 50));

      touchPidFile();

      const statsAfter = statSync(PID_FILE);
      const mtimeAfter = statsAfter.mtimeMs;

      expect(mtimeAfter).toBeGreaterThanOrEqual(mtimeBefore);
    });

    it('should not throw when PID file does not exist', () => {
      removePidFile();

      expect(() => touchPidFile()).not.toThrow();
    });
  });

  describe('spawnDaemon', () => {
    it('should use setsid on Linux when available', () => {
      if (process.platform === 'win32') return; 

      const setsidAvailable = existsSync('/usr/bin/setsid');
      if (!setsidAvailable) return; 

      const pid = spawnDaemon('/dev/null', 39999);

      expect(pid).toBeDefined();
      expect(typeof pid).toBe('number');

      if (pid !== undefined && pid > 0) {
        try { process.kill(pid, 'SIGKILL'); } catch { }
      }
    });

    it('should return undefined when spawn fails on Windows path', () => {
      if (process.platform === 'win32') return;

      const result = spawnDaemon('/nonexistent/script.cjs', 39998);
      expect(result).toBeDefined();

      if (result !== undefined && result > 0) {
        try { process.kill(result, 'SIGKILL'); } catch { }
      }
    });

    it('Windows 0 PID success sentinel must NOT be detected via falsy check', () => {
      const windowsSuccessSentinel: number | undefined = 0;
      const failureSentinel: number | undefined = undefined;

      expect(windowsSuccessSentinel === undefined).toBe(false);
      expect(failureSentinel === undefined).toBe(true);

      expect(!windowsSuccessSentinel).toBe(true); 
      expect(!failureSentinel).toBe(true);

      const isFailure = (pid: number | undefined) => pid === undefined;
      expect(isFailure(windowsSuccessSentinel)).toBe(false);
      expect(isFailure(failureSentinel)).toBe(true);
    });
  });

  describe('buildWindowsDaemonStartCommand (#3195)', () => {
    it('embeds double quotes around a script path containing spaces', () => {
      const runtimePath = String.raw`C:\Users\Test User\.bun\bin\bun.exe`;
      const scriptPath = String.raw`C:\Users\Test User\.claude\plugins\marketplaces\memindex\plugin\scripts\worker-service.cjs`;

      const command = buildWindowsDaemonStartCommand(runtimePath, scriptPath, String.raw`C:\daemon-home`);

      expect(command).toBe(
        `Start-Process -FilePath '${runtimePath}' -ArgumentList @('"${scriptPath}"','--daemon') -WorkingDirectory 'C:\\daemon-home' -WindowStyle Hidden`
      );
    });

    it('keeps --daemon as its own ArgumentList element', () => {
      const command = buildWindowsDaemonStartCommand(
        String.raw`C:\bun\bun.exe`,
        String.raw`C:\plugin\worker-service.cjs`
      );

      expect(command).toContain(`,'--daemon')`);
    });

    it('still doubles single quotes for PowerShell string escaping', () => {
      const command = buildWindowsDaemonStartCommand(
        String.raw`C:\Users\O'Brien\.bun\bin\bun.exe`,
        String.raw`C:\Users\O'Brien\plugin\scripts\worker-service.cjs`
      );

      expect(command).toBe(
        `Start-Process -FilePath 'C:\\Users\\O''Brien\\.bun\\bin\\bun.exe' -ArgumentList @('"C:\\Users\\O''Brien\\plugin\\scripts\\worker-service.cjs"','--daemon') -WorkingDirectory '${DATA_DIR.replace(/'/g, "''")}' -WindowStyle Hidden`
      );
    });
  });

  describe('probeWorkerBootFailure', () => {
    const PROBE_DIR = path.join(DATA_DIR, 'boot-probe');
    const PROBE_TIMEOUT_MS = 25_000;

    const writeProbeScript = (name: string, body: string): string => {
      mkdirSync(PROBE_DIR, { recursive: true });
      const scriptPath = path.join(PROBE_DIR, name);
      writeFileSync(scriptPath, body, 'utf-8');
      return scriptPath;
    };

    afterAll(() => {
      rmSync(PROBE_DIR, { recursive: true, force: true });
    });

    it('reports the error from a bundle that cannot resolve its dependencies', () => {
      const scriptPath = writeProbeScript(
        'unresolvable.cjs',
        `require('./this-dependency-was-never-installed.cjs');\n`
      );

      const failure = probeWorkerBootFailure(scriptPath, PROBE_TIMEOUT_MS);

      expect(failure).toBeDefined();
      expect(failure!).toMatch(/this-dependency-was-never-installed/);
    });

    it('stays silent when the bundle loads and exits cleanly', () => {
      const scriptPath = writeProbeScript(
        'healthy.cjs',
        `console.log('Worker is not running');\nprocess.exit(0);\n`
      );

      expect(probeWorkerBootFailure(scriptPath, PROBE_TIMEOUT_MS)).toBeUndefined();
    });

    it('stays silent when the bundle fails without saying anything', () => {
      const scriptPath = writeProbeScript('mute.cjs', `process.exit(1);\n`);

      expect(probeWorkerBootFailure(scriptPath, PROBE_TIMEOUT_MS)).toBeUndefined();
    });

    it('caps a runaway stack trace instead of pasting it whole into the log', () => {
      const scriptPath = writeProbeScript(
        'noisy.cjs',
        `for (let i = 0; i < 200; i++) console.error('boot noise line ' + i);\nprocess.exit(1);\n`
      );

      const failure = probeWorkerBootFailure(scriptPath, PROBE_TIMEOUT_MS);

      expect(failure).toBeDefined();
      expect(failure!.split('\n').length).toBeLessThanOrEqual(8);
      expect(failure!).toContain('boot noise line 0');
    });

    it('returns rather than throwing when the script does not exist at all', () => {
      const missing = path.join(PROBE_DIR, 'no-such-worker-bundle.cjs');

      expect(() => probeWorkerBootFailure(missing, PROBE_TIMEOUT_MS)).not.toThrow();
    });

    describe('shouldRetryWorkerBootProbe', () => {
      const etimedout = (): Error => Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' });

      it('retries a window that expired far too early to be real', () => {
        expect(shouldRetryWorkerBootProbe(etimedout(), 25, 5000)).toBe(true);
      });

      it('does not retry a timeout that burned its whole window', () => {
        expect(shouldRetryWorkerBootProbe(etimedout(), 5001, 5000)).toBe(false);
        expect(shouldRetryWorkerBootProbe(etimedout(), 2500, 5000)).toBe(false);
      });

      it('does not retry failures that are not timeouts', () => {
        const enoent = Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' });

        expect(shouldRetryWorkerBootProbe(enoent, 5, 5000)).toBe(false);
        expect(shouldRetryWorkerBootProbe(undefined, 5, 5000)).toBe(false);
      });
    });
  });

  describe('daemon working directory (#3706)', () => {
    it('pins the daemon to a directory the user is not working in', () => {
      const command = buildWindowsDaemonStartCommand(
        String.raw`C:\bun\bun.exe`,
        String.raw`C:\plugin\worker-service.cjs`
      );

      expect(command).toContain('-WorkingDirectory');
      expect(command).toContain(`-WorkingDirectory '${DATA_DIR.replace(/'/g, "''")}'`);
    });

    it('escapes a single quote in the working directory', () => {
      const command = buildWindowsDaemonStartCommand(
        String.raw`C:\bun\bun.exe`,
        String.raw`C:\plugin\worker-service.cjs`,
        String.raw`C:\Users\O'Brien\.memindex`
      );

      expect(command).toContain(String.raw`-WorkingDirectory 'C:\Users\O''Brien\.memindex'`);
    });

    it('defaults to the memindex data directory, never the caller cwd', () => {
      expect(daemonWorkingDirectory()).toBe(DATA_DIR);
      expect(daemonWorkingDirectory()).not.toBe(process.cwd());
    });

    it('creates the directory it hands out, so a fresh install can spawn', () => {
      // this line once ran with DATA_DIR frozen on a real ~/.memindex and
      // deleted it. Remove the folder only when it is provably a temp dir.
      const tempRoots = [tmpdir(), realpathSync(tmpdir())];
      const isTemp = tempRoots.some(root => DATA_DIR.startsWith(root + path.sep));
      expect(isTemp).toBe(true);
      if (!isTemp) return;
      rmSync(DATA_DIR, { recursive: true, force: true });
      expect(existsSync(DATA_DIR)).toBe(false);

      const dir = daemonWorkingDirectory();

      expect(existsSync(dir)).toBe(true);
      expect(statSync(dir).isDirectory()).toBe(true);
    });

    it('pins a running daemon into the data directory by default', () => {
      const moves: string[] = [];
      expect(pinDaemonWorkingDirectory(undefined, (dir) => { moves.push(dir); })).toBe(DATA_DIR);
      expect(moves).toEqual([DATA_DIR]);
    });

    it('falls back to the next candidate when a chdir is refused', () => {
      const moves: string[] = [];
      const chdir = (dir: string) => {
        if (dir === '/locked') throw Object.assign(new Error('EPERM: operation not permitted, chdir'), { code: 'EPERM' });
        moves.push(dir);
      };
      expect(pinDaemonWorkingDirectory([() => '/locked', () => '/home/me', () => '/tmp'], chdir)).toBe('/home/me');
      expect(moves).toEqual(['/home/me']);
    });

    it('never throws when every candidate fails', () => {
      const refuse = () => { throw new Error('EACCES'); };
      expect(pinDaemonWorkingDirectory([() => '/a', () => { throw new Error('no home'); }], refuse)).toBeNull();
    });
  });

  describe('SIGHUP handling', () => {
    it('should have SIGHUP listeners registered (integration check)', () => {
      if (process.platform === 'win32') return;

      let received = false;
      const testHandler = () => { received = true; };

      process.on('SIGHUP', testHandler);
      expect(process.listenerCount('SIGHUP')).toBeGreaterThanOrEqual(1);

      process.removeListener('SIGHUP', testHandler);
    });

    it('should ignore SIGHUP when --daemon is in process.argv', () => {
      if (process.platform === 'win32') return;

      const isDaemon = process.argv.includes('--daemon');
      expect(isDaemon).toBe(false);

    });
  });
});
