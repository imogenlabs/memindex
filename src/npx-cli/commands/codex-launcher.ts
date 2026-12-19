import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildShellCommand } from '../../build/hook-shell-template.js';
import { DATA_DIR } from '../../shared/paths.js';

/**
 * The opt-in codex launcher: a small `codex` shell function that prints the
 * folder's newest MemIndex notes before Codex opens. Codex runs no hook until
 * the first message, so this is the only way to show them at launch. It is
 * never switched on by install or update; `npx memindex codex launcher on`
 * adds one marked block to the shell startup file and `off` removes it.
 */

export const LAUNCHER_BEGIN = '# >>> memindex codex launcher >>>';
export const LAUNCHER_END = '# <<< memindex codex launcher <<<';

export interface LauncherPaths {
  rcFile: string | null;
  previewScript: string;
}

export function launcherPaths(env: NodeJS.ProcessEnv = process.env, dataDir: string = DATA_DIR): LauncherPaths {
  const home = env.HOME || homedir();
  const shell = env.SHELL ?? '';
  let rcFile: string | null;
  if (shell.includes('fish')) rcFile = null;
  else if (shell.includes('zsh')) rcFile = join(env.ZDOTDIR || home, '.zshrc');
  else if (process.platform === 'darwin') {
    rcFile = ['.bash_profile', '.bash_login', '.profile'].map(name => join(home, name)).find(existsSync)
      ?? join(home, '.bash_profile');
  } else rcFile = join(home, '.bashrc');
  return { rcFile, previewScript: join(dataDir, 'bin', 'codex-preview') };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function previewScriptBody(): string {
  const command = buildShellCommand({
    host: 'codex-cli',
    requireFile: 'bun-runner.js',
    requireFileSecondary: 'hook-runner.cjs',
    trailingCommand: ['node', '"$_P/scripts/bun-runner.js"', '"$_P/scripts/hook-runner.cjs"', 'codex-preview'],
    notFoundMessage: 'memindex: plugin scripts not found',
    failOpen: true,
  });
  return [
    '#!/bin/sh',
    '# MemIndex codex launcher: prints the newest notes for this folder.',
    '# Written by `npx memindex codex launcher on`; removed by `... off`.',
    // The runner expects a hook payload on stdin; never let it read the terminal.
    `printf '{}' | ${command} 2>/dev/null`,
    '',
  ].join('\n');
}

/**
 * The block for the shell startup file. Plain `codex`, or `codex` with only
 * options, prints the list first; every subcommand (exec, resume, login...)
 * and help or version runs Codex directly. Codex always runs, with the same
 * arguments, whatever the preview does.
 */
export function launcherBlock(previewScript: string): string {
  const script = shellQuote(previewScript);
  return [
    LAUNCHER_BEGIN,
    '# Shows MemIndex notes when Codex starts. Remove: npx memindex codex launcher off',
    'codex() {',
    '  case "${1-}" in',
    '    -h|--help|-V|--version) ;;',
    `    ''|-*) [ -x ${script} ] && ${script} ;;`,
    '  esac',
    '  command codex "$@"',
    '}',
    LAUNCHER_END,
  ].join('\n');
}

/** Removes the marked block, and the blank line written before it, leaving every other line alone. */
export function withoutLauncherBlock(content: string): string {
  const begin = content.indexOf(LAUNCHER_BEGIN);
  if (begin === -1) return content;
  const endMarker = content.indexOf(LAUNCHER_END, begin);
  if (endMarker === -1) return content;
  let end = endMarker + LAUNCHER_END.length;
  if (content[end] === '\n') end += 1;
  let start = begin;
  if (start >= 2 && content.slice(start - 2, start) === '\n\n') start -= 1;
  return content.slice(0, start) + content.slice(end);
}

export function withLauncherBlock(content: string, previewScript: string): string {
  const base = withoutLauncherBlock(content);
  const separator = base === '' ? '' : base.endsWith('\n') ? '\n' : '\n\n';
  return `${base}${separator}${launcherBlock(previewScript)}\n`;
}

export function launcherIsOn(paths: LauncherPaths): boolean {
  if (!paths.rcFile || !existsSync(paths.rcFile)) return false;
  return readFileSync(paths.rcFile, 'utf8').includes(LAUNCHER_BEGIN);
}

export function switchLauncherOn(paths: LauncherPaths): void {
  if (!paths.rcFile) throw new Error('The codex launcher supports zsh and bash; fish is not supported yet.');
  mkdirSync(dirname(paths.previewScript), { recursive: true });
  writeFileSync(paths.previewScript, previewScriptBody());
  chmodSync(paths.previewScript, 0o755);
  const previous = existsSync(paths.rcFile) ? readFileSync(paths.rcFile, 'utf8') : '';
  const next = withLauncherBlock(previous, paths.previewScript);
  if (next !== previous) {
    mkdirSync(dirname(paths.rcFile), { recursive: true });
    writeFileSync(paths.rcFile, next);
  }
}

/** Returns true when a block was removed. Leaves the preview script: it does nothing on its own. */
export function switchLauncherOff(paths: LauncherPaths): boolean {
  if (!paths.rcFile || !existsSync(paths.rcFile)) return false;
  const previous = readFileSync(paths.rcFile, 'utf8');
  const next = withoutLauncherBlock(previous);
  if (next === previous) return false;
  writeFileSync(paths.rcFile, next);
  return true;
}

export function runCodexLauncherCommand(action: string | undefined, paths: LauncherPaths = launcherPaths()): number {
  switch (action) {
    case 'on':
      try {
        switchLauncherOn(paths);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 1;
      }
      console.log(`Codex launcher on. Open a new terminal, then type codex in a project folder to see its newest notes first.`);
      console.log(`It lives in ${paths.rcFile}. Turn it off with: npx memindex codex launcher off`);
      return 0;
    case 'off':
      console.log(switchLauncherOff(paths)
        ? `Codex launcher off. Open a new terminal for it to take effect.`
        : 'Codex launcher was already off.');
      return 0;
    case 'status':
    case undefined:
      console.log(launcherIsOn(paths)
        ? `Codex launcher is on (${paths.rcFile}).`
        : 'Codex launcher is off. Turn it on with: npx memindex codex launcher on');
      return 0;
    default:
      console.error('Usage: npx memindex codex launcher [on|off|status]');
      return 1;
  }
}
