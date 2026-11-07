import { verifiedWorkerAuth } from '../shared/worker-auth.js';

import { buildWorkerUrl, fetchStreamWithIdleTimeout } from '../shared/worker-utils.js';
import { readSseEvents } from '../shared/sse-reader.js';

export const CORPUS_STREAM_IDLE_TIMEOUT_MS = 30_000;
export const CORPUS_STREAM_ABSOLUTE_CAP_MS = 15 * 60_000;

export interface CorpusStreamTiming {
  idleTimeoutMs: number;
  absoluteCapMs: number;
}

const DEFAULT_CORPUS_STREAM_TIMING: CorpusStreamTiming = {
  idleTimeoutMs: CORPUS_STREAM_IDLE_TIMEOUT_MS,
  absoluteCapMs: CORPUS_STREAM_ABSOLUTE_CAP_MS,
};

const CORPUS_TERMINAL_EVENT_NAMES = ['result', 'error'] as const;

async function readAllText(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

export async function postCorpusRequestOverSse(
  endpoint: string,
  body: Record<string, unknown>,
  timing: CorpusStreamTiming = DEFAULT_CORPUS_STREAM_TIMING
): Promise<unknown> {
  const url = buildWorkerUrl(endpoint);
  const streamed = await fetchStreamWithIdleTimeout(
    url,
    await verifiedWorkerAuth(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
    }),
    { idleTimeoutMs: timing.idleTimeoutMs, absoluteCapMs: timing.absoluteCapMs }
  );

  if (!streamed.ok) {
    throw new Error(`Worker API error (${streamed.status}): ${await readAllText(streamed.chunks)}`);
  }

  const contentType = streamed.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream')) {
    return JSON.parse(await readAllText(streamed.chunks));
  }

  for await (const sseEvent of readSseEvents(streamed.chunks, { terminalEventNames: CORPUS_TERMINAL_EVENT_NAMES })) {
    if (sseEvent.event === 'result') {
      return JSON.parse(sseEvent.data);
    }
    if (sseEvent.event === 'error') {
      const { status, ...errorBody } = JSON.parse(sseEvent.data) as { status: number } & Record<string, unknown>;
      throw new Error(`Worker API error (${status}): ${JSON.stringify(errorBody)}`);
    }
  }
  throw new Error(`Corpus stream for ${endpoint} ended without a terminal event`);
}
