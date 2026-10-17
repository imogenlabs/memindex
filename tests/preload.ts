import { afterAll, mock } from 'bun:test';
import { createRequire } from 'module';
import { homedir, tmpdir } from 'os';
import { promisify } from 'util';
import { basename, dirname, join, resolve, sep } from 'path';

/**
 * Data-dir isolation (AMEM-26). No test may touch the real ~/.memindex.
 *
 * src/shared/paths.ts freezes DATA_DIR at first evaluation (env MEMINDEX_DATA_DIR
 * wins), and module-level consts like ProcessManager's PID_FILE inherit that
 * frozen value, so the env var must point at a safe directory BEFORE any module
 * loads. This preload runs first (bunfig.toml [test].preload), so it pins the
 * data dir to a fresh per-run temp dir. Tests that want tighter
 * isolation still override per-file; this only fills the default. The temp dir
 * is leaked on purpose: an afterAll here could rip it out from under frozen
 * module constants while later test files still run.
 *
 * Why children need help: Bun (1.3.x) does not hand runtime changes to
 * process.env on to a child started without an explicit `env`. A child spawned
 * as `Bun.spawn([bun, script])` would see the original shell environment, resolve
 * the real ~/.memindex and write its settings and logs there. The spawn wrappers
 * below make "no env given" mean "the env this run set up".
 *
 * Why it fails loudly, three ways: MEMINDEX_TEST_FORBIDDEN_DATA_DIR names the real
 * data dir and resolveDataDir() throws if it would return it (in this process or
 * any child); in-process writes into the real folder are blocked at the fs call and
 * named by their stack; and if the folder did not exist when the run began but does
 * when it ends, the run fails at the end.
 */
// fs is reached through require, never a static import: an ESM namespace snapshots
// its exports the first time anything imports it, and the guard below has to patch
// them before that happens or later `import { mkdirSync } from 'fs'` would miss it.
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

