import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createProcessingStatusRefresher, type ProcessingStatus } from '../../../src/ui/viewer/utils/processing-status.js';

const realFetch = globalThis.fetch;
const realDocument = (globalThis as any).document;
let reads: Array<{ signal: AbortSignal; answer: (body: unknown, ok?: boolean) => void }>;

beforeEach(() => {
  reads = [];
  (globalThis as any).document = { visibilityState: 'visible' };
  globalThis.fetch = ((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init.signal!;
    reads.push({ signal, answer: (body, ok = true) => resolve(Response.json(body, { status: ok ? 200 : 503 })) });
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  })) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as any).document = realDocument;
});

function refresher(timeoutMs?: number) {
  const seen: ProcessingStatus[] = [];
  return { seen, status: createProcessingStatusRefresher(status => seen.push(status), timeoutMs) };
}

describe('viewer processing status refresher', () => {
  it('applies a valid status from the worker', async () => {
    const { seen, status } = refresher();
    const done = status.refresh();
    reads[0].answer({ isProcessing: true, queueDepth: 4 });
    await done;
    expect(seen).toEqual([{ isProcessing: true, queueDepth: 4 }]);
  });

  it('ignores malformed bodies and failed reads', async () => {
    const { seen, status } = refresher();
    for (const body of [{ isProcessing: 'yes', queueDepth: 1 }, { isProcessing: true, queueDepth: -1 }, { isProcessing: true, queueDepth: 1.5 }]) {
      const done = status.refresh();
      reads.at(-1)!.answer(body);
      await done;
    }
    const failed = status.refresh();
    reads.at(-1)!.answer({ isProcessing: true, queueDepth: 2 }, false);
    await failed;
    expect(seen).toEqual([]);
  });

  it('keeps one read in flight and skips while the page is hidden', async () => {
    const { status } = refresher();
    const first = status.refresh();
    await status.refresh();
    expect(reads).toHaveLength(1);
    reads[0].answer({ isProcessing: false, queueDepth: 0 });
    await first;
    (globalThis as any).document.visibilityState = 'hidden';
    await status.refresh();
    expect(reads).toHaveLength(1);
  });

  it('drops a read that a newer stream status overtook', async () => {
    const { seen, status } = refresher();
    const done = status.refresh();
    status.streamUpdated();
    reads[0].answer({ isProcessing: true, queueDepth: 9 });
    await done;
    expect(seen).toEqual([]);
  });

  it('aborts a hung read after its timeout and lets the next refresh start', async () => {
    const { status } = refresher(5);
    await status.refresh();
    expect(reads[0].signal.aborted).toBe(true);
    const next = status.refresh();
    expect(reads).toHaveLength(2);
    reads[1].answer({ isProcessing: false, queueDepth: 0 });
    await next;
  });

  it('aborts the read in flight and stops refreshing once closed', async () => {
    const { seen, status } = refresher();
    const done = status.refresh();
    status.close();
    await done;
    expect(reads[0].signal.aborted).toBe(true);
    await status.refresh();
    expect(reads).toHaveLength(1);
    expect(seen).toEqual([]);
  });
});
