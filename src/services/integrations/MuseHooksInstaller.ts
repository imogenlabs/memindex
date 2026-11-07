import { existsSync, mkdirSync, unlinkSync } from 'fs';
import path from 'path';
import { readJsonFileWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { museConfigDir, museSettingsPath } from '../../shared/muse-paths.js';
import { getBunAbsolutePath, getMcpServerAbsolutePath, getNodeAbsolutePath, getWorkerServiceAbsolutePath, PLUGIN_NOT_INSTALLED_HINT } from './install-paths.js';

type ObjectValue = Record<string, unknown>;
interface HookHandler { type: 'command'; command: string; timeout: number }
interface HookGroup { hooks: HookHandler[]; [key: string]: unknown }
export type MuseHooks = Record<string, HookGroup[]>;
const EVENTS: Record<string, string> = {
  SessionStart: 'context',
  UserPromptSubmit: 'session-init',
  PostToolBatch: 'observation',
  Stop: 'summarize',
  SessionEnd: 'session-end',
};
interface OwnershipReceipt { schema_version: 1; hooks: Record<string, HookHandler[]>; mcp: ObjectValue[] }
const receiptPath = () => path.join(museConfigDir(), '.memindex-install.json');

function quoteArgument(value: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : "'" + value.replace(/'/g, `'"'"'`) + "'";
}

const object = (value: unknown): value is ObjectValue => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (left: unknown, right: unknown): boolean => {
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((v, i) => same(v, right[i]));
  if (object(left) && object(right)) return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
  return left === right;
};

/** Commands are shell strings in Muse; quote each argv value before joining. */
export function buildMuseHooks(bunPath: string, workerPath: string): MuseHooks {
  const environment = process.env.MEMINDEX_DATA_DIR
    ? ['env', `MEMINDEX_DATA_DIR=${process.env.MEMINDEX_DATA_DIR}`]
    : [];
  return Object.fromEntries(Object.entries(EVENTS).map(([event, internal]) => [event, [{ hooks: [{
    type: 'command' as const,
    command: [...environment, bunPath, workerPath, 'hook', 'muse', internal].map(quoteArgument).join(' '),
    timeout: 120,
  }] }]]));
}

function readSettings(): ObjectValue {
  if (!existsSync(museSettingsPath())) return { schema_version: 1 };
  let config: unknown;
  try { config = readJsonFileWithBom(museSettingsPath()); }
  catch { throw new Error(`Corrupt JSON in ${museSettingsPath()}; refusing to overwrite settings`); }
  if (!object(config) || config.schema_version !== 1) throw new Error('Muse settings must be a schema_version 1 object');
  if (config.hooks !== undefined) {
    if (!object(config.hooks)) throw new Error('Muse hooks must be an object');
    for (const groups of Object.values(config.hooks)) {
      if (!Array.isArray(groups) || groups.some(group => !object(group) || !Array.isArray(group.hooks) || group.hooks.some((handler: unknown) => !object(handler)))) {
        throw new Error('Muse hook events must contain matcher groups with hook arrays');
      }
    }
  }
  if (config.mcp_servers !== undefined && !object(config.mcp_servers)) throw new Error('Muse mcp_servers must be an object');
  return config;
}

function ownedConfiguration() {
  const worker = getWorkerServiceAbsolutePath();
  const server = getMcpServerAbsolutePath();
  if (!worker || !server) throw new Error(`Could not find installed worker-service.cjs and mcp-server.cjs. ${PLUGIN_NOT_INSTALLED_HINT}`);
  return {
    hooks: buildMuseHooks(getBunAbsolutePath(), worker),
    mcp: {
      transport: 'stdio', command: getNodeAbsolutePath(), args: [server],
      env: process.env.MEMINDEX_DATA_DIR ? { MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR } : {},
    },
  };
}

function save(config: ObjectValue): void {
  mkdirSync(museConfigDir(), { recursive: true });
  writeJsonFileAtomic(museSettingsPath(), config);
}

function readReceipt(): OwnershipReceipt {
  if (!existsSync(receiptPath())) return { schema_version: 1, hooks: {}, mcp: [] };
  let receipt: unknown;
  try { receipt = readJsonFileWithBom(receiptPath()); }
  catch { throw new Error('Corrupt Muse ownership receipt; refusing to change settings'); }
  if (!object(receipt) || receipt.schema_version !== 1 || !object(receipt.hooks) || !Array.isArray(receipt.mcp)) {
    throw new Error('Malformed Muse ownership receipt; refusing to change settings');
  }
  for (const [event, handlers] of Object.entries(receipt.hooks)) {
    if (!Object.hasOwn(EVENTS, event) || !Array.isArray(handlers) || handlers.some(handler => !object(handler) || handler.type !== 'command' || typeof handler.command !== 'string' || handler.timeout !== 120)) {
      throw new Error('Malformed Muse hook ownership receipt');
    }
  }
  if (receipt.mcp.some(server => !object(server) || server.transport !== 'stdio' || typeof server.command !== 'string' || !Array.isArray(server.args) || server.args.length !== 1 || typeof server.args[0] !== 'string' || !object(server.env))) {
    throw new Error('Malformed Muse MCP ownership receipt');
  }
  return receipt as unknown as OwnershipReceipt;
}

function removeRecordedHooks(config: ObjectValue, receipt: OwnershipReceipt): void {
  if (!object(config.hooks)) return;
  let changed = false;
  for (const [event, owned] of Object.entries(receipt.hooks)) {
    const groups = config.hooks[event] as ObjectValue[] | undefined;
    if (!groups) continue;
    const remaining = groups.flatMap(group => {
      if (group.matcher !== undefined) return [group];
      const handlers = group.hooks as unknown[];
      const filtered = handlers.filter(handler => !owned.some(recorded => same(handler, recorded)));
      if (filtered.length === handlers.length) return [group];
      changed = true;
      // Preserve metadata on a foreign group; remove only our empty plain group.
      return filtered.length || Object.keys(group).some(key => key !== 'hooks') ? [{ ...group, hooks: filtered }] : [];
    });
    if (remaining.length) config.hooks[event] = remaining; else delete config.hooks[event];
  }
  if (changed && !Object.keys(config.hooks).length) delete config.hooks;
}

export function installMuseHooks(): number {
  try {
    const config = readSettings();
    const receipt = readReceipt();
    const owned = ownedConfiguration();
    const servers = (config.mcp_servers ?? {}) as ObjectValue;
    if (Object.hasOwn(servers, 'mcp-search') && !same(servers['mcp-search'], owned.mcp) && !receipt.mcp.some(server => same(server, servers['mcp-search']))) {
      throw new Error('mcp-search is already configured differently; refusing to replace it');
    }
    const nextReceipt: OwnershipReceipt = { schema_version: 1, hooks: { ...receipt.hooks }, mcp: [...receipt.mcp] };
    for (const [event, incoming] of Object.entries(owned.hooks)) {
      const handler = incoming[0].hooks[0];
      const previous = nextReceipt.hooks[event] ?? [];
      nextReceipt.hooks[event] = previous.some(recorded => same(recorded, handler)) ? previous : [...previous, handler];
    }
    if (!nextReceipt.mcp.some(server => same(server, owned.mcp))) nextReceipt.mcp.push(owned.mcp);
    removeRecordedHooks(config, receipt);
    const hooks = (config.hooks ?? {}) as Record<string, ObjectValue[]>;
    for (const [event, incoming] of Object.entries(owned.hooks)) {
      const groups = hooks[event] ?? [];
      if (!groups.some(group => group.matcher === undefined && (group.hooks as unknown[]).some(handler => same(handler, incoming[0].hooks[0])))) hooks[event] = [...groups, ...incoming];
    }
    config.hooks = hooks;
    config.mcp_servers = { ...servers, 'mcp-search': owned.mcp };
    // Retain both old and new exact identities before replacing settings. If
    // either write fails, a later uninstall can still recognize prior entries.
    mkdirSync(museConfigDir(), { recursive: true });
    writeJsonFileAtomic(receiptPath(), nextReceipt);
    save(config);
    console.log(`  Installed Muse Code hooks and MCP search in ${museSettingsPath()}`);
    return 0;
  } catch (error) {
    console.error(`Failed to install Muse Code: ${(error as Error).message}`);
    return 1;
  }
}

export function uninstallMuseHooks(): number {
  try {
    const receipt = readReceipt();
    if (!existsSync(museSettingsPath())) {
      if (existsSync(receiptPath())) unlinkSync(receiptPath());
      return 0;
    }
    const config = readSettings();
    const before = JSON.stringify(config);
    removeRecordedHooks(config, receipt);
    if (object(config.mcp_servers) && receipt.mcp.some(server => same(server, config.mcp_servers && (config.mcp_servers as ObjectValue)['mcp-search']))) {
      delete config.mcp_servers['mcp-search'];
      if (!Object.keys(config.mcp_servers).length) delete config.mcp_servers;
    }
    if (JSON.stringify(config) !== before) save(config);
    if (existsSync(receiptPath())) unlinkSync(receiptPath());
    console.log(`  Removed managed Muse Code configuration from ${museSettingsPath()}`);
    return 0;
  } catch (error) {
    console.error(`Failed to uninstall Muse Code: ${(error as Error).message}`);
    return 1;
  }
}

export function checkMuseHooksStatus(): number {
  try {
    if (!existsSync(museSettingsPath())) return 1;
    const config = readSettings();
    readReceipt();
    const owned = ownedConfiguration();
    const hooks = config.hooks as Record<string, ObjectValue[]> | undefined;
    const installed = Object.entries(owned.hooks).every(([event, incoming]) => hooks?.[event]?.some(group => group.matcher === undefined && (group.hooks as unknown[]).some(handler => same(handler, incoming[0].hooks[0]))))
      && object(config.mcp_servers) && same(config.mcp_servers['mcp-search'], owned.mcp);
    console.log(`  Muse Code hooks and MCP search: ${installed ? 'installed' : 'not installed'} (${museSettingsPath()})`);
    return installed ? 0 : 1;
  } catch (error) {
    console.error(`Failed to inspect Muse Code: ${(error as Error).message}`);
    return 1;
  }
}

export async function handleMuseCommand(subcommand: string | undefined, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install': return installMuseHooks();
    case 'uninstall': return uninstallMuseHooks();
    case 'status': return checkMuseHooksStatus();
    default:
      console.error('Usage: memindex muse <install|uninstall|status>');
      return 1;
  }
}