// Deletes from child processes (AMEM-43). The fs guard below sees only this
// process, so a test could still delete a real folder with `rm -rf` in a child.
// Every rm/rmdir/unlink/trash/shred and `find -delete` handed to spawn, exec or a
// shell is checked against the same rule before the child starts.
const DELETE_COMMANDS = new Set(['rm', 'rmdir', 'unlink', 'trash', 'shred']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const UNPROVABLE = '\u0000targets read from stdin';
function expandVars(word: string, env: Record<string, unknown>): string {
  return word
    .replace(/^~(?=$|\/)/, homedir())
    // An unset variable stays spelled out, which makes the command uncheckable.
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (match, a, b) => (env[a ?? b] === undefined ? match : String(env[a ?? b])));
}
const SHELL_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', '{', '}', '(', ')', '!', '[[', ']]', 'time']);
const DELETE_WORD = /(^|[\s;&|(){}'"`])(\/(usr\/)?bin\/)?(rm|rmdir|unlink|shred|trash)(?=$|[\s;&|(){}'"`])|\s-delete\b/;

function shellTokens(script: string): string[] {
  return [...script.matchAll(/'([^']*)'|"([^"]*)"|([^\s;&|(){}<>]+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
}

// A shell program is not parsed, it is over-approximated: when it contains any
// delete at all, EVERY path-like word anywhere in it must be safe to delete, and
// anything whose targets cannot be known before it runs is refused outright.
function shellDeleteTargets(script: string, env: Record<string, unknown>): string[] {
  if (!DELETE_WORD.test(script)) return [];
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
  // xargs feeds targets from stdin, which cannot be checked before it runs; any
  // delete command anywhere in its arguments is refused, options or not.
  if (name === 'xargs') return rest.some(arg => DELETE_COMMANDS.has(basename(arg))) ? [UNPROVABLE] : [];
  if (SHELLS.has(name)) {
    const at = rest.findIndex(arg => /^-\w*c\w*$/.test(arg));
    const script = at >= 0 ? rest[at + 1] : undefined;
    if (typeof script === 'string') return shellDeleteTargets(script, env);
    // A shell reading a script file or stdin cannot be checked; refuse if it could delete.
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
    // A glob can match anything in the folder it expands in, existing or not yet
    // spelled out (`rm -rf ~/.mem*`), so that folder itself must be a safe place.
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
  // Keep everything else on the function (name, length, the util.promisify.custom
  // hook that makes promisify(execFile) resolve { stdout, stderr }), then route the
  // promisified form through the same env default.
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

// Writes from this process. A test that reaches the real folder through some path
// the env var does not cover (a hand-built `~/.memindex`, a mocked paths module)
// is stopped at the write and named by its stack, instead of quietly polluting
// someone's live memory.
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

// Deletes from this process (AMEM-43). On 15 Oct 2026 a run that skipped this file
// let process-manager.test.ts rmSync(DATA_DIR, { recursive: true }) and wiped a real
// ~/.memindex. Blocking writes was not enough: a delete needs no write. So a test may
// delete only inside a temp dir, or something this run itself created; anything else
// throws, whatever folder it is. The rule does not depend on the data dir at all.
const isInside = (path: string, root: string): boolean => path !== root && path.startsWith(root.endsWith(sep) ? root : root + sep);
// Never deletable, whatever the temp settings say: a TMPDIR of $HOME must not turn
// the live memory into scratch space.
const neverDelete = [...new Set(
  [homedir(), realDataDir, join(homedir(), '.claude-mem'), join(homedir(), '.agent-mem'), sep]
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
  if (!existsNoFollow(path)) return true; // nothing there to lose
  return locationAllowed(path);
};
// Both the spelled path and the physical one (every ancestor resolved) must be
// safe: a lexically harmless /tmp/link/.memindex can lead through a symlink home.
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
/** For the guard's own test: its probes are made by a child, so the run does not know it made them. */
export function markCreatedByRunForGuardTest(path: string): void {
  createdByRun.add(resolve(path));
}
const recordCreated = (target: unknown, existedBefore: boolean): void => {
  const raw = pathOf(target);
  if (raw === undefined || existedBefore) return;
  // Record the path itself and its physical parent, never what a symlink points
  // at: realpath on a new link would bless its whole target folder.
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
        // The promise API reports failure as a rejection, never a synchronous throw.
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

// Bun's own delete surfaces (AMEM-43): Bun.file(path).delete()/.unlink() and the
// Bun.$ shell go around node:fs and child_process entirely.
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
} catch { /* this Bun has no file deletion API to guard */ }
try {
  const originalShell = Bun.$ as unknown as ((...args: unknown[]) => unknown) & Record<string, unknown>;
  const guardedShell = function (this: unknown, strings: TemplateStringsArray, ...values: unknown[]) {
    const text = strings.reduce((out, part, i) => out + part + (i < values.length ? (Array.isArray(values[i]) ? (values[i] as unknown[]).join(' ') : String(values[i])) : ''), '');
    refuseChildDelete('exec', [text]);
    return originalShell.call(this, strings, ...values);
  };
  Object.defineProperties(guardedShell, Object.getOwnPropertyDescriptors(originalShell));
  (Bun as unknown as Record<string, unknown>).$ = guardedShell;
} catch { /* Bun.$ not replaceable here */ }

// bun test does not fire process 'exit' handlers, but a hook registered here runs
// once at the end of the run. A write error that code swallowed, or a folder made
// by a child process, still fails the run here. A script started with `bun file.ts`
// from the repo root loads this file too, where afterAll() refuses to register.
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
  // not inside bun test
}

/**
 * Global posthog-node mock, registered via bunfig.toml [test].preload BEFORE
 * any test file or src module loads. It must be global, not per-file:
 *
 *  1. telemetry.ts imports PostHog at module top level, and many src modules
 *     (ResponseProcessor, SessionRoutes, SearchRoutes, worker-service, ...)
 *     transitively import telemetry.ts. The whole suite runs in one bun
 *     process, so a per-file mock.module registers too late once any earlier
 *     test file has touched those modules — the cached telemetry module keeps
 *     the real PostHog binding.
 *  2. Telemetry tests turn consent on with a fake key, so without this mock a
 *     full-suite run would construct a REAL PostHog client and try to flush
 *     fabricated test events (flushAt: 20 / flushInterval: 10s vs a ~25s
 *     suite). Since AMEM-24 telemetry is off by default and no key ships.
 *
 * Tests assert against these recorded calls — see
 * tests/telemetry/telemetry-client.test.ts.
 */
export type PostHogConstructorCall = { apiKey: string; options: Record<string, unknown> };
export const postHogConstructorCalls: PostHogConstructorCall[] = [];
export const postHogCaptureCalls: Array<Record<string, unknown>> = [];
/**
 * Records captureException(error, distinctId, additionalProperties) calls so
 * Phase 3 error-capture tests can assert on the $exception payload (redacted
 * message/stack, $process_person_profile:false, occurrence_count) without a
 * real client. Mirrors postHogCaptureCalls. Reset per-file like the others.
 */
export type PostHogExceptionCall = {
  error: unknown;
  distinctId?: string;
  additionalProperties?: Record<string | number, unknown>;
};
export const postHogExceptionCalls: PostHogExceptionCall[] = [];

/**
 * Behavior knob for the mock below. When `emitErrorOnShutdown` is set, the
 * next shutdown() call emits it through every handler registered via
 * on('error', ...) before resolving — simulating posthog-node's real
 * delivery-failure surface (shutdown() swallows fetch errors internally; the
 * public error emitter is the only failure signal). Tests that set it MUST
 * reset it to null afterwards.
 */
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
    /** Test-only trigger mirroring the real SDK's internal emitter. */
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

/**
 * The provider fallback defaults to the Anthropic plan and is used only when a
 * Claude login or key exists (src/shared/claude-fallback-readiness.ts). That
 * check reads the developer's real ~/.claude.json and Claude credentials, so
 * pin it to "no Claude login" for every test: a suite must not pass or fail
 * depending on whether the machine running it is signed in to Claude. Tests
 * that exercise the Claude fallback opt in with setClaudeFallbackReadinessForTesting
 * (imported from the import-free override module so nothing else loads early).
 */
const { setClaudeFallbackReadinessForTesting } = await import('../src/shared/claude-fallback-readiness-override.js');
setClaudeFallbackReadinessForTesting(() => false);

/**
 * No test may end the run (AMEM-73). `process.exit()` inside the bun test
 * process stops the whole run with that exit code, so an exit(0) reached from a
 * test made CI green after 5,564 of ~9,000 tests, with five failures never run
 * (PR #51). Here it throws instead, which fails the test that reached it and
 * names the call. Tests that check exit handling still stub it with
 * spyOn(process, 'exit'), and restoring that spy brings back this guard.
 * Children the tests spawn are separate processes without this preload, so
 * their exits are untouched.
 */
process.exit = ((code?: string | number | null): never => {
  throw new Error(
    `process.exit(${code ?? ''}) was called inside the bun test process. It would end the whole run early ` +
    'and could report success. Stub it with spyOn(process, "exit"), or run the code in a child process.',
  );
}) as typeof process.exit;
