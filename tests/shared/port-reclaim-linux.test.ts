import { expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { createServer } from 'node:net';
import * as reclaim from '../../src/shared/port-reclaim.js';

it('selects only LISTEN inodes on the exact Linux TCP port', () => {
  const parse = (reclaim as any).parseProcNetTcpListenInodes;
  expect(typeof parse).toBe('function');
  const table = [
    '  sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode',
    '0: 0100007F:9779 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 12345',
    '1: 0100007F:9779 00000000:0000 01 00000000:00000000 00:00000000 00000000 1000 0 22222',
    '2: 0100007F:977A 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 33333',
    '3: 00000000000000000000000001000000:9779 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 44444',
    '4: 0100007F:9779 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 0',
  ].join('\n');
  expect(parse(table, 38777)).toEqual(['12345', '44444']);
});

it.skipIf(process.platform !== 'linux')('reads the owner of an actual Linux listening socket without external tools', async () => {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No listening fixture port');
    const owners = (reclaim as any).listListeningOwnerPidsLinux;
    expect(typeof owners).toBe('function');
    expect(owners(address.port)).toContain(process.pid);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});


it('returns no partial owners when the deadline expires inside a process FD scan', () => {
  let clock = 0;
  const table = [
    'sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode',
    '0: 0100007F:9779 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 12345',
  ].join('\n');
  const read = spyOn(fs, 'readFileSync').mockImplementation(() => table);
  const list = spyOn(fs, 'readdirSync').mockImplementation((path: any) => {
    if (path === '/proc') return ['100', '200'];
    return path === '/proc/100/fd' ? ['1'] : ['1', '2', '3'];
  });
  const link = spyOn(fs, 'readlinkSync').mockImplementation((path: any) => {
    clock += 1;
    return path === '/proc/100/fd/1' ? 'socket:[12345]' : '/dev/null';
  });
  try {
    const owners = (reclaim as any).listListeningOwnerPidsLinux(38777, {
      deadlineAt: 2,
      now: () => clock,
    });
    expect(owners).toBeNull();
  } finally {
    link.mockRestore();
    list.mockRestore();
    read.mockRestore();
  }
});
