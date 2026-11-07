export interface EventStreamHandlers {
  onOpen: () => void;
  onMessage: (data: string) => void;
  onError: () => void;
  // The worker said no (401). Retrying cannot help, so the caller should stop.
  onRefused?: () => void;
}

/**
 * Reads a server-sent event stream with fetch. The browser's EventSource cannot send the
 * install secret header, and the worker refuses a stream without it.
 */
export function openEventStream(url: string, handlers: EventStreamHandlers): { close: () => void } {
  const controller = new AbortController();
  void (async () => {
    try {
      const response = await fetch(url, { headers: { Accept: 'text/event-stream' }, signal: controller.signal });
      if (response.status === 401 && handlers.onRefused) {
        handlers.onRefused();
        return;
      }
      if (!response.ok || !response.body) throw new Error(`Stream answered ${response.status}`);
      handlers.onOpen();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
        let end = buffer.indexOf('\n\n');
        while (end !== -1) {
          const data = buffer.slice(0, end).split('\n')
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, ''))
            .join('\n');
          buffer = buffer.slice(end + 2);
          if (data) handlers.onMessage(data);
          end = buffer.indexOf('\n\n');
        }
      }
      throw new Error('Stream ended');
    } catch {
      if (!controller.signal.aborted) handlers.onError();
    }
  })();
  return { close: () => controller.abort() };
}
