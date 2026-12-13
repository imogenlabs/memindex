import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'events';
import { stopSpawnedChildWithEscalation } from '../../src/services/worker/ClaudeProvider.js';

function createFakeChild(exitOnSigterm: boolean) {
  const emitter = new EventEmitter();
  const signals: Array<NodeJS.Signals | number | undefined> = [];
  const child = {
    killed: false,
    exitCode: null as number | null,
    signals,
    kill(signal?: NodeJS.Signals | number) {
      signals.push(signal);
      child.killed = true;
      if (signal === 'SIGTERM' && exitOnSigterm) {
        child.exitCode = 0;
        emitter.emit('exit', 0, 'SIGTERM');
      } else if (signal === 'SIGKILL') {
        child.exitCode = 137;
        emitter.emit('exit', 137, 'SIGKILL');
      }
      return true;
    },
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
  };
  return child;
}

describe('stopSpawnedChildWithEscalation', () => {
  it('escalates to SIGKILL when a child traps SIGTERM and stays alive', async () => {
    const child = createFakeChild(false);
    stopSpawnedChildWithEscalation(child as never, 20);
    expect(child.signals).toEqual(['SIGTERM']);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('does not send SIGKILL when the child exits after SIGTERM', async () => {
    const child = createFakeChild(true);
    stopSpawnedChildWithEscalation(child as never, 20);
    expect(child.signals).toEqual(['SIGTERM']);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(child.signals).toEqual(['SIGTERM']);
  });
});
