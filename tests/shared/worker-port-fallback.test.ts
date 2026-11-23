import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { defaultWorkerPort, userWorkerPort } from '../../src/shared/worker-isolation.js';
import { resolveWorkerPortForBind } from '../../src/shared/worker-port-fallback.js';
import { probePortBind } from '../../src/services/infrastructure/HealthMonitor.js';

let root: string;
let context: { platform: NodeJS.Platform; home: string; env: NodeJS.ProcessEnv };
let usual: number;
const refused = { occupancy: 'unbindable' as const, bindErrorCode: 'EACCES' };
const free = { occupancy: 'free' as const };
const statePath = () => join(root, 'state', 'worker-port.json');
const resolvePort = (probe: typeof probePortBind, port = usual) => resolveWorkerPortForBind(port, probe, context);

beforeEach(() => {
  // Outside the system temp roots: exercise a real-home Windows policy without touching a real home.
  root = mkdtempSync(join(process.cwd(), '.amem405-port-'));
  context = { platform: 'win32', home: join(root, 'home'), env: { MEMINDEX_DATA_DIR: root } };
  usual = userWorkerPort('win32', context.home, context.env);
});
afterEach(() => removeTree(root, process.cwd()));

describe('Windows reserved default port', () => {
  it('binds and closes a candidate on the host, records it, and a later client resolves it', async () => {
    const checked: number[] = [];
    const result = await resolvePort(async port => {
      checked.push(port);
      return port === usual ? refused : probePortBind(port);
    });
    expect(result.port).toBeGreaterThanOrEqual(49000);
    expect(result.port).toBeLessThanOrEqual(65535);
    expect(result.bind.occupancy).toBe('free');
    expect(checked).toContain(result.port);
    expect(defaultWorkerPort(context.env, context.home, 'win32')).toBe(result.port);
    expect(userWorkerPort('win32', context.home, context.env)).toBe(result.port);
    expect(JSON.parse(readFileSync(statePath(), 'utf8'))).toEqual({ port: result.port, defaultPort: usual });
    expect(existsSync(join(root, 'settings.json'))).toBe(false);
  });

  it('keeps the recorded choice when the usual port becomes free, then replaces it if refused', async () => {
    const first = await resolvePort(async port => port === usual ? refused : free);
    const stable = await resolvePort(async () => free);
    expect(stable.port).toBe(first.port);
    const next = await resolvePort(async port => port === usual || port === first.port ? refused : free, first.port);
    expect(next.port).not.toBe(first.port);
    expect(defaultWorkerPort(context.env, context.home, 'win32')).toBe(next.port);
  });

  for (const source of ['env', 'settings', 'nested settings']) {
    it(`never replaces an explicit port from ${source}, even equal to the usual default`, async () => {
      if (source === 'env') context.env.MEMINDEX_WORKER_PORT = String(usual);
      else writeFileSync(join(root, 'settings.json'), JSON.stringify(source === 'settings'
        ? { MEMINDEX_WORKER_PORT: String(usual) } : { env: { MEMINDEX_WORKER_PORT: String(usual) } }));
      expect(await resolvePort(async () => refused)).toEqual({ port: usual, bind: refused });
      expect(existsSync(statePath())).toBe(false);
    });
  }

  it('serializes simultaneous choosers and re-reads their recorded choice', async () => {
    const probe = async (port: number) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      return port === usual ? refused : free;
    };
    const results = await Promise.all(Array.from({ length: 6 }, () => resolvePort(probe)));
    expect(new Set(results.map(result => result.port)).size).toBe(1);
    expect(JSON.parse(readFileSync(statePath(), 'utf8')).port).toBe(results[0].port);
  });

  it('makes separate launcher processes agree on the same recorded port', async () => {
    const script = `
      const { resolveWorkerPortForBind } = await import('./src/shared/worker-port-fallback.ts');
      const result = await resolveWorkerPortForBind(${usual}, async port => {
        await new Promise(resolve => setTimeout(resolve, 15));
        return port === ${usual} ? { occupancy: 'unbindable', bindErrorCode: 'EACCES' } : { occupancy: 'free' };
      }, ${JSON.stringify(context)});
      console.log(result.port);
    `;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '--eval', script], {
      cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe',
    }));
    const ports = await Promise.all(children.map(async child => {
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      return Number(output.trim());
    }));
    expect(ports[0]).toBeGreaterThanOrEqual(49000);
    expect(ports[0]).toBe(ports[1]);
    expect(defaultWorkerPort(context.env, context.home, 'win32')).toBe(ports[0]);
  });

  it('follows a newer recorded choice when a delayed launcher still holds the old replacement', async () => {
    const first = await resolvePort(async port => port === usual ? refused : free);
    const next = await resolvePort(async port => port === usual || port === first.port ? refused : free, first.port);
    const delayed = await resolvePort(async port => port === first.port ? refused : free, first.port);
    expect(delayed.port).toBe(next.port);
  });

  for (const platform of ['darwin', 'linux'] as const) {
    it(`leaves ${platform} unchanged`, async () => {
      context.platform = platform;
      expect(await resolvePort(async () => refused)).toEqual({ port: usual, bind: refused });
      expect(existsSync(statePath())).toBe(false);
    });
  }

  it('leaves isolated homes unchanged', async () => {
    context.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR = '/unused';
    expect(await resolvePort(async () => refused)).toEqual({ port: usual, bind: refused });
    expect(existsSync(statePath())).toBe(false);
  });

  it('bounds exhausted searches and preserves the original refusal', async () => {
    let probes = 0;
    expect(await resolvePort(async () => { probes++; return refused; })).toEqual({ port: usual, bind: refused });
    expect(probes).toBeLessThanOrEqual(129);
    expect(existsSync(statePath())).toBe(false);
  });

  it('ignores malformed, foreign-default and out-of-range records', () => {
    mkdirSync(join(root, 'state'));
    for (const record of ['bad json', JSON.stringify({ port: 50000, defaultPort: usual + 1 }),
      JSON.stringify({ port: 40000, defaultPort: usual }), JSON.stringify({ port: '50000', defaultPort: usual })]) {
      writeFileSync(statePath(), record);
      expect(defaultWorkerPort(context.env, context.home, 'win32')).toBe(usual);
    }
  });
});
