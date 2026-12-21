import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import path from 'path';
import { installMuseAgent } from '../../src/services/integrations/MuseAgentInstaller.js';
import {
  buildShellStartBlock,
  buildWorkerStarterScript,
  installRebootCron,
  WORKER_START_BLOCK_BEGIN,
  WORKER_START_CRON_MARKER,
  withShellStartBlock,
  type RunCrontab,
} from '../../src/services/integrations/WorkerAutorestart.js';

type Run = ReturnType<RunCrontab>;
const ok = (stdout = ''): Run => ({ status: 0, error: undefined, stdout, stderr: '' });
const noCrontab: Run = { status: 1, error: undefined, stdout: '', stderr: 'no crontab for muse' };
const missingCrontab: Run = { status: null, error: Object.assign(new Error('spawn crontab ENOENT'), { code: 'ENOENT' }), stdout: '', stderr: '' };

/** A crontab stand-in that remembers what was written. */
function fakeCrontab(initial: Run = noCrontab) {
  const state = { table: undefined as string | undefined, calls: [] as string[][] };
  const run: RunCrontab = (args, input) => {
    state.calls.push(args);
    if (args[0] === '-l') return state.table === undefined ? initial : ok(state.table);
    state.table = input ?? '';
    return ok();
  };
  return { run, state };
}

