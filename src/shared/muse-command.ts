// SPDX-License-Identifier: Apache-2.0
import { parse } from 'shell-quote';

export interface MuseHookCommand { bun: string; script: string; event: string; dataDir?: string }

const WINDOWS_ENCODED = /^powershell\.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ([A-Za-z0-9+/=]+)$/;
const WINDOWS_START = "$ErrorActionPreference='Stop'; ";
const WINDOWS_SCRIPT = /^(?:\$env:MEMINDEX_DATA_DIR=('(?:[^']|'')*'); )?& ('(?:[^']|'')*') ('(?:[^']|'')*') 'hook' 'muse' '([a-z-]+)'; exit \$LASTEXITCODE$/;
// PowerShell ends a single-quoted string at a curly quote too, so each kind is doubled.
const powershellQuote = (value: string): string => `'${value.replace(/['\u2018-\u201B]/g, '$&$&')}'`;
const powershellUnquote = (value: string): string => value.slice(1, -1).replace(/(['\u2018-\u201B])\1/g, '$1');
const posixQuote = (value: string): string =>
  /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : "'" + value.replace(/'/g, `'"'"'`) + "'";

/**
 * The shell string Muse runs for one hook. On Windows, Muse hands it to cmd.exe
 * with every quote escaped, so no quoted path can run there: plain paths go
 * unquoted, and anything else goes through an encoded PowerShell command, which
 * needs no quotes. cmd.exe has no `env` either, so the data folder takes that
 * route too.
 */
export function museHookCommand(
  { bun, script, event, dataDir }: MuseHookCommand,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') {
    return [...(dataDir ? ['env', `MEMINDEX_DATA_DIR=${dataDir}`] : []), bun, script, 'hook', 'muse', event].map(posixQuote).join(' ');
  }
  if (!dataDir && [bun, script].every(value => /^[A-Za-z0-9_.\\/:+@-]+$/.test(value))) return `${bun} ${script} hook muse ${event}`;
  // Stop: a Bun that cannot start then ends PowerShell with exit code 1 instead of 0.
  const text = `${WINDOWS_START}${dataDir ? `$env:MEMINDEX_DATA_DIR=${powershellQuote(dataDir)}; ` : ''}& ${[bun, script, 'hook', 'muse', event].map(powershellQuote).join(' ')}; exit $LASTEXITCODE`;
  return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(text, 'utf16le').toString('base64')}`;
}

/** Reads a Windows command MemIndex wrote, in today's forms or the quoted form that never ran there. */
export function readWindowsMuseHookCommand(text: string): MuseHookCommand | null {
  const encoded = WINDOWS_ENCODED.exec(text);
  if (encoded) {
    const script = Buffer.from(encoded[1]!, 'base64').toString('utf16le');
    const match = script.startsWith(WINDOWS_START) ? WINDOWS_SCRIPT.exec(script.slice(WINDOWS_START.length)) : null;
    if (!match) return null;
    return { bun: powershellUnquote(match[2]!), script: powershellUnquote(match[3]!), event: match[4]!, ...(match[1] ? { dataDir: powershellUnquote(match[1]) } : {}) };
  }
  let argv: unknown[];
  try { argv = text.includes("'") ? parse(text) : text.split(' '); } catch { return null; }
  if (argv.some(value => typeof value !== 'string')) return null;
  const words = argv as string[];
  const dataDir = words[0] === 'env' && words[1]?.startsWith('MEMINDEX_DATA_DIR=') ? words[1].slice('MEMINDEX_DATA_DIR='.length) : undefined;
  const [bun, script, hook, muse, event, ...rest] = dataDir === undefined ? words : words.slice(2);
  if (!bun || !script || hook !== 'hook' || muse !== 'muse' || !event || !/^[a-z-]+$/.test(event) || rest.length) return null;
  return { bun, script, event, ...(dataDir ? { dataDir } : {}) };
}
