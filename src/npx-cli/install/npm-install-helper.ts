import { execFile, spawn } from 'child_process';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { IS_WINDOWS } from '../utils/paths.js';

const TIMEOUT_MS = 5 * 60 * 1000;
const TERMINATION_GRACE_MS = 1000;

export interface NpmResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function resolveInstallTimeoutMs(): number {
  const override = process.env.MEMINDEX_INSTALL_TIMEOUT_MS;
  if (override && Number.isFinite(Number(override))) return Number(override);
  return TIMEOUT_MS;
}

export function isEresolve(stderr: string): boolean {
  return /\bERESOLVE\b/.test(stderr) || /code ERESOLVE/.test(stderr);
}

export function extractEresolveBlock(stderr: string): string {
  const start = stderr.search(/While resolving:/);
  if (start === -1) return stderr.trim();
  return stderr.slice(start).trim();
}

export function npmErrorCode(stderr: string): string | null {
  return /npm (?:error|ERR!) code (\w+)/.exec(stderr)?.[1] ?? null;
}

const INHERITED_ALLOW_SCRIPTS_ENV = /^npm_config_allow[-_]scripts$/i;

export function npmChildEnv(parentEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(parentEnv).filter(([name]) => !INHERITED_ALLOW_SCRIPTS_ENV.test(name)),
  );
}

export function runNpmStrict(cwd: string, flags: string[]): Promise<NpmResult> {
  return new Promise((resolve) => {
    const child = spawn('npm', flags, {
      cwd,
      env: npmChildEnv(sanitizeEnv(process.env)),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(IS_WINDOWS ? { shell: process.env.ComSpec ?? 'cmd.exe' } : {}),
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError: Error | null = null;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const timer = setTimeout(() => {
      timedOut = true;
      if (IS_WINDOWS) {
        forceKillTimer = setTimeout(() => {
          child.kill('SIGKILL');
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle(124);
        }, TERMINATION_GRACE_MS);
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            timeout: TERMINATION_GRACE_MS,
            windowsHide: true,
            shell: false,
            env: sanitizeEnv(process.env),
          }, (error) => {
            if (error && !settled) stderr += `\nFailed to terminate npm process tree: ${error.message}`;
          });
        }
      } else {
        child.kill('SIGTERM');
        forceKillTimer = setTimeout(() => child.kill('SIGKILL'), TERMINATION_GRACE_MS);
      }
    }, resolveInstallTimeoutMs());

    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    let settled = false;
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      resolve({
        code: timedOut ? 124 : (typeof code === 'number' ? code : 1),
        stdout,
        stderr: stderr || (spawnError ? String(spawnError.message) : ''),
        timedOut,
      });
    };

    child.on('error', (error) => { spawnError = error; settle(null); });
    child.on('close', (code) => { settle(code); });
  });
}
