/**
 * AMEM-78 daemon side: an updated worker waits in standby on a free port and
 * moves onto the worker port only when the launcher promotes it. Real Server
 * instances on ephemeral loopback ports; no worker, no data folder.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import net from 'net';
import { logger } from '../../src/utils/logger.js';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { listenOnEphemeralPort } from '../helpers/ephemeral-port.js';

function baseOptions(overrides: Partial<ServerOptions> = {}): ServerOptions {
  return {
    getInitializationComplete: () => false,
    getMcpReady: () => false,
    onShutdown: () => Promise.resolve(),
    onRestart: () => Promise.resolve(),
    workerPath: '/test/worker-service.cjs',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    ...overrides,
  };
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve());
  });
  const address = probe.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

async function health(port: number): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`);
  return await response.json() as Record<string, unknown>;
}

async function promote(port: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/admin/promote`, { method: 'POST' });
}

/** True when a new TCP connection to the port is refused, i.e. nothing listens there. */
async function refused(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(true));
  });
}

const servers: Server[] = [];
let spies: ReturnType<typeof spyOn>[] = [];

beforeAll(() => {
  spies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
  ];
});

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close().catch(() => {});
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

describe('worker standby and promotion (AMEM-78)', () => {
  it('reports standby on /api/health, then serves on the worker port after promotion and stops serving the standby port', async () => {
    let standby = true;
    const workerPort = await freePort();
    const server: Server = new Server(baseOptions({
      isStandby: () => standby,
      onPromote: async () => {
        await server.relisten(workerPort, '127.0.0.1');
        standby = false;
      },
    }));
    servers.push(server);
    const standbyPort = await listenOnEphemeralPort(server);

    const before = await health(standbyPort);
    expect(before.standby).toBe(true);
    expect(before.pid).toBe(process.pid);

    const response = await promote(standbyPort);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { port?: number }).port).toBe(workerPort);

    const after = await health(workerPort);
    expect(after.standby).toBeUndefined();
    expect(server.boundPort()).toBe(workerPort);
    expect(await refused(standbyPort)).toBe(true);
  });

  it('answers 500 and keeps serving the standby port when the worker port cannot be taken', async () => {
    const blocker = net.createServer();
    await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', () => resolve()));
    const address = blocker.address();
    const takenPort = address && typeof address === 'object' ? address.port : 0;
    try {
      const server: Server = new Server(baseOptions({
        isStandby: () => true,
        onPromote: () => server.relisten(takenPort, '127.0.0.1'),
      }));
      servers.push(server);
      const standbyPort = await listenOnEphemeralPort(server);

      const response = await promote(standbyPort);
      expect(response.status).toBe(500);
      expect(server.boundPort()).toBe(standbyPort);
      expect((await health(standbyPort)).standby).toBe(true);
    } finally {
      await new Promise<void>(resolve => blocker.close(() => resolve()));
    }
  });

  it('refuses promotion on a worker that is not in standby', async () => {
    let promoted = false;
    const server = new Server(baseOptions({
      isStandby: () => false,
      onPromote: async () => { promoted = true; },
    }));
    servers.push(server);
    const port = await listenOnEphemeralPort(server);

    expect((await promote(port)).status).toBe(409);
    expect(promoted).toBe(false);
    expect((await health(port)).standby).toBeUndefined();
  });
});
