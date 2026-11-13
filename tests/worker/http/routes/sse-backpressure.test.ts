import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import type { Response } from 'express';
import { SSEBroadcaster } from '../../../../src/services/worker/SSEBroadcaster.js';

class Client extends EventEmitter {
  frames: string[] = [];
  blocked = false;
  destroyed = false;
  writableEnded = false;
  write(frame: string): boolean { this.frames.push(frame); return !this.blocked; }
  destroy(): this { this.destroyed = true; return this; }
  response(): Response { return this as unknown as Response; }
}

describe('SSE backpressure', () => {
  it('waits for drain and sends each accepted frame once in order', () => {
    const broadcaster = new SSEBroadcaster();
    const client = new Client();
    broadcaster.addClient(client.response());
    client.blocked = true;
    for (const sequence of [1, 2, 3]) broadcaster.broadcast({ type: 'processing_status', sequence });
    expect(client.frames).toHaveLength(2);
    client.blocked = false;
    client.emit('drain');
    expect(client.frames.slice(1).map(frame => JSON.parse(frame.slice(6)).sequence)).toEqual([1, 2, 3]);
    client.emit('drain');
    expect(client.frames).toHaveLength(4);
    client.emit('close');
    expect(client.listenerCount('drain')).toBe(0);
  });

  it('disconnects a consumer whose UTF-8 queue exceeds its budget while serving other consumers', () => {
    const broadcaster = new SSEBroadcaster();
    const slow = new Client();
    slow.blocked = true;
    const healthy = new Client();
    broadcaster.addClient(slow.response());
    broadcaster.addClient(healthy.response());
    const text = 'é'.repeat(400 * 1024);
    broadcaster.broadcast({ type: 'new_observation', sequence: 1, text });
    expect(slow.destroyed).toBe(false);
    broadcaster.broadcast({ type: 'new_observation', sequence: 2, text });
    expect(slow.destroyed).toBe(true);
    expect(healthy.frames).toHaveLength(3);
    expect(slow.frames).toHaveLength(1);
    expect(broadcaster.getClientCount()).toBe(1);
    expect(slow.listenerCount('drain')).toBe(0);
    slow.emit('close');
    healthy.emit('close');
  });

  it('drops queued frames when an idle connection is removed', () => {
    const broadcaster = new SSEBroadcaster();
    const client = new Client();
    client.blocked = true;
    broadcaster.addClient(client.response());
    broadcaster.broadcast({ type: 'processing_status' });
    broadcaster.removeClient(client.response());
    client.blocked = false;
    client.emit('drain');
    expect(client.frames).toHaveLength(1);
    expect(client.listenerCount('drain')).toBe(0);
    client.emit('close');
  });
});


it('flushes real Writable backpressure once per accepted frame', async () => {
  const frames: string[] = [];
  let finishWrite!: () => void;
  const stream = new Writable({ highWaterMark: 1, write(chunk, _encoding, callback) {
    frames.push(chunk.toString());
    finishWrite = callback;
  } });
  const broadcaster = new SSEBroadcaster();
  try {
    broadcaster.addClient(stream as unknown as Response);
    broadcaster.broadcast({ type: 'processing_status', sequence: 1 });
    broadcaster.broadcast({ type: 'processing_status', sequence: 2 });
    expect(frames).toHaveLength(1);
    for (let frame = 0; frame < 3; frame++) {
      finishWrite();
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    expect(frames.slice(1).map(frame => JSON.parse(frame.slice(6)).sequence)).toEqual([1, 2]);
  } finally {
    stream.destroy();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  expect(broadcaster.getClientCount()).toBe(0);
  expect(stream.listenerCount('drain')).toBe(0);
});
