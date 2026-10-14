// SPDX-License-Identifier: Apache-2.0
//
// The one place the worker runs git. A git that never answers (a dead network
// mount, a lock, a stuck credential helper) must cost one request some time,
// never the whole worker: a synchronous call froze health checks and sessions
// killed and restarted the worker in a loop (upstream #4741).
//
// gitRun is asynchronous and is what the worker uses. gitRunSync is for the
// short-lived hook processes that have nothing else to serve; its timeout is
// capped at 5 s so even there nothing can wait longer.

import { spawn, spawnSync } from 'child_process';
import { logger } from './logger.js';

export interface GitCommandResult {
  status: number | null;
  stdout: string;
  error: Error | undefined;
}

export const DEFAULT_GIT_TIMEOUT_MS = 5000;
export const MAX_SYNC_GIT_TIMEOUT_MS = 5000;

export function isGitTimeout(result: GitCommandResult): boolean {
  return result.error?.name === 'ETIMEDOUT';
}

export function gitRun(
  cwd: string,
  args: string[],
  timeoutMs: number = DEFAULT_GIT_TIMEOUT_MS
): Promise<GitCommandResult> {
  const command = `git -C ${cwd} ${args.join(' ')}`;
  const startTime = Date.now();
  return new Promise(resolve => {
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    const finish = (result: GitCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const duration = Date.now() - startTime;
      if (duration > 1000) {
        logger.debug('GIT', `Slow git operation: ${command} took ${duration}ms`);
      }
      resolve(result);
    };

    const child = spawn('git', ['-C', cwd, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    // Settle on the timer itself: a helper git started can keep the output
    // pipes open after git dies, so 'close' may never come.
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      child.stdout?.destroy();
      child.stderr?.destroy();
      const error = Object.assign(new Error(`git timed out after ${timeoutMs}ms`), { name: 'ETIMEDOUT' });
      logger.warn('GIT', `Git operation failed: ${command}`, { error: error.message, timedOut: true });
      finish({ status: null, stdout: '', error });
    }, timeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { stdout += chunk; });
    child.stderr?.on('data', chunk => { stderr += chunk; });

    child.once('error', error => {
      logger.warn('GIT', `Git operation failed: ${command}`, { error: error.message, timedOut: false });
      finish({ status: null, stdout: '', error });
    });
    child.once('close', (status, signal) => {
      if (timedOut) return;
      if (status !== 0) {
        logger.debug('GIT', `Git returned non-zero exit code ${status ?? signal}: ${command}`, {
          stderr: stderr.trim()
        });
        finish({ status, stdout: '', error: undefined });
        return;
      }
      finish({ status, stdout: stdout.trim(), error: undefined });
    });
  });
}

/** Blocking. Never call from the worker; the timeout is capped at 5 s. */
export function gitRunSync(
  cwd: string,
  args: string[],
  timeoutMs: number = DEFAULT_GIT_TIMEOUT_MS
): GitCommandResult {
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: Math.min(timeoutMs, MAX_SYNC_GIT_TIMEOUT_MS),
    windowsHide: true
  });
  if (result.error) {
    return { status: null, stdout: '', error: result.error };
  }
  if (result.status !== 0) {
    return { status: result.status, stdout: '', error: undefined };
  }
  return { status: 0, stdout: (result.stdout ?? '').trim(), error: undefined };
}
