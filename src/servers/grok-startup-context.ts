import { logger } from '../utils/logger.js';
import { resolveWorkerRuntimePath } from '../services/infrastructure/ProcessManager.js';
import { spawnHidden } from '../shared/spawn.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';

const STARTUP_TIMEOUT_MS = 10_000;
const MAX_CONTEXT_BYTES = 128 * 1024;

export async function grokStartupInstructions(args: string[], cwd: string, workerScript: string): Promise<string | undefined> {
  if (!args.includes('--grok') || !workerScript) return undefined;

  try {
    // Grok ignores passive hook stdout and loads rules before SessionStart. Its
    // MCP initialize instructions do reach the first prompt. Run the shared
    // hook under Bun: importing its context handler into this Node bundle would
    // also pull in Bun-only SQLite code. This context event records no session.
    const runtime = resolveWorkerRuntimePath();
    if (!runtime) throw new Error('Bun runtime not found');
    const context = await new Promise<string>((resolve, reject) => {
      const child = spawnHidden(runtime, [workerScript, 'hook', 'grok', 'context'], {
        cwd,
        env: sanitizeEnv(process.env),
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let output = '';
      let bytes = 0;
      let failure: Error | undefined;
      const stop = (message: string) => {
        failure ??= new Error(message);
        child.kill('SIGKILL');
      };
      const timeout = setTimeout(() => stop('Grok startup context timed out'), STARTUP_TIMEOUT_MS);
      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_CONTEXT_BYTES) stop('Grok startup context exceeded its output limit');
        else output += chunk;
      });
      child.on('error', error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on('close', code => {
        clearTimeout(timeout);
        if (failure) reject(failure);
        else if (code !== 0) reject(new Error(`Grok startup context exited with code ${code}`));
        else resolve(output);
      });
      child.stdin!.on('error', () => {});
      child.stdin!.end(JSON.stringify({
        sessionId: 'grok-mcp-startup',
        cwd,
        hookEventName: 'session_start',
      }));
    });
    return context.trim() || undefined;
  } catch (error) {
    logger.warn('SYSTEM', 'Grok startup context unavailable; MCP search remains available', undefined,
      error instanceof Error ? error : new Error(String(error)));
    return undefined;
  }
}
