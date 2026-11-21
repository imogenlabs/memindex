// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { setImmediate } from 'node:timers/promises';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import type { ServerServiceGraph } from '../../src/server/runtime/types.js';

function serviceWith(closers: {
  queue: () => Promise<void>;
  generation: () => Promise<void>;
  pool: () => Promise<void>;
}): ServerService {
  return new ServerService({ persistRuntimeState: false, port: 0, graph: {
    runtime: 'server-beta', authMode: 'api-key',
    postgres: { pool: { end: closers.pool }, bootstrap: { initialized: true, schemaVersion: 1, appliedAt: null } },
    queueManager: { close: closers.queue }, generationWorkerManager: { close: closers.generation },
  } as unknown as ServerServiceGraph });
}

describe('server shutdown resource cleanup', () => {
  it('finishes HTTP, queues, and storage cleanup after an embedding stop rejection', async () => {
    const failure = new Error('embedding stop failed');
    const closed: string[] = [];
    const service = serviceWith({ queue: async () => { closed.push('queue'); },
      generation: async () => { closed.push('generation'); }, pool: async () => { closed.push('pool'); } });
    const owners = service as unknown as { embeddingLoop: { stop(): Promise<void> }; server: { close(): Promise<void> } };
    owners.embeddingLoop = { async stop() { closed.push('embedding'); throw failure; } };
    owners.server = { async close() { closed.push('http'); } };
    await expect(service.stop()).rejects.toBe(failure);
    expect(closed).toEqual(['embedding', 'http', 'queue', 'generation', 'pool']);
  });

  it('finishes queue and storage cleanup after HTTP close fails, preserving the HTTP error', async () => {
    const failure = new Error('HTTP close failed');
    const closed: string[] = [];
    const service = serviceWith({ queue: async () => { closed.push('queue'); throw new Error('later queue failure'); },
      generation: async () => { closed.push('generation'); }, pool: async () => { closed.push('pool'); } });
    const owners = service as unknown as { server: { close(): Promise<void> } };
    owners.server = { async close() { closed.push('http'); throw failure; } };
    await expect(service.stop()).rejects.toBe(failure);
    expect(closed).toEqual(['http', 'queue', 'generation', 'pool']);
  });

  it('waits for every background owner and closes storage after a sibling rejection', async () => {
    const failure = new Error('queue close failed');
    const closed: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const service = serviceWith({
      queue: async () => { closed.push('queue'); throw failure; },
      generation: async () => { await blocked; closed.push('generation'); },
      pool: async () => { closed.push('pool'); },
    });
    let settled = false;
    const stopping = service.stop().then(() => { settled = true; return undefined; }, error => { settled = true; return error; });
    await setImmediate();
    const finishedEarly = settled;
    release();
    expect(await stopping).toBe(failure);
    expect(finishedEarly).toBe(false);
    expect(closed).toEqual(['queue', 'generation', 'pool']);
  });

  it('runs remaining closers after a synchronous boundary failure', async () => {
    const failure = new Error('synchronous queue failure');
    const closed: string[] = [];
    const service = serviceWith({ queue: () => { throw failure; },
      generation: async () => { closed.push('generation'); }, pool: async () => { closed.push('pool'); } });
    await expect(service.stop()).rejects.toBe(failure);
    expect(closed).toEqual(['generation', 'pool']);
  });

  it('preserves a pool failure after successful boundary cleanup', async () => {
    const failure = new Error('pool close failed');
    const closed: string[] = [];
    const service = serviceWith({ queue: async () => { closed.push('queue'); },
      generation: async () => { closed.push('generation'); }, pool: async () => { closed.push('pool'); throw failure; } });
    await expect(service.stop()).rejects.toBe(failure);
    expect(closed).toEqual(['queue', 'generation', 'pool']);
  });
});
