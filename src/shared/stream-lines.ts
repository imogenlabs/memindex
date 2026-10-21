import type { ServerResponse } from 'http';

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
