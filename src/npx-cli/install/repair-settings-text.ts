import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';

// The repair `npx memindex update` makes to a tool's MemIndex search setting, kept apart from any
// file or machine so a property check can run it on every settings file a model can write
// (verify/repair-settings.check.mjs).

/** Windows paths read the same whichever slash or doubled backslash a file used. */
export const normalize = (value: string): string => value.replace(/\\\\/g, '\\').replace(/\\/g, '/');

export const MEMINDEX_SCRIPT = /\/scripts\/(?:mcp-server|hook-runner|worker-service)\.cjs$/;
const VERSION_FOLDER = /\/plugins\/cache\/memindex\/memindex\//;
export const CELLAR_RUNTIME = /\/Cellar\/(?:node|bun)\/[^/]+\/bin\/(node|bun)$/;

/** A path to one of MemIndex's own scripts (never someone else's server that happens to be called mcp-server.cjs). */
export const isMemIndexScript = (value: unknown): value is string =>
  typeof value === 'string' && /memindex/i.test(value) && MEMINDEX_SCRIPT.test(normalize(value));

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

/** The new args and command for one MemIndex search entry, or null when it needs nothing. */
export function repairedEntry(entry: Record<string, any> | undefined, currentServer: string | null, deps: RepairDeps): { args?: unknown[]; command?: string } | null {
  if (!entry || !Array.isArray(entry.args) || !entry.args.some(isMemIndexScript)) return null;
  const stale = (arg: unknown) => isMemIndexScript(arg) && isStaleScript(arg, deps.exists);
  const staleArgs = entry.args.some(stale);
  const runtime = deps.stableRuntime(entry.command);
  if ((!staleArgs || !currentServer) && !runtime) return null;
  return {
    ...(staleArgs && currentServer ? { args: entry.args.map(arg => stale(arg) ? currentServer : arg) } : {}),
    ...(runtime ? { command: runtime } : {}),
  };
}

/**
 * The settings text with only the out-of-date paths inside MemIndex's own entry rewritten. Text that
 * does not parse, or has no MemIndex entry, or nothing out of date, comes back exactly as it was.
 */
export function repairSettingsText(raw: string, entry: string[], currentServer: string | null, deps: RepairDeps): string {
  const errors: ParseError[] = [];
  const document = parse(raw, errors, { allowTrailingComma: true });
  if (errors.length) return raw;
  const repair = repairedEntry(entryAt(document, entry), currentServer, deps);
  if (!repair) return raw;
  const format = { formattingOptions: { insertSpaces: !/^\t/m.test(raw), tabSize: 2, eol: raw.includes('\r\n') ? '\r\n' : '\n' } };
  let next = raw;
  if (repair.args) next = applyEdits(next, modify(next, [...entry, 'args'], repair.args, format));
  if (repair.command) next = applyEdits(next, modify(next, [...entry, 'command'], repair.command, format));
  return next;
}

