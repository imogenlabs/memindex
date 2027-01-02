import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parse, quote } from 'shell-quote';
import { writeFileAtomic, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { parseCommentedJson, writeCommentedJsonFileAtomic } from '../../shared/commented-json.js';
import { t3CodeSettingsPath } from '../../services/integrations/T3CodeInstaller.js';
import { toSpaceFreePath } from '../../services/integrations/AntigravityCliHooksInstaller.js';
import { fileIsWritable } from '../../shared/file-writable.js';
import { museHookCommand, readWindowsMuseHookCommand } from '../../shared/muse-command.js';

interface MigrationOptions {
  /** The system whose command forms to write; this computer's when left out. */
  platform?: NodeJS.Platform;
  hookScriptPath: string;
  /** Report the files that would change, and write none of them (npx memindex doctor). */
  dryRun?: boolean;
  /** Optional sink populated with hook files that could not be read or parsed. */
  unreadable?: string[];
  /** Optional sink populated during dryRun with the post-migration text of each file that would change. */
  dryRunAfter?: Map<string, string>;
  home?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  enterpriseDir?: string | null;
  antigravitySpaceFreePath?: (path: string) => string;
}
type Document = Record<string, any>;
const object = (value: unknown): value is Document => !!value && typeof value === 'object' && !Array.isArray(value);

/** Update existing integrations without re-running their setup or changing user choices. */
export function migrateInstalledHookCommands(options: MigrationOptions): string[] {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const target = resolve(options.hookScriptPath);
  const workerTarget = join(dirname(target), 'worker-service.cjs');
  if (basename(target) !== 'hook-runner.cjs' || !existsSync(target)) throw new Error('The current hook-runner.cjs bundle is missing');
  const changed: string[] = [];
  let antigravityTarget: string | undefined;
  const claude = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const ownedRoots = [dirname(target),
    join(claude, 'plugins', 'cache', 'memindex', 'memindex'),
    join(claude, 'plugins', 'marketplaces', 'memindex'),
    join(env.CODEX_HOME || join(home, '.codex'), 'plugins', 'cache', 'memindex-local', 'memindex'),
    join(env.CODEX_HOME || join(home, '.codex'), 'plugins', 'cache', 'memindex', 'memindex')];
  const ownedScript = (script: string) => ownedRoots.some(root => {
    const normalized = script.replace(/\\/g, '/');
    const prefix = root.replace(/\\/g, '/');
    return normalized.startsWith(prefix + '/') && /\/scripts\/(?:worker-service|hook-runner)\.cjs$/.test(normalized);
  });
  const command = (text: unknown, platform: string, powershell = false, receiptOwned = false): unknown => {
    if (typeof text !== 'string') return text;
    let argv: ReturnType<typeof parse>;
    const powershellTokens = powershell ? text.match(/'(?:[^']|'')*'/g) : undefined;
    if (powershell && (!powershellTokens || !/^&\s+(?:'(?:[^']|'')*'\s*){5}$/.test(text))) return text;
    try { argv = powershellTokens ? powershellTokens.map(token => token.slice(1, -1).replaceAll("''", "'")) : parse(text.replace(/^&\s+/, '')); } catch { return text; }
    if (argv[0] === 'env' && typeof argv[1] === 'string' && argv[1].startsWith('MEMINDEX_DATA_DIR=')) argv = argv.slice(2);
    if (platform === 'devin') {
      if (argv.at(-1) !== '--memindex-devin-hook') return text;
      argv = argv.slice(0, -1);
    }
    const workerStart = (platform === 'kimi' || platform === 'devin') && argv.length === 3 && argv[2] === 'start';
    if (argv.some(value => typeof value !== 'string') || !/(?:^|[\\/])bun(?:\.exe)?$/i.test(argv[0] as string)
      || (!workerStart && (argv.length !== 5 || argv[2] !== 'hook' || argv[3] !== platform || !/^[a-z][a-z-]*$/.test(argv[4] as string)))) return text;
    const script = argv[1] as string;
    if (!/[\\/](?:worker-service|hook-runner)\.cjs$/.test(script)) return text;
    const replacement = platform === 'antigravity-cli'
      ? antigravityTarget ??= (options.antigravitySpaceFreePath ?? toSpaceFreePath)(target).replace(/\\/g, '/')
      : workerStart ? workerTarget : target;
    if ((!receiptOwned && !ownedScript(script)) || script === replacement) return text;
    if (workerStart && !existsSync(workerTarget)) throw new Error('The current worker-service.cjs bundle is missing');
    if (platform === 'antigravity-cli') return [String(argv[0]).replace(/\\/g, '/'), replacement, 'hook', platform, String(argv[4])].join(' ');
    return text.replace(/"[^"\n]*[\\/](?:worker-service|hook-runner)\.cjs"|'(?:[^']|'')*[\\/](?:worker-service|hook-runner)\.cjs'|[^\s"']*[\\/](?:worker-service|hook-runner)\.cjs/g, token => {
      try { if ((powershell ? token.slice(1, -1).replaceAll("''", "'") : parse(token)[0]) !== script) return token; } catch { return token; }
      if (powershell) return `'${replacement.replace(/'/g, "''")}'`;
      if (token.startsWith('"')) return `"${replacement.replace(/[\\"$`]/g, '\\$&')}"`;
      if (token.startsWith("'")) return `'${replacement.replace(/'/g, "'\\''")}'`;
      return quote([replacement]);
    });
  };
  const read = (file: string): Document | undefined => {
    if (!existsSync(file)) return;
    let raw: string;
    try { raw = readFileSync(file, 'utf8'); }
    catch { options.unreadable?.push(file); return; }
    try { const value = parseCommentedJson(raw); return object(value) ? value : undefined; }
    catch { if (/memindex/i.test(raw)) options.unreadable?.push(file); return; }
  };
  // A file this user may not change (an administrator's Cursor hooks, a read-only mount) is
  // skipped with a warning so install and repair still finish and update every other file.
  const write = (file: string, save: () => void): boolean => {
    if (options.dryRun) return true;
    if (!fileIsWritable(file)) {
      console.warn(`memindex: could not update ${file} (no permission). Its MemIndex hooks still use the old bundle; run the install again with permission to change that file.`);
      return false;
    }
    try { save(); return true; } catch (error) {
      if (!['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException)?.code ?? '')) throw error;
      console.warn(`memindex: could not update ${file} (no permission). Its MemIndex hooks still use the old bundle; run the install again with permission to change that file.`);
      return false;
    }
  };
  const update = (file: string, edit: (value: Document) => void) => {
    const value = read(file);
    if (!value) return;
    const before = JSON.stringify(value);
    edit(value);
    const after = JSON.stringify(value);
    if (after !== before && write(file, () => writeCommentedJsonFileAtomic(file, value))) {
      if (options.dryRun) options.dryRunAfter?.set(file, after);
      changed.push(file);
    }
  };
  const entries = (value: unknown, platform: string, namespaceOwned = false): void => {
    if (Array.isArray(value)) for (const entry of value) entries(entry, platform, namespaceOwned);
    else if (object(value)) {
      if (value.type === undefined || value.type === 'command') {
        if ('command' in value) value.command = command(value.command, platform, false, namespaceOwned);
        if ('bash' in value) value.bash = command(value.bash, platform);
        if ('powershell' in value) value.powershell = command(value.powershell, platform, true);
      }
      for (const [key, child] of Object.entries(value)) if (key !== 'command' && key !== 'bash' && key !== 'powershell') entries(child, platform, namespaceOwned);
    }
  };
  const enterprise = options.enterpriseDir === undefined
    ? process.platform === 'darwin' ? '/Library/Application Support/Cursor'
      : process.platform === 'linux' ? '/etc/cursor'
        : process.platform === 'win32' ? join(env.ProgramData || 'C:\\ProgramData', 'Cursor') : null
    : options.enterpriseDir;
  const cursorPaths = new Set([join(home, '.cursor', 'hooks.json'), join(options.cwd ?? process.cwd(), '.cursor', 'hooks.json')]);
  if (enterprise) cursorPaths.add(join(enterprise, 'hooks.json'));
  for (const file of cursorPaths) update(file, value => entries(value.hooks, 'cursor'));
  update(join(home, '.codeium', 'windsurf', 'hooks.json'), value => entries(value.hooks, 'windsurf'));
  update(join(env.COPILOT_HOME || join(home, '.copilot'), 'hooks', 'memindex.json'), value => entries(value.hooks, 'copilot-cli'));
  update(join(env.GROK_HOME || join(home, '.grok'), 'hooks', 'memindex.json'), value => {
    if (value.memindexManaged === 'memindex-grok-build') entries(value.hooks, 'grok');
  });
  update(join(home, '.gemini', 'config', 'hooks.json'), value => entries(value.memindex, 'antigravity-cli', true));
  // T3 Code runs Antigravity from profile folders of its own.
  const t3Settings = env.MEMINDEX_T3CODE_SETTINGS_PATH || env.T3CODE_HOME?.trim() ? t3CodeSettingsPath({ environment: env }) : join(home, '.t3', 'userdata', 'settings.json');
  const t3Profiles = join(dirname(t3Settings), 'providers', 'antigravity');
  let profiles: string[] = [];
  try { profiles = readdirSync(t3Profiles); } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn(`memindex: could not read ${t3Profiles}, so MemIndex's hooks for Antigravity in T3 Code were not checked.`);
  }
  for (const profile of profiles) {
    update(join(t3Profiles, profile, 'config', 'hooks.json'), value => entries(value.memindex, 'antigravity-cli', true));
  }
  update(join(env.GEMINI_CLI_HOME?.trim() ? resolve(env.GEMINI_CLI_HOME.trim()) : home, '.gemini', 'settings.json'), value => entries(value.hooks, 'gemini'));
  const devinDir = process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'devin')
    : join(home, '.config', 'devin');
  update(join(devinDir, 'config.json'), value => entries(value.hooks, 'devin'));

  const kimi = join(env.KIMI_CODE_HOME || join(home, '.kimi-code'), 'config.toml');
  if (existsSync(kimi)) {
    let before = '';
    let after = '';
    try {
      before = readFileSync(kimi, 'utf8');
      after = before.replace(/(# >>> memindex kimi hooks \(managed by memindex; do not edit\) >>>\n)([\s\S]*?)(# <<< memindex kimi hooks <<<)/, (all, begin, body, end) =>
        begin + body.replace(/^(command\s*=\s*)('([^\n]*)'|"(?:\\.|[^"\\\n])*")$/gm, (_: string, prefix: string, literal: string, raw: string) => {
          const text = literal.startsWith("'") ? raw : JSON.parse(literal);
          const next = command(text, 'kimi');
          return next === text ? prefix + literal : prefix + JSON.stringify(next);
        }) + end);
    } catch {
      after = before;
      options.unreadable?.push(kimi);
    }
    if (after !== before && write(kimi, () => writeFileAtomic(kimi, after))) {
      if (options.dryRun) options.dryRunAfter?.set(kimi, after);
      changed.push(kimi);
    }
  }

  // Windows: also rewrites the quoted commands older versions wrote, which Muse could never run there.
  const museCommand = (text: unknown): unknown => {
    if ((options.platform ?? process.platform) !== 'win32') return command(text, 'muse', false, true);
    const current = typeof text === 'string' ? readWindowsMuseHookCommand(text) : null;
    if (!current || !/(?:^|[\\/])bun(?:\.exe)?$/i.test(current.bun) || !/[\\/](?:worker-service|hook-runner)\.cjs$/.test(current.script)) return text;
    return museHookCommand({ ...current, script: target }, 'win32');
  };
  const museDir = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'muse');
  const receiptPath = join(museDir, '.memindex-install.json');
  const settingsPath = join(museDir, 'settings.json');
  const receipt = read(receiptPath);
  const settings = read(settingsPath);
  if (receipt?.schema_version === 1 && object(receipt.hooks) && settings?.schema_version === 1 && object(settings.hooks)) {
    let modified = false;
    for (const [event, handlers] of Object.entries(receipt.hooks)) {
      if (!Array.isArray(handlers)) continue;
      for (const handler of [...handlers]) {
        if (!object(handler) || handler.type !== 'command') continue;
        const next = museCommand(handler.command);
        if (next === handler.command) continue;
        const groups = settings.hooks[event];
        if (Array.isArray(groups)) for (const group of groups) {
          if (!object(group) || group.matcher !== undefined || !Array.isArray(group.hooks)) continue;
          for (const entry of group.hooks) {
            if (JSON.stringify(entry) === JSON.stringify(handler)) { entry.command = next; modified = true; }
          }
        }
        const migrated = { ...handler, command: next };
        if (!handlers.some(entry => JSON.stringify(entry) === JSON.stringify(migrated))) handlers.push(migrated);
      }
    }
    if (modified) {
      // Keep uninstall ownership valid even if the settings write is interrupted.
      if (write(receiptPath, () => writeJsonFileAtomic(receiptPath, receipt))) {
        changed.push(receiptPath);
        if (write(settingsPath, () => writeJsonFileAtomic(settingsPath, settings))) {
          if (options.dryRun) options.dryRunAfter?.set(settingsPath, JSON.stringify(settings));
          changed.push(settingsPath);
        }
      }
    }
  }
  return changed;
}
