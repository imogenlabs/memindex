import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { userWorkerPort } from '../../src/shared/worker-isolation.js';

/**
 * Listens on a free port that is not this account's usual worker port. A test run treats a
 * worker pinned to that port as the real one and talks to a different port instead, so a fake
 * worker that the OS happened to place there (Linux hands out ports from 32768 up, which
 * includes it) would never be reached.
 */
export async function listenOffUserWorkerPort(server: Server, host = '127.0.0.1', reserved: number = userWorkerPort()): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, host, () => { server.off('error', reject); resolve(); });
    });
    const { port } = server.address() as AddressInfo;
    if (port !== reserved) return port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  throw new Error(`Could not get a port other than ${reserved}`);
}
