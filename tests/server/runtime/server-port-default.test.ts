// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as os from 'node:os';
import { ServerService } from '../../../src/server/runtime/ServerService.js';
import { DisabledServerGenerationWorkerManager, DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import type { ServerServiceGraph } from '../../../src/server/runtime/types.js';

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const originalPort = process.env.MEMINDEX_SERVER_PORT;
let home: ReturnType<typeof spyOn> | undefined;

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform);
  home?.mockRestore();
  home = undefined;
  if (originalPort === undefined) delete process.env.MEMINDEX_SERVER_PORT;
  else process.env.MEMINDEX_SERVER_PORT = originalPort;
});

function portFor(platform: NodeJS.Platform, profile: string): number {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform });
  home ??= spyOn(os, 'homedir');
  home.mockReturnValue(profile);
  const graph = {
    runtime: 'server-beta', authMode: 'api-key',
    postgres: { pool: {}, bootstrap: { initialized: true, schemaVersion: 1, appliedAt: null } },
    queueManager: new DisabledServerQueueManager('test'),
    generationWorkerManager: new DisabledServerGenerationWorkerManager('test'),
  } as unknown as ServerServiceGraph;
  // Construction only: no HTTP listener, database connection, worker or state files.
  return new ServerService({ graph, persistRuntimeState: false }).getRuntimeState().port;
}

describe('server default port selection', () => {
  it('gives separate Windows profiles distinct stable ports', () => {
    delete process.env.MEMINDEX_SERVER_PORT;
    const alice = portFor('win32', String.raw`C:\Users\Alice`);
    const bob = portFor('win32', String.raw`C:\Users\Bob`);
    expect(alice).not.toBe(bob);
    expect(alice).toBeGreaterThanOrEqual(39500);
    expect(alice).toBeLessThan(40000);
    expect(portFor('win32', String.raw`c:\users\ALICE`)).toBe(alice);
  });

  it('preserves the account-derived POSIX default', () => {
    delete process.env.MEMINDEX_SERVER_PORT;
    const expected = 38877 + ((process.getuid?.() ?? 77) % 100);
    expect(portFor('linux', '/home/alice')).toBe(expected);
    expect(portFor('darwin', '/Users/alice')).toBe(expected);
  });

  it('preserves an explicit server port on every platform', () => {
    process.env.MEMINDEX_SERVER_PORT = '45123';
    expect(portFor('win32', String.raw`C:\Users\Alice`)).toBe(45123);
    expect(portFor('win32', String.raw`C:\Users\Bob`)).toBe(45123);
    expect(portFor('linux', '/home/alice')).toBe(45123);
  });
});
