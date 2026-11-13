export interface ProcessingStatus {
  isProcessing: boolean;
  queueDepth: number;
}

/** Re-reads the worker's busy status when the event stream may have missed an update. */
export function createProcessingStatusRefresher(onStatus: (status: ProcessingStatus) => void, timeoutMs = 10_000) {
  let closed = false;
  let streamVersion = 0;
  let request: AbortController | null = null;
  let requestTimeout: ReturnType<typeof setTimeout> | undefined;

  const refresh = async () => {
    if (closed || document.visibilityState === 'hidden' || request) return;
    const controller = new AbortController();
    request = controller;
    const version = streamVersion;
    // Finish a hung read before the next visible refresh can begin.
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    requestTimeout = timeout;
    try {
      const response = await fetch('/api/processing-status', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) return;
      const status = await response.json();
      if (!closed && !controller.signal.aborted && version === streamVersion
        && typeof status.isProcessing === 'boolean' && Number.isSafeInteger(status.queueDepth) && status.queueDepth >= 0) {
        onStatus({ isProcessing: status.isProcessing, queueDepth: status.queueDepth });
      }
    } catch {
      // Keep the last known status while the worker is unavailable.
    } finally {
      clearTimeout(timeout);
      if (request === controller) {
        request = null;
        requestTimeout = undefined;
      }
    }
  };

  return {
    refresh,
    /** A newer status arrived on the stream, so any read already in flight is stale. */
    streamUpdated() { streamVersion++; },
    close() {
      closed = true;
      clearTimeout(requestTimeout);
      request?.abort();
    },
  };
}
