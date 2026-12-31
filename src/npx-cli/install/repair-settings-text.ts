// The ESM build: the package's default UMD build crashes the command-line bundle (see src/shared/commented-json.ts).
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser/lib/esm/main.js';

// The repair `npx memindex update` makes to a tool's MemIndex search setting, kept apart from any
// file or machine so it can be checked against every kind of settings file.

/** Windows paths read the same whichever slash or doubled backslash a file used. */
export const normalize = (value: string): string => value.replace(/\\\\/g, '\\').replace(/\\/g, '/');

export const MEMINDEX_SCRIPT = /\/scripts\/(?:mcp-server|hook-runner|worker-service)\.cjs$/;
const VERSION_FOLDER = /\/plugins\/cache\/memindex\/memindex\//;
export const CELLAR_RUNTIME = /\/Cellar\/(?:node|bun)\/[^/]+\/bin\/(node|bun)$/;

/**
 * The folders MemIndex installs its scripts into, as migrate-hook-commands.ts owns them: Claude
 * Code's marketplace and version folders, and Codex's own copies. A script anywhere else (a
 * developer's checkout, a fork) belongs to someone else and is never rewritten.
 */
const OWNED_FOLDER = /\/plugins\/(?:marketplaces\/memindex\/(?:plugin\/)?|cache\/memindex\/memindex\/[^/]+\/|cache\/memindex-local\/memindex\/[^/]+\/)scripts\//;

/** A path to one of MemIndex's own installed scripts. */
export const isMemIndexScript = (value: unknown): value is string =>
  typeof value === 'string' && MEMINDEX_SCRIPT.test(normalize(value)) && OWNED_FOLDER.test(normalize(value));

/** A MemIndex script path that will not work after this update: missing, or inside a version folder. */
export const isStaleScript = (value: string, exists: (path: string) => boolean): boolean =>
  VERSION_FOLDER.test(normalize(value)) || !exists(value);

export const entryAt = (document: Record<string, any> | undefined, path: string[]): Record<string, any> | undefined => {
  let value: any = document;
  for (const key of path) value = value && typeof value === 'object' ? value[key] : undefined;
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
};

/** What the repair asks of the machine, so the same repair can run against a model in checks. */
export interface RepairDeps {
  exists: (path: string) => boolean;
  stableRuntime: (command: unknown) => string | null;
}

/**
 * The repair for one MemIndex search entry: the index and new value of each out-of-date script in its
 * args, and a new command when it runs from a Homebrew version folder. Null when it needs nothing.
 * The path MemIndex would write now is never out of date, even when it is itself in a version folder.
 */
export function repairedEntry(entry: Record<string, any> | undefined, currentServer: string | null, deps: RepairDeps): { args?: [number, string][]; command?: string } | null {
  if (!entry || !Array.isArray(entry.args) || !entry.args.some(isMemIndexScript)) return null;
  const normalizedCurrent = currentServer ? normalize(currentServer) : null;
  const stale = (arg: unknown) => isMemIndexScript(arg) && normalize(arg) !== normalizedCurrent && isStaleScript(arg, deps.exists);
  const args = currentServer ? entry.args.flatMap((arg, index): [number, string][] => stale(arg) ? [[index, currentServer]] : []) : [];
  const runtime = deps.stableRuntime(entry.command);
  if (args.length === 0 && !runtime) return null;
  return { ...(args.length ? { args } : {}), ...(runtime ? { command: runtime } : {}) };
}

const BOM = '\uFEFF';

/** JSON with comments and trailing commas, rejecting syntax errors rather than recovering. */
export function parseSettingsJson(raw: string): unknown {
  const errors: ParseError[] = [];
  const value = parse(raw.startsWith(BOM) ? raw.slice(1) : raw, errors, { allowTrailingComma: true });
  if (errors.length) throw new SyntaxError('Invalid JSON configuration');
  return value;
}

/**
 * The settings text with only the out-of-date paths inside MemIndex's own entry rewritten, one value at
 * a time, so comments and layout around them stay. Text that does not parse, or has no MemIndex entry,
 * or nothing out of date, comes back exactly as it was. A leading byte-order mark is kept.
 */
export function repairSettingsText(raw: string, entry: string[], currentServer: string | null, deps: RepairDeps): string {
  const bom = raw.startsWith(BOM) ? BOM : '';
  const body = raw.slice(bom.length);
  const errors: ParseError[] = [];
  const document = parse(body, errors, { allowTrailingComma: true });
  if (errors.length) return raw;
  const repair = repairedEntry(entryAt(document, entry), currentServer, deps);
  if (!repair) return raw;
  const format = { formattingOptions: { insertSpaces: !/^\t/m.test(body), tabSize: 2, eol: body.includes('\r\n') ? '\r\n' : '\n' } };
  let next = body;
  for (const [index, value] of repair.args ?? []) next = applyEdits(next, modify(next, [...entry, 'args', index], value, format));
  if (repair.command) next = applyEdits(next, modify(next, [...entry, 'command'], repair.command, format));
  return bom + next;
}

/** Whether the settings text parses (a leading byte-order mark allowed), so a skipped file can be reported. */
export function settingsTextParses(raw: string): boolean {
  try { parseSettingsJson(raw); return true; } catch { return false; }
}
