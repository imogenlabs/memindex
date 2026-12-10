import { afterAll, mock } from 'bun:test';
import { createRequire } from 'module';
import { homedir, tmpdir } from 'os';
import { promisify } from 'util';
import { fileURLToPath } from 'node:url';
import { basename, dirname, isAbsolute, join, parse as parsePath, resolve, sep } from 'path';

const requireBuiltin = createRequire(import.meta.url);
const fsBuiltin = requireBuiltin('node:fs');
const { existsSync, mkdtempSync, realpathSync } = fsBuiltin;
const realHome = process.env.MEMINDEX_TEST_FORBIDDEN_HOME || homedir();
const realDataDir = join(realpathSyncOr(realHome), '.memindex');
function realpathSyncOr(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}
const realDataDirExistedAtStart = existsSync(realDataDir);
const runRoot = mkdtempSync(join(tmpdir(), 'memindex-test-run-'));
process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR = realDataDir;
// Keep the original account home across test children; every process gets a
// disposable default home before any product modules resolve integration paths.
process.env.MEMINDEX_TEST_FORBIDDEN_HOME = realHome;
if (resolve(homedir()) === resolve(realHome)) {
  const testHome = join(runRoot, 'home');
  fsBuiltin.mkdirSync(testHome, { recursive: true });
  process.env.HOME = testHome;
  process.env.USERPROFILE = testHome;
}
// Bun caches the native home at startup. Match Node's HOME-sensitive behavior.
const osBuiltin = requireBuiltin('node:os');
const nativeHomedir = osBuiltin.homedir;
const isolatedHomedir = () => process.env.HOME || process.env.USERPROFILE || nativeHomedir();
osBuiltin.homedir = isolatedHomedir;
mock.module('node:os', () => ({ ...osBuiltin, homedir: isolatedHomedir }));
// Explicit fixture overrides survive; account-owned overrides must not bypass HOME.
for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'GROK_HOME', 'KIMI_CODE_HOME', 'XDG_CONFIG_HOME',
  'HERMES_HOME', 'OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH', 'OPENCODE_CONFIG_DIR',
  'DSH_HOME', 'PI_CODING_AGENT_DIR', 'PI_CONFIG_DIR', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME',
  'APPDATA', 'LOCALAPPDATA', 'ZDOTDIR', 'GIT_CONFIG_GLOBAL', 'MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR']) {
  const value = process.env[name];
  if (value && [resolve(value), canonicalTarget(resolve(value))].some(path =>
    [resolve(realHome), realpathSyncOr(realHome)].some(home => path === home || path.startsWith(home + sep)))) delete process.env[name];
}
// Windows programs (Bun, Chrome, many DLLs) fail to start without APPDATA and LOCALAPPDATA, so
// point them inside the disposable home instead of leaving them unset.
if (process.platform === 'win32') {
  const home = process.env.USERPROFILE || process.env.HOME || runRoot;
  for (const [name, ...parts] of [['APPDATA', 'AppData', 'Roaming'], ['LOCALAPPDATA', 'AppData', 'Local']] as const) {
    if (process.env[name]) continue;
    process.env[name] = join(home, ...parts);
    fsBuiltin.mkdirSync(process.env[name]!, { recursive: true });
  }
}
if (!process.env.MEMINDEX_DATA_DIR) process.env.MEMINDEX_DATA_DIR = runRoot;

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

