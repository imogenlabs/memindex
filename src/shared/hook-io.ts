import type { PlatformAdapter, HookResult } from '../cli/types.js';

export interface HookStderrBuffer {
  flush(): void;
  drop(): void;
  restore(): void;
}

type StderrWriter = (chunk: string | Uint8Array) => boolean;

let pinnedBypassWrite: StderrWriter | null = null;

function bypassWrite(chunk: string | Uint8Array): boolean {
  const writer = pinnedBypassWrite
    ?? (process.stderr.write.bind(process.stderr) as StderrWriter);
  return writer(chunk);
}

let bufferedChunks: string[] | null = null;
let bufferInstalled = false;

export function installHookStderrBuffer(): HookStderrBuffer {
  const realStderrWrite = process.stderr.write.bind(process.stderr) as StderrWriter;
  pinnedBypassWrite = realStderrWrite;
  bufferedChunks = [];
  bufferInstalled = true;

  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    if (bufferedChunks) {
      bufferedChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'));
    }
    return true;
  }) as typeof process.stderr.write;

  return {
    flush(): void {
      if (bufferedChunks && bufferedChunks.length > 0) {
        realStderrWrite(bufferedChunks.join(''));
      }
      bufferedChunks = [];
    },
    drop(): void {
      bufferedChunks = [];
    },
    restore(): void {
      if (!bufferInstalled) return;
      process.stderr.write = realStderrWrite as typeof process.stderr.write;
      bufferInstalled = false;
      bufferedChunks = null;
      pinnedBypassWrite = null;
    },
  };
}

export function emitDiagnostic(line: string): void {
  bypassWrite(line);
}

export class HookStdoutError extends Error {
  constructor(cause: unknown) {
    super(`Hook stdout write failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'HookStdoutError';
  }
}

export function isHookStdoutClosed(error: unknown): boolean {
  if (!(error instanceof HookStdoutError)) return false;
  return (error.cause as { code?: unknown } | undefined)?.code === 'EPIPE';
}

export function emitModelContext(adapter: PlatformAdapter, result: HookResult): void {
  if (moduleHasEmitted) {
    throw new Error('emitModelContext called twice');
  }
  const output = adapter.formatOutput(result);
  if (output === '') {
    return;
  }
  moduleHasEmitted = true;
  const line = typeof output === 'string' ? output : JSON.stringify(output);
  pendingModelContext = new Promise<void>((resolve, reject) => {
    const fail = (error: unknown) => reject(new HookStdoutError(error));
    const onError = (error: Error) => fail(error);
    const removeErrorListener = () => process.stdout.removeListener('error', onError);
    process.stdout.once('error', onError);
    try {
      process.stdout.write(`${line}\n`, (error) => {
        if (error) {
          fail(error);
          setImmediate(removeErrorListener);
        } else {
          removeErrorListener();
          resolve();
        }
      });
    } catch (error) {
      removeErrorListener();
      fail(error);
    }
  });
}

let moduleHasEmitted = false;
let pendingModelContext: Promise<void> = Promise.resolve();

export interface ExitOptions {
  skipExit?: boolean;
}

export async function exitGraceful(options: ExitOptions = {}): Promise<void> {
  if (bufferedChunks) {
    bufferedChunks = [];
  }
  await pendingModelContext;
  if (!options.skipExit) {
    process.exit(0);
  }
}

export function resetHookIoState(): void {
  moduleHasEmitted = false;
  pendingModelContext = Promise.resolve();
}
