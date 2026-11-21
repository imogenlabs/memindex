import { expect, test } from 'bun:test';
import { buildDetachedWorkerDaemonSpawn } from '../../src/services/infrastructure/ProcessManager.js';

for (const [platform, setsid] of [['win32', false], ['linux', true], ['linux', false], ['darwin', false]] as const) {
  test(`disables implicit package installation before the daemon script on ${platform} with setsid=${setsid}`, () => {
    const runtime = platform === 'win32' ? 'C:\\Tools\\bun.exe' : '/tools/bun';
    const script = platform === 'win32' ? 'C:\\Plugin Folder\\worker.cjs' : '/plugin folder/worker.cjs';
    const env = { MEMINDEX_WORKER_PORT: '39001' };
    const launch = buildDetachedWorkerDaemonSpawn(runtime, script, env, platform, setsid);
    const args = setsid ? launch.args.slice(1) : launch.args;
    expect(args).toEqual(['--no-install', script, '--daemon']);
    expect(launch.options.env).toBe(env);
    expect(launch.options.detached).toBe(true);
    expect(launch.options.stdio).toBe('ignore');
  });
}
