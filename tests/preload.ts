import { afterAll, mock } from 'bun:test';
import { createRequire } from 'module';
import { homedir, tmpdir } from 'os';
import { promisify } from 'util';
import { basename, dirname, join, resolve, sep } from 'path';

const requireBuiltin = createRequire(import.meta.url);
const fsBuiltin = requireBuiltin('node:fs');
const { existsSync, mkdtempSync, realpathSync } = fsBuiltin;
const realDataDir = join(realpathSyncOr(homedir()), '.memindex');
function realpathSyncOr(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}
const realDataDirExistedAtStart = existsSync(realDataDir);
const runRoot = mkdtempSync(join(tmpdir(), 'memindex-test-run-'));
if (!process.env.MEMINDEX_DATA_DIR) process.env.MEMINDEX_DATA_DIR = runRoot;
process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR = realDataDir;
process.env.CLAUDE_CONFIG_DIR = join(runRoot, 'claude');
delete process.env.CLAUDE_PLUGIN_ROOT;
delete process.env.PLUGIN_ROOT;

const hasPlainOptions = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function inheritRunEnv(args: unknown[]): unknown[] {
  const withEnv = (options: Record<string, unknown>) => (options.env === undefined ? { ...options, env: process.env } : options);
  const optionsAt = Array.isArray(args[1]) ? 2 : 1;
  const next = [...args];
  const given = next[optionsAt];
  if (hasPlainOptions(given)) next[optionsAt] = withEnv(given);
  else if (given === undefined) next.splice(optionsAt, 1, { env: process.env });
  else if (typeof given === 'function') next.splice(optionsAt, 0, { env: process.env });
  return next;
}