describe('Muse agent: the worker comes back without systemd', () => {
  let root: string;
  let home: string;
  let dataDir: string;
  let configPath: string;
  let logSpy: ReturnType<typeof spyOn>;
  let logged: string[];

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'muse-restart-'));
    home = path.join(root, 'home');
    dataDir = path.join(home, '.memindex');
    configPath = path.join(root, 'transcript-watch.json');
    mkdirSync(dataDir, { recursive: true });
    logged = [];
    logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.join(' ')); });
  });

  afterEach(() => {
    logSpy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  });

  const install = (extra: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = {}) =>
    installMuseAgent({
      configPath,
      museAgentHome: path.join(root, 'muse-home'),
      systemd: {
        platform: 'linux',
        // No XDG_RUNTIME_DIR: this is a machine with no systemd user session.
        env: { HOME: home, MEMINDEX_DATA_DIR: dataDir, PATH: '/usr/bin:/bin', ...env },
        runtimePath: '/opt/bun/bin/bun',
        scriptPath: '/opt/memindex/worker-service.cjs',
        workingDirectory: root,
        ...extra,
      },
    });

  it('starter script quotes every path and starts the worker with the data dir', () => {
    const script = buildWorkerStarterScript({
      runtimePath: "/opt/my bun/bin/bun",
      scriptPath: "/opt/it's here/worker-service.cjs",
      dataDir: '/data dir/.memindex',
      pathEnv: '/usr/bin:/bin',
    });
    expect(script).toContain("exec '/opt/my bun/bin/bun' --no-install '/opt/it'\\''s here/worker-service.cjs' start");
    expect(script).toContain("MEMINDEX_DATA_DIR='/data dir/.memindex'");
    expect(script).toContain('. "$HOME/.memindex/worker.env"');
  });

  it('shell block is replaced in place and leaves the rest of the file alone', () => {
    const block = buildShellStartBlock('/h/.memindex/start-worker.sh');
    const once = withShellStartBlock('export A=1\n', block);
    const twice = withShellStartBlock(once, block);
    expect(twice).toBe(once);
    expect(once.startsWith('export A=1\n')).toBe(true);
    expect(once.split(WORKER_START_BLOCK_BEGIN)).toHaveLength(2);

    const changed = withShellStartBlock(`${once}export B=2\n`, buildShellStartBlock('/other/start-worker.sh'));
    expect(changed).toContain("'/other/start-worker.sh'");
    expect(changed).not.toContain("'/h/.memindex/start-worker.sh'");
    expect(changed.endsWith('export B=2\n')).toBe(true);
    expect(withShellStartBlock('no newline', block).startsWith('no newline\n# >>>')).toBe(true);
  });

  it('cron entry keeps other lines, replaces ours, escapes % and says when crontab is missing', () => {
    const { run, state } = fakeCrontab(ok(`0 * * * * echo hi\n@reboot old ${WORKER_START_CRON_MARKER}\n`));
    expect(installRebootCron('/h/100%/start-worker.sh', run)).toBeNull();
    const lines = state.table!.trim().split('\n');
    expect(lines).toEqual([
      '0 * * * * echo hi',
      `@reboot /bin/sh '/h/100\\%/start-worker.sh' ${WORKER_START_CRON_MARKER}`,
    ]);
    expect(installRebootCron('/h/100%/start-worker.sh', run)).toBeNull();
    expect(state.table!.trim().split('\n')).toHaveLength(2);

    expect(installRebootCron('/x', () => missingCrontab)).toContain('crontab is not available');
    const failing: RunCrontab = (args) => (args[0] === '-l' ? noCrontab : { status: 1, error: undefined, stdout: '', stderr: 'denied' });
    expect(installRebootCron('/x', failing)).toContain('could not be written (denied)');
  });

  it('with cron available, writes the start script, the shell block and the cron line, and reports boot', () => {
    writeFileSync(path.join(home, '.bashrc'), 'echo hello\n');
    const { run, state } = fakeCrontab();
    const result = install({ runCrontab: run });

    expect(result.code).toBe(0);
    expect(result.restart?.level).toBe('boot');
    const starter = path.join(dataDir, 'start-worker.sh');
    expect(statSync(starter).mode & 0o111).not.toBe(0);
    expect(readFileSync(starter, 'utf-8')).toContain("'/opt/memindex/worker-service.cjs' start");
    for (const file of ['.profile', '.bashrc']) {
      expect(readFileSync(path.join(home, file), 'utf-8')).toContain(`/bin/sh '${starter}'`);
    }
    expect(readFileSync(path.join(home, '.bashrc'), 'utf-8').startsWith('echo hello\n')).toBe(true);
    expect(state.table).toContain(`@reboot /bin/sh '${starter}'`);
    expect(logged.join('\n')).toContain('cron @reboot entry starts the worker at boot, if a cron service runs');

    // Running setup again changes nothing.
    const profileBefore = readFileSync(path.join(home, '.profile'), 'utf-8');
    install({ runCrontab: run });
    expect(readFileSync(path.join(home, '.profile'), 'utf-8')).toBe(profileBefore);
    expect(state.table!.match(/@reboot/g)).toHaveLength(1);
  });

  it('with no cron, says plainly that the worker restarts only when a shell opens, and still installs', () => {
    const result = install({ runCrontab: () => missingCrontab });
    expect(result.code).toBe(0);
    expect(result.restart?.level).toBe('login');
    expect(result.restart?.summary).toContain('Nothing starts the worker at boot');
    expect(result.restart?.summary).toContain('only when a login or interactive shell opens');
    expect(result.restart?.summary).toContain("your agent's own scheduler");
    expect(readFileSync(path.join(home, '.profile'), 'utf-8')).toContain(WORKER_START_BLOCK_BEGIN);
  });

  it('when nothing can restart the worker, setup fails loudly instead of looking successful', () => {
    // A directory where ~/.profile should be, and no crontab.
    mkdirSync(path.join(home, '.profile'));
    const result = install({ runCrontab: () => missingCrontab });
    expect(result.code).toBe(1);
    expect(result.restart?.level).toBe('none');
    expect(result.restart?.summary).toContain('Nothing on this machine can restart the worker');
    expect(result.restart?.summary).toContain(`/bin/sh ${path.join(dataDir, 'start-worker.sh')}`);
    expect(logged.join('\n')).toContain('WARNING: Nothing on this machine can restart the worker');
    // The transcript watch itself was still written.
    expect(existsSync(configPath)).toBe(true);
  });

  it('fails when the worker program cannot be found, since no start script can be written', () => {
    const result = install({ scriptPath: null });
    expect(result.code).toBe(1);
    expect(result.restart?.level).toBe('none');
  });

  it('does not touch the shell or cron when systemd enabled the service, and flags missing lingering', () => {
    const { run, state } = fakeCrontab();
    const sysRun = () => ({ status: 0, error: undefined, stderr: '' });
    const runtimeDir = path.join(root, 'run');
    mkdirSync(runtimeDir);
    writeFileSync(path.join(runtimeDir, 'bus'), '');
    const env = { XDG_RUNTIME_DIR: runtimeDir };

    const boot = install({ runCrontab: run, runSystemctl: sysRun, runLoginctl: sysRun }, env);
    expect(boot.restart?.level).toBe('boot');
    const noLinger = install({ runCrontab: run, runSystemctl: sysRun, runLoginctl: () => ({ status: 1, error: undefined, stderr: 'denied' }) }, env);
    expect(noLinger.code).toBe(0);
    expect(noLinger.restart?.level).toBe('login');
    expect(existsSync(path.join(home, '.profile'))).toBe(false);
    expect(existsSync(path.join(dataDir, 'start-worker.sh'))).toBe(false);
    expect(state.calls).toEqual([]);
  });

  it('falls back when the user bus exists but systemctl cannot enable the unit', () => {
    const runtimeDir = path.join(root, 'run');
    mkdirSync(runtimeDir);
    writeFileSync(path.join(runtimeDir, 'bus'), '');
    const result = install(
      { runCrontab: fakeCrontab().run, runSystemctl: () => ({ status: 1, error: undefined, stderr: 'Failed to connect to bus' }), runLoginctl: () => ({ status: 0, error: undefined, stderr: '' }) },
      { XDG_RUNTIME_DIR: runtimeDir },
    );
    expect(result.restart?.level).toBe('boot');
    expect(existsSync(path.join(dataDir, 'start-worker.sh'))).toBe(true);
  });

  it('respects MEMINDEX_WORKER_AUTOSTART=false: nothing is installed to restart the worker', () => {
    const result = install({ runCrontab: fakeCrontab().run }, { MEMINDEX_WORKER_AUTOSTART: 'false' });
    expect(result.code).toBe(0);
    expect(result.restart?.level).toBe('off');
    expect(existsSync(path.join(home, '.profile'))).toBe(false);
  });

  it('leaves other platforms alone', () => {
    const result = install({ platform: 'darwin' });
    expect(result).toEqual({ code: 0 });
  });

  it('the generated start script runs the worker with the right arguments and environment', () => {
    const calls = path.join(root, 'calls.txt');
    const fakeRuntime = path.join(root, 'fake bun');
    writeFileSync(fakeRuntime, `#!/bin/sh\necho "$@" > '${calls}'\necho "dir=$MEMINDEX_DATA_DIR key=$FROM_ENV_FILE" >> '${calls}'\n`);
    chmodSync(fakeRuntime, 0o755);
    writeFileSync(path.join(home, '.memindex', 'worker.env'), 'FROM_ENV_FILE=yes\n');
    const result = install({ runtimePath: fakeRuntime, runCrontab: () => missingCrontab });
    expect(result.code).toBe(0);

    const run = spawnSync('/bin/sh', [path.join(dataDir, 'start-worker.sh')], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf-8' });
    expect(run.status).toBe(0);
    expect(readFileSync(calls, 'utf-8').trim().split('\n')).toEqual([
      '--no-install /opt/memindex/worker-service.cjs start',
      `dir=${dataDir} key=yes`,
    ]);
  });
});