const isInside = (path: string, root: string): boolean => path !== root && path.startsWith(root.endsWith(sep) ? root : root + sep);
const neverDelete = [...new Set(
  [realHome, realDataDir, join(realHome, '.agent-mem'), sep]
    .flatMap(path => [resolve(path), realpathSyncOr(path)]),
)];
const containerGuards = new Set([realHome, sep].flatMap(path => [resolve(path), realpathSyncOr(path)]));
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
  if (target instanceof URL) return fileURLToPath(target);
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
  if (candidates.some(candidate => holdsProtected(candidate) || neverDelete.some(guarded => isInside(candidate, guarded) && !containerGuards.has(guarded)))) return false;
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
// Resolve the nearest existing ancestor as well as the spelling of the target,
// so a symlink followed by not-yet-created directories cannot hide a home write.
function canonicalTarget(path: string): string {
  const root = parsePath(path).root;
  let current = root;
  for (const part of path.slice(root.length).split(sep)) {
    if (!part || part === '.') continue;
    if (part === '..') { current = dirname(current); continue; }
    current = realpathSyncOr(join(current, part));
  }
  return current;
}
const protectedHomes = [...new Set([resolve(realHome), realpathSyncOr(realHome)])];
// Hosted runners keep the checkout, temp folders and tool cache under HOME.
// Locate the checkout from this preload, not cwd (which fixtures can change).
// Never let a broad temp root containing HOME exempt the account's configs.
const homeWriteRoots = [...new Set(
  [resolve(import.meta.dir, '..'), runRoot, tmpdir(), process.env.TMPDIR, process.env.TMP, process.env.TEMP,
    process.env.RUNNER_TEMP, process.env.RUNNER_TOOL_CACHE]
    .filter((root): root is string => typeof root === 'string' && root.length > 0)
    .flatMap(root => [resolve(root), canonicalTarget(resolve(root))])
    .filter(root => !protectedHomes.some(home => root === home || isInside(home, root))),
)];
const blockedWrites: string[] = [];
// Each open registers its own entry object, so a late close removes only its own.
const descriptorPaths = new Map<number, { target: unknown }>();
function forgetDescriptor(fd: number, entry: { target: unknown } | undefined): void {
  if (entry !== undefined && descriptorPaths.get(fd) === entry) descriptorPaths.delete(fd);
}
function refuseHomeWrite(name: string, target: unknown): void {
  const raw = pathOf(typeof target === 'number' ? descriptorPaths.get(target)?.target : target);
  if (raw === undefined) return;
  // Judge resolved paths only (macOS reaches its temp folder through /var -> /private/var;
  // homes and roots below are held in resolved form). Check both the entry itself (its
  // resolved folder plus its own name: a rename or symlink replaces a link there) and where
  // a link at that entry points (a write follows it).
  const absolute = isAbsolute(raw) ? raw : process.cwd() + sep + raw;
  const entry = join(canonicalTarget(dirname(absolute)), basename(absolute));
  if (![entry, canonicalTarget(absolute)].some(candidate =>
    protectedHomes.some(home => candidate === home || isInside(candidate, home)) &&
    !homeWriteRoots.some(root => candidate === root || isInside(candidate, root)))) return;
  const message = `A test tried to write to the real home: ${name}(${raw}). Use a temporary HOME.`;
  blockedWrites.push(new Error(message).stack ?? message);
  throw new Error(message);
}
// Recursive mkdir creates every missing folder on the way, even one a later `..` leaves.
function refuseMkdirPrefixes(name: string, target: unknown): void {
  const raw = pathOf(target);
  if (raw === undefined) return;
  const parts = (isAbsolute(raw) ? raw : process.cwd() + sep + raw).split(/[\\/]+/);
  for (let i = 2; i <= parts.length; i += 1) {
    const prefix = parts.slice(0, i).join(sep);
    if (!existsSync(prefix)) refuseHomeWrite(name, prefix);
  }
}
function rememberOpen(result: any, target: unknown): any {
  const raw = pathOf(target);
  if (raw !== undefined) target = canonicalTarget(isAbsolute(raw) ? raw : process.cwd() + sep + raw);
  const fd = typeof result === 'number' ? result : result.fd;
  const entry = { target };
  descriptorPaths.set(fd, entry);
  if (typeof result !== 'number') {
    for (const name of ['write', 'writev', 'writeFile', 'appendFile', 'truncate', 'chmod', 'chown', 'utimes']) {
      const original = result[name];
      if (typeof original !== 'function') continue;
      result[name] = function (...args: unknown[]) {
        try { refuseHomeWrite(`FileHandle.${name}`, target); } catch (error) { return Promise.reject(error); }
        return original.apply(this, args);
      };
    }
    const close = result.close;
    result.close = async function () {
      await close.call(this);
      forgetDescriptor(fd, entry);
    };
  }
  return result;
}
function guardWrites(host: Record<string, any>, returnsPromises: boolean): void {
  const targets: Record<string, number> = { mkdir: 0, mkdtemp: 0, writeFile: 0, appendFile: 0, copyFile: 1, cp: 1, rename: 1, symlink: 1, link: 1, truncate: 0, chmod: 0, chown: 0, utimes: 0, lchmod: 0, lchown: 0, lutimes: 0, fchmod: 0, fchown: 0, futimes: 0, ftruncate: 0, write: 0, writev: 0, createWriteStream: 0, open: 0 };
  for (const [base, index] of Object.entries(targets)) for (const name of [base, base + 'Sync']) {
    const original = host[name];
    if (typeof original !== 'function') continue;
    host[name] = function (this: unknown, ...args: unknown[]) {
      // A read-only open is allowed. Numeric flags may also request creation or truncation.
      const flags = args[1];
      const readOnly = base === 'open' && (flags === undefined || flags === 'r' || flags === 'rs' || (typeof flags === 'number' && (flags & (fsBuiltin.constants.O_WRONLY | fsBuiltin.constants.O_RDWR | fsBuiltin.constants.O_CREAT | fsBuiltin.constants.O_TRUNC | fsBuiltin.constants.O_APPEND)) === 0));
      try {
        if (base === 'link') refuseHomeWrite(name, args[0]);
        if (base === 'mkdir' && (args[1] as { recursive?: boolean } | undefined)?.recursive) refuseMkdirPrefixes(name, args[0]);
        if (!readOnly) refuseHomeWrite(name, args[index]);
      } catch (error) {
        if (returnsPromises) return Promise.reject(error);
        throw error;
      }
      if (base === 'open') {
        const raw = pathOf(args[0]);
        const openedTarget = raw === undefined ? args[0] : canonicalTarget(isAbsolute(raw) ? raw : process.cwd() + sep + raw);
        if (returnsPromises) return original.apply(this, args).then((result: unknown) => rememberOpen(result, openedTarget));
        const callback = args.at(-1);
        if (typeof callback === 'function') args[args.length - 1] = (error: unknown, fd: number) => {
          if (!error) rememberOpen(fd, openedTarget);
          callback(error, fd);
        };
        const result = original.apply(this, args);
        return name.endsWith('Sync') ? rememberOpen(result, openedTarget) : result;
      }
      return original.apply(this, args);
    };
    Object.defineProperties(host[name], Object.getOwnPropertyDescriptors(original));
  }
}
for (const name of ['close', 'closeSync']) {
  const original = fsBuiltin[name];
  fsBuiltin[name] = function (fd: number, callback?: (error: unknown) => void) {
    const entry = descriptorPaths.get(fd);
    if (name === 'closeSync') { const result = original(fd); forgetDescriptor(fd, entry); return result; }
    return original(fd, (error: unknown) => { if (!error) forgetDescriptor(fd, entry); callback?.(error); });
  };
}
const fsPromises = requireBuiltin('node:fs/promises');
const deleteNames = ['rmSync', 'rmdirSync', 'unlinkSync', 'renameSync', 'rm', 'rmdir', 'unlink', 'rename'];
const createTargets = { mkdtempSync: 0, mkdirSync: 0, writeFileSync: 0, appendFileSync: 0, copyFileSync: 1, cpSync: 1, renameSync: 1, symlinkSync: 1, mkdtemp: 0, mkdir: 0, writeFile: 0, appendFile: 0, copyFile: 1, cp: 1, rename: 1, symlink: 1 };
for (const host of new Set([fsBuiltin, fsBuiltin.promises, fsPromises])) {
  trackCreates(host, createTargets);
  guardDeletes(host, deleteNames, host !== fsBuiltin);
  guardWrites(host, host !== fsBuiltin);
}

const originalBunWrite = Bun.write;
(Bun as any).write = function (target: unknown, ...args: unknown[]) {
  try { refuseHomeWrite('Bun.write', typeof target === 'object' && target !== null && 'name' in target ? target.name : target); }
  catch (error) { return Promise.reject(error); }
  return (originalBunWrite as any)(target, ...args);
};
try {
  const probeFile = Bun.file(join(runRoot, '.bun-file-probe'));
  const fileProto = Object.getPrototypeOf(probeFile) as Record<string, unknown>;
  for (const name of ['write', 'writer']) {
    const original = fileProto[name] as (...args: unknown[]) => unknown;
    if (typeof original !== 'function') continue;
    fileProto[name] = function (this: { name?: string }, ...args: unknown[]) {
      try { refuseHomeWrite(`Bun.file().${name}`, this.name); } catch (error) {
        if (name === 'write') return Promise.reject(error);
        throw error;
      }
      return original.apply(this, args);
    };
  }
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
    throw new Error(`${blockedWrites.length} write(s) into the real home ${realHome} were blocked. First:\n${blockedWrites[0]}`);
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
