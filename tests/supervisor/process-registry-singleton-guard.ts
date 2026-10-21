import { afterEach, beforeEach } from 'bun:test';
import {
  getProcessRegistry,
  getParkedSlotWaiterCount,
  getReservedSlotCount,
} from '../../src/supervisor/process-registry.js';

export function guardSharedProcessRegistrySingleton(label: string): void {
  const registry = getProcessRegistry();

  const assertClean = (when: 'before' | 'after') => {
    const parked = getParkedSlotWaiterCount();
    const reserved = getReservedSlotCount();
    const sdkEntries = registry.getAll().filter(r => r.type === 'sdk');
    if (parked !== 0 || reserved !== 0 || sdkEntries.length !== 0) {
      throw new Error(
        `[process-registry-singleton-guard:${label}] shared process-registry singleton is dirty ${when} a test — ` +
        `parkedSlotWaiterCount=${parked}, reservedSlotCount=${reserved}, leftover sdk entries=${JSON.stringify(sdkEntries.map(r => r.id))}. ` +
        `Some test (possibly in a different file sharing this bun test process) left a parked waiter, an ` +
        `unreleased slot reservation, or a fake 'sdk' registry entry behind instead of cleaning it up in its ` +
        `own afterEach/finally. Fix that leak rather than loosening this guard — a lingering waiter can resolve ` +
        `in place of an unrelated later test's own waiter via notifySlotAvailable()'s FIFO shift().`
      );
    }
  };

  beforeEach(() => assertClean('before'));
  afterEach(() => assertClean('after'));
}
