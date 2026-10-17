import type { ServerResponse } from 'http';

/**
 * Write text lines to an HTTP response one at a time, waiting whenever the
 * client is slower than the reader, so an export of any size never sits in
 * memory whole. Returns false when the client went away before the end; the
 * caller then stops reading and releases what it holds.
 *
 * A departure is noticed on the response and on its socket: under Bun a
 * streaming client that disconnects can close only the socket (the same
 * reason SSEBroadcaster listens there). Every wait settles on either, so the
 * caller's cleanup always runs.
 */
export async function writeLinesToResponse(
  res: ServerResponse,
  lines: Iterable<string> | AsyncIterable<string>,
): Promise<boolean> {
  const socket = res.socket;
  let gone = res.destroyed || res.writableEnded || socket?.destroyed === true;
  const waiters = new Set<() => void>();
  const onGone = () => {
    gone = true;
    for (const wake of waiters) wake();
    waiters.clear();
  };
  res.once('close', onGone);
  socket?.once('close', onGone);

  const until = (event: 'drain' | 'finish') => new Promise<void>(resolve => {
    if (gone) { resolve(); return; }
    const done = () => { res.off(event, done); waiters.delete(done); resolve(); };
    res.once(event, done);
    waiters.add(done);
  });

  try {
    for await (const line of lines) {
      if (gone) return false;
      if (!res.write(line + '\n')) await until('drain');
    }
    if (gone) return false;
    const finished = until('finish');
    res.end();
    await finished;
    return res.writableFinished;
  } finally {
    res.off('close', onGone);
    socket?.off('close', onGone);
    waiters.clear();
  }
}