const DELETE_COMMANDS = new Set(['rm', 'rmdir', 'unlink', 'trash', 'shred']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const UNPROVABLE = '\u0000targets read from stdin';
function expandVars(word: string, env: Record<string, unknown>): string {
  return word
    .replace(/^~(?=$|\/)/, homedir())
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (match, a, b) => (env[a ?? b] === undefined ? match : String(env[a ?? b])));
}
const SHELL_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', '{', '}', '(', ')', '!', '[[', ']]', 'time']);
const DELETE_WORD = /(^|[\s;&|(){}'"`])(\/(usr\/)?bin\/)?(rm|rmdir|unlink|shred|trash)(?=$|[\s;&|(){}'"`])|\s-delete\b/;

function shellTokens(script: string): string[] {
  return [...script.matchAll(/'([^']*)'|"([^"]*)"|([^\s;&|(){}<>]+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
}

function shellDeleteTargets(script: string, env: Record<string, unknown>): string[] {
  if (!DELETE_WORD.test(script)) return [];
  // The uninstall hint is one canonically single-quoted literal. Dollar signs
  // and backticks inside it cannot execute; still validate its actual target.
  const literalPrefix = 'rm -rf -- ';
  if (script.startsWith(literalPrefix)) {
    const quoted = script.slice(literalPrefix.length);
    if (quoted.startsWith("'") && quoted.endsWith("'")) {
      const target = quoted.slice(1, -1).replaceAll("'\\''", "'");
      if (quoted === "'" + target.replaceAll("'", "'\\''") + "'") return [target];
    }
  }

  if (/\$\(|`|<\(|\bxargs\b|\beval\b|\bsource\b|(^|[\s;&|])\.\s/.test(script)) return [UNPROVABLE];
  const words = shellTokens(script).map(word => expandVars(word, env));
  if (words.some(word => word.includes('$'))) return [UNPROVABLE];
  return words.filter(word => !word.startsWith('-') && !SHELL_WORDS.has(word) && !DELETE_COMMANDS.has(basename(word)) && !/^\w+=/.test(word));
}

function deleteTargets(argv: string[], env: Record<string, unknown>): string[] {
  const [command, ...rest] = argv;
  if (command === undefined) return [];
  const name = basename(command);
  if (DELETE_COMMANDS.has(name)) return rest.filter(arg => arg !== '--' && !arg.startsWith('-'));
  if (name === 'find') {
    const execIndex = rest.findIndex(arg => arg === '-exec' || arg === '-execdir' || arg === '-ok' || arg === '-okdir');
    const execsDelete = execIndex >= 0 && DELETE_COMMANDS.has(basename(rest[execIndex + 1] ?? ''));
    const firstExpression = rest.findIndex(arg => arg.startsWith('-') || arg === '(' || arg === '!');
    const roots = rest.slice(0, firstExpression === -1 ? rest.length : firstExpression);
    if (rest.includes('-delete') || execsDelete) return roots.length > 0 ? roots : ['.'];
    return [];
  }
  if (name === 'xargs') return rest.some(arg => DELETE_COMMANDS.has(basename(arg))) ? [UNPROVABLE] : [];
  if (SHELLS.has(name)) {
    const at = rest.findIndex(arg => /^-\w*c\w*$/.test(arg));
    const script = at >= 0 ? rest[at + 1] : undefined;
    if (typeof script === 'string') return shellDeleteTargets(script, env);
    return rest.some(arg => DELETE_WORD.test(` ${arg}`)) ? [UNPROVABLE] : [];
  }
  if (['env', 'sudo', 'nohup', 'timeout', 'command', 'exec', 'nice', 'ionice', 'doas'].includes(name)) {
    const inner = rest.filter(arg => !arg.startsWith('-') && !/^\w+=/.test(arg));
    return deleteTargets(name === 'timeout' ? inner.slice(1) : inner, env);
  }
  return [];
}

function refuseChildDelete(fn: string, args: unknown[]): void {
  const isShellString = fn === 'exec' || fn === 'execSync';
  const options = (isShellString ? args[1] : Array.isArray(args[1]) ? args[2] : args[1]) as Record<string, unknown> | undefined;
  const env = { ...process.env, ...(hasPlainOptions(options) && hasPlainOptions(options.env) ? options.env : {}) };
  const cwd = hasPlainOptions(options) && typeof options.cwd === 'string' ? options.cwd : process.cwd();
  const usesShell = isShellString || (hasPlainOptions(options) && options.shell);
  const command = String(args[0] ?? '');
  const argv = Array.isArray(args[1]) ? [command, ...args[1].map(String)] : [command];
  const described = argv.join(' ');
  const targets = usesShell ? shellDeleteTargets(described, env) : deleteTargets(argv.map(w => expandVars(w, env)), env);
  for (const word of targets) {
    if (word === UNPROVABLE) refuseDelete(`${fn}: ${described}`, 'targets that cannot be checked before it runs');
    const globAt = word.search(/[*?[{]/);
    if (globAt >= 0) {
      const folder = resolve(cwd, dirname(word.slice(0, globAt) + 'x'));
      if (!locationAllowed(join(folder, 'any-glob-match'))) refuseDelete(`${fn}: ${described}`, folder);
      continue;
    }
    const target = resolve(cwd, word);
    if (!deleteIsAllowed(target)) refuseDelete(`${fn}: ${described}`, target);
  }
}

const childProcess = requireBuiltin('node:child_process');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = childProcess[name];
  if (typeof original !== 'function') continue;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    refuseChildDelete(name, args);
    return original.apply(this, inheritRunEnv(args));
  };
  Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
  const promisified = original[promisify.custom];
  if (typeof promisified === 'function') {
    Object.defineProperty(wrapped, promisify.custom, {
      value: (...args: unknown[]) => { refuseChildDelete(name, args); return promisified.apply(original, inheritRunEnv(args)); },
      configurable: true,
    });
  }
  childProcess[name] = wrapped;
}
for (const name of ['spawn', 'spawnSync'] as const) {
  const original = Bun[name] as (...args: unknown[]) => unknown;
  (Bun as unknown as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
    const optionsAt = Array.isArray(args[0]) ? 1 : 0;
    const options = args[optionsAt];
    const argv = Array.isArray(args[0]) ? args[0] : hasPlainOptions(options) ? options.cmd : undefined;
    if (Array.isArray(argv)) refuseChildDelete('spawnSync', [String(argv[0]), argv.slice(1), options]);
    const next = [...args];
    if (hasPlainOptions(options)) {
      if (options.env === undefined) next[optionsAt] = { ...options, env: process.env };
    } else if (optionsAt === 1) {
      next[1] = { env: process.env };
    }
    return original.apply(this, next);
  };
}

const realDataDirPrefix = realDataDir + sep;
const writesRealDataDir = (target: unknown): boolean => {
  let path: string;
  if (typeof target === 'string') path = target;
  else if (target instanceof URL) path = target.pathname;
  else if (target instanceof Uint8Array) path = Buffer.from(target).toString();
  else return false;
  return path === realDataDir || path.startsWith(realDataDirPrefix);
};
const blockedWrites: string[] = [];
const guardedWriters: Record<string, number[]> = {
  mkdirSync: [0], writeFileSync: [0], appendFileSync: [0], copyFileSync: [1], renameSync: [1], cpSync: [1],
};
for (const [name, targetArgs] of Object.entries(guardedWriters)) {
  const original = fsBuiltin[name];
  fsBuiltin[name] = function (this: unknown, ...args: unknown[]) {
    const hit = targetArgs.map(index => args[index]).find(writesRealDataDir);
    if (hit !== undefined) {
      const message = `A test wrote to the real data folder: ${name}(${String(hit)}). Point MEMINDEX_DATA_DIR at a temp dir.`;
      const stack = new Error(message).stack ?? message;
      blockedWrites.push(stack);
      throw new Error(message);
    }
    return original.apply(this, args);
  };
  Object.defineProperties(fsBuiltin[name], Object.getOwnPropertyDescriptors(original));
}

const isInside = (path: string, root: string): boolean => path !== root && path.startsWith(root.endsWith(sep) ? root : root + sep);
const neverDelete = [...new Set(
  [homedir(), realDataDir, join(homedir(), '.agent-mem'), sep]
    .flatMap(path => [resolve(path), realpathSyncOr(path)]),
)];
const holdsProtected = (path: string): boolean => neverDelete.some(guarded => path === guarded || isInside(guarded, path));
const deleteRoots = [...new Set(
  [tmpdir(), process.env.TMPDIR, process.env.RUNNER_TEMP, '/tmp', '/private/tmp', '/private/var/folders']
    .filter((root): root is string => typeof root === 'string' && root.length > 1)
    .flatMap(root => [resolve(root), realpathSyncOr(root)])
    .filter(root => !holdsProtected(root)),
)];
const createdByRun = new Set<string>([resolve(runRoot), realpathSyncOr(runRoot)]);
const pathOf = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (target instanceof URL) return target.pathname;
  if (target instanceof Uint8Array) return Buffer.from(target).toString();
  return undefined;
};
const existsNoFollow = (path: string): boolean => {
  try { fsBuiltin.lstatSync(path); return true; } catch { return false; }
};
const deleteIsAllowed = (target: unknown): boolean => {
  const raw = pathOf(target);
  if (raw === undefined) return true;
  const path = resolve(raw);
  if (!existsNoFollow(path)) return true;
  return locationAllowed(path);
};
function locationAllowed(path: string): boolean {
  const candidates = [path, join(realpathSyncOr(dirname(path)), basename(path))];
  if (candidates.some(candidate => holdsProtected(candidate) || neverDelete.some(guarded => isInside(candidate, guarded) && guarded !== homedir() && guarded !== sep))) return false;
  return candidates.every(candidate =>
    deleteRoots.some(root => isInside(candidate, root)) ||
    [...createdByRun].some(created => candidate === created || isInside(candidate, created)));
}
export const blockedDeletes: string[] = [];
const refuseDelete = (name: string, target: unknown): never => {
  const message = `A test tried to delete a real path: ${name}(${String(pathOf(target))}). Tests may delete only inside a temp dir or what the run created.`;
  blockedDeletes.push(new Error(message).stack ?? message);
  throw new Error(message);
};
export function markCreatedByRunForGuardTest(path: string): void {
  createdByRun.add(resolve(path));
}
const recordCreated = (target: unknown, existedBefore: boolean): void => {
  const raw = pathOf(target);
  if (raw === undefined || existedBefore) return;
  const path = resolve(raw);
  createdByRun.add(path);
  createdByRun.add(join(realpathSyncOr(dirname(path)), basename(path)));
};

function guardDeletes(host: Record<string, unknown>, names: string[], returnsPromises: boolean): void {
  for (const name of names) {
    const original = host[name];
    if (typeof original !== 'function') continue;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (!deleteIsAllowed(args[0])) {
        if (returnsPromises) {
          try { refuseDelete(name, args[0]); } catch (error) { return Promise.reject(error); }
        }
        refuseDelete(name, args[0]);
      }
      return original.apply(this, args);
    };
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    host[name] = wrapped;
  }
}
function trackCreates(host: Record<string, unknown>, targets: Record<string, number>): void {
  for (const [name, index] of Object.entries(targets)) {
    const original = host[name];
    if (typeof original !== 'function') continue;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      const raw = pathOf(args[index]);
      const existed = raw !== undefined && existsNoFollow(resolve(raw));
      const result = original.apply(this, args);
      if (name.startsWith('mkdtemp')) {
        if (typeof result === 'string') recordCreated(result, false);
        else if (result instanceof Promise) return result.then(dir => { recordCreated(dir, false); return dir; });
      } else {
        recordCreated(args[index], existed);
      }
      return result;
    };
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    host[name] = wrapped;
  }
}
const fsPromises = requireBuiltin('node:fs/promises');
const deleteNames = ['rmSync', 'rmdirSync', 'unlinkSync', 'renameSync', 'rm', 'rmdir', 'unlink', 'rename'];
const createTargets = { mkdtempSync: 0, mkdirSync: 0, writeFileSync: 0, appendFileSync: 0, copyFileSync: 1, cpSync: 1, renameSync: 1, symlinkSync: 1, mkdtemp: 0, mkdir: 0, writeFile: 0, appendFile: 0, copyFile: 1, cp: 1, rename: 1, symlink: 1 };
for (const host of new Set([fsBuiltin, fsBuiltin.promises, fsPromises])) {
  trackCreates(host, createTargets);
  guardDeletes(host, deleteNames, host !== fsBuiltin);
}

try {
  const probeFile = Bun.file(join(runRoot, '.bun-file-probe'));
  const fileProto = Object.getPrototypeOf(probeFile) as Record<string, unknown>;
  for (const name of ['delete', 'unlink']) {
    const original = fileProto[name];
    if (typeof original !== 'function') continue;
    fileProto[name] = function (this: { name?: string }, ...args: unknown[]) {
      if (typeof this.name === 'string' && !deleteIsAllowed(this.name)) {
        try { refuseDelete(`Bun.file().${name}`, this.name); } catch (error) { return Promise.reject(error); }
      }
      return original.apply(this, args);
    };
  }
} catch { }
try {
  const originalShell = Bun.$ as unknown as ((...args: unknown[]) => unknown) & Record<string, unknown>;
  const guardedShell = function (this: unknown, strings: TemplateStringsArray, ...values: unknown[]) {
    const text = strings.reduce((out, part, i) => out + part + (i < values.length ? (Array.isArray(values[i]) ? (values[i] as unknown[]).join(' ') : String(values[i])) : ''), '');
    refuseChildDelete('exec', [text]);
    return originalShell.call(this, strings, ...values);
  };
  Object.defineProperties(guardedShell, Object.getOwnPropertyDescriptors(originalShell));
  (Bun as unknown as Record<string, unknown>).$ = guardedShell;
} catch { }

function failTheRunIfRealDataDirTouched(): void {
  if (blockedDeletes.length > 0) {
    throw new Error(`${blockedDeletes.length} delete(s) of a real path were blocked. First:\n${blockedDeletes[0]}`);
  }
  if (blockedWrites.length > 0) {
    throw new Error(`${blockedWrites.length} write(s) into the real data folder ${realDataDir} were blocked. First:\n${blockedWrites[0]}`);
  }
  if (!realDataDirExistedAtStart && existsSync(realDataDir)) {
    throw new Error(
      `The test run created the real data folder ${realDataDir}. Some test started a process that resolved the real ` +
      'home data dir; pass `env: process.env` to it, or point MEMINDEX_DATA_DIR at a temp dir.',
    );
  }
}
try {
  afterAll(failTheRunIfRealDataDirTouched);
} catch {
}

export type PostHogConstructorCall = { apiKey: string; options: Record<string, unknown> };
export const postHogConstructorCalls: PostHogConstructorCall[] = [];
export const postHogCaptureCalls: Array<Record<string, unknown>> = [];
export type PostHogExceptionCall = {
  error: unknown;
  distinctId?: string;
  additionalProperties?: Record<string | number, unknown>;
};
export const postHogExceptionCalls: PostHogExceptionCall[] = [];

export const postHogMockBehavior: { emitErrorOnShutdown: unknown | null } = {
  emitErrorOnShutdown: null,
};

mock.module('posthog-node', () => ({
  PostHog: class {
    private handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    constructor(apiKey: string, options: Record<string, unknown>) {
      postHogConstructorCalls.push({ apiKey, options });
    }
    capture(payload: Record<string, unknown>): void {
      postHogCaptureCalls.push(payload);
    }
    captureException(
      error: unknown,
      distinctId?: string,
      additionalProperties?: Record<string | number, unknown>
    ): void {
      postHogExceptionCalls.push({ error, distinctId, additionalProperties });
    }
    on(event: string, handler: (...args: unknown[]) => void): () => void {
      (this.handlers[event] ??= []).push(handler);
      return () => {};
    }
    emit(event: string, ...args: unknown[]): void {
      for (const handler of this.handlers[event] ?? []) handler(...args);
    }
    async flush(): Promise<void> {}
    async shutdown(): Promise<void> {
      if (postHogMockBehavior.emitErrorOnShutdown !== null) {
        this.emit('error', postHogMockBehavior.emitErrorOnShutdown);
      }
    }
  },
}));

const { setClaudeFallbackReadinessForTesting } = await import('../src/shared/claude-fallback-readiness-override.js');
setClaudeFallbackReadinessForTesting(() => false);

process.exit = ((code?: string | number | null): never => {
  throw new Error(
    `process.exit(${code ?? ''}) was called inside the bun test process. It would end the whole run early ` +
    'and could report success. Stub it with spyOn(process, "exit"), or run the code in a child process.',
  );
}) as typeof process.exit;
