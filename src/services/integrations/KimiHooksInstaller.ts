import { existsSync, mkdirSync, readFileSync } from 'fs';
import { parseJsonWithBom, writeFileAtomic } from '../../shared/atomic-json.js';
import { kimiCodeHome, kimiConfigPath, kimiMcpJsonPath } from '../../shared/kimi-paths.js';
import { isMemIndexScript, repairSettingsText } from '../../npx-cli/install/repair-settings-text.js';
import {
  getBunAbsolutePath,
  getMcpServerAbsolutePath,
  PLUGIN_NOT_INSTALLED_HINT,
  getNodeAbsolutePath,
  getWorkerServiceAbsolutePath,
  getHookScriptAbsolutePath,
  stableRuntimeFor,
} from './install-paths.js';

export const KIMI_MARKER_BEGIN = '# >>> memindex kimi hooks (managed by memindex; do not edit) >>>';
export const KIMI_MARKER_END = '# <<< memindex kimi hooks <<<';

function tomlString(value: string): string {
  if (!value.includes("'")) return `'${value}'`;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildKimiHooksBlock(bunPath: string, workerPath: string, hookPath = workerPath): string {
  const run = (suffix: string, script = hookPath) => tomlString(`"${bunPath}" "${script}" ${suffix}`);
  const rules = [
    { event: 'SessionStart', matcher: 'startup|resume', command: run('start', workerPath), timeout: 120 },
    { event: 'UserPromptSubmit', matcher: undefined, command: run('hook kimi session-init-context'), timeout: 120 },
    { event: 'PostToolUse', matcher: undefined, command: run('hook kimi observation'), timeout: 120 },
    { event: 'PostToolUseFailure', matcher: undefined, command: run('hook kimi observation'), timeout: 120 },
    { event: 'PreToolUse', matcher: 'Read', command: run('hook kimi file-context'), timeout: 60 },
    { event: 'Stop', matcher: undefined, command: run('hook kimi summarize'), timeout: 120 },
    { event: 'PreCompact', matcher: 'manual|auto', command: run('hook kimi summarize'), timeout: 120 },
  ];
  const body = rules
    .map((rule) => {
      const lines = ['[[hooks]]', `event = "${rule.event}"`];
      if (rule.matcher) lines.push(`matcher = "${rule.matcher}"`);
      lines.push(`command = ${rule.command}`, `timeout = ${rule.timeout}`);
      return lines.join('\n');
    })
    .join('\n\n');
  return `${KIMI_MARKER_BEGIN}\n${body}\n${KIMI_MARKER_END}`;
}

export function upsertManagedBlock(content: string, block: string): string {
  const begin = content.indexOf(KIMI_MARKER_BEGIN);
  const end = content.indexOf(KIMI_MARKER_END);
  if (begin !== -1 && end !== -1 && end > begin) {
    return content.slice(0, begin) + block + content.slice(end + KIMI_MARKER_END.length);
  }
  const separator = content.length === 0 || content.endsWith('\n\n') ? '' : content.endsWith('\n') ? '\n' : '\n\n';
  return content + separator + block + '\n';
}

export function removeManagedBlock(content: string): string {
  const begin = content.indexOf(KIMI_MARKER_BEGIN);
  const end = content.indexOf(KIMI_MARKER_END);
  if (begin === -1 || end === -1 || end <= begin) return content;
  const prefix = content.slice(0, begin).replace(/\n+$/, '');
  const suffix = content.slice(end + KIMI_MARKER_END.length).replace(/^\n+/, '');
  if (prefix.length === 0) return suffix;
  if (suffix.length === 0) return `${prefix}\n`;
  return `${prefix}\n\n${suffix}`;
}

function backupOnce(configPath: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const backupPath = `${configPath}.bak-${stamp}`;
  if (existsSync(configPath) && !existsSync(backupPath)) {
    writeFileAtomic(backupPath, readFileSync(configPath, 'utf-8'));
  }
}

export function installKimiHooks(): number {
  const workerPath = getWorkerServiceAbsolutePath();
  const hookPath = getHookScriptAbsolutePath();
  if (!workerPath || !hookPath) {
    console.error('Could not find worker-service.cjs and hook-runner.cjs (expected under the installed plugin scripts/ directory)');
    console.error(PLUGIN_NOT_INSTALLED_HINT);
    return 1;
  }
  const bunPath = getBunAbsolutePath();
  const configPath = kimiConfigPath();
  try {
    mkdirSync(kimiCodeHome(), { recursive: true });
    backupOnce(configPath);
    const current = existsSync(configPath) ? readFileSync(configPath, 'utf-8') : '';
    writeFileAtomic(configPath, upsertManagedBlock(current, buildKimiHooksBlock(bunPath, workerPath, hookPath)));
    console.log(`  Installed Kimi hooks into ${configPath}`);
    console.log(`    Bun runtime: ${bunPath}`);
    console.log(`    Worker: ${workerPath}`);
    return 0;
  } catch (error) {
    console.error(`Failed to install Kimi hooks: ${(error as Error).message}`);
    return 1;
  }
}

export function configureKimiMcp(): number {
  const serverPath = getMcpServerAbsolutePath();
  if (!serverPath) {
    console.error('Could not find mcp-server.cjs (expected under the installed plugin scripts/ directory)');
    console.error(PLUGIN_NOT_INSTALLED_HINT);
    return 1;
  }
  const mcpPath = kimiMcpJsonPath();
  try {
    mkdirSync(kimiCodeHome(), { recursive: true });
    const raw = existsSync(mcpPath) ? readFileSync(mcpPath, 'utf-8') : null;
    const config: { mcpServers?: Record<string, unknown> } = raw !== null
      ? parseJsonWithBom(raw)
      : {};
    config.mcpServers ??= {};
    const existing = config.mcpServers['mcp-search'] as { args?: unknown } | undefined;
    // An entry that starts MemIndex's own search script is repaired in place so custom fields like
    // env stay untouched. Any other server named mcp-search is someone else's: keep it.
    const ours = Array.isArray(existing?.args) && existing.args.some(isMemIndexScript);
    if (existing && !ours) {
      console.log('  MCP server mcp-search already configured in mcp.json');
      return 0;
    }
    if (existing && ours && raw !== null) {
      const next = repairSettingsText(raw, ['mcpServers', 'mcp-search'], serverPath, {
        exists: existsSync,
        stableRuntime: stableRuntimeFor,
      });
      if (next === raw) {
        console.log('  MCP server mcp-search already configured in mcp.json');
        return 0;
      }
      writeFileAtomic(mcpPath, next);
      console.log(`  Configured MCP server in ${mcpPath}`);
      return 0;
    }
    config.mcpServers['mcp-search'] = {
      type: 'stdio',
      command: getNodeAbsolutePath(),
      args: [serverPath],
    };
    writeFileAtomic(mcpPath, `${JSON.stringify(config, null, 2)}\n`);
    console.log(`  Configured MCP server in ${mcpPath}`);
    return 0;
  } catch (error) {
    console.error(`Failed to configure Kimi MCP: ${(error as Error).message}`);
    return 1;
  }
}

function removeKimiMcpServer(): void {
  const mcpPath = kimiMcpJsonPath();
  if (!existsSync(mcpPath)) return;
  const config: { mcpServers?: Record<string, { args?: unknown }> } = parseJsonWithBom(readFileSync(mcpPath, 'utf-8'));
  const args = config.mcpServers?.['mcp-search']?.args;
  const isOurs = Array.isArray(args) && args.some((arg) => typeof arg === 'string' && arg.endsWith('mcp-server.cjs'));
  if (!isOurs) return;
  delete config.mcpServers!['mcp-search'];
  writeFileAtomic(mcpPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`  Removed MCP server mcp-search from ${mcpPath}`);
}

export function uninstallKimiHooks(): number {
  try {
    removeKimiMcpServer();
  } catch (error) {
    console.error(`Failed to remove the Kimi MCP server: ${(error as Error).message}`);
    return 1;
  }
  const configPath = kimiConfigPath();
  if (!existsSync(configPath)) {
    console.log('  No Kimi config.toml found; nothing to uninstall');
    return 0;
  }
  try {
    const current = readFileSync(configPath, 'utf-8');
    const next = removeManagedBlock(current);
    if (next !== current) {
      writeFileAtomic(configPath, next);
      console.log('  Removed memindex hooks from config.toml');
    } else {
      console.log('  No memindex hook block found in config.toml');
    }
    return 0;
  } catch (error) {
    console.error(`Failed to uninstall Kimi hooks: ${(error as Error).message}`);
    return 1;
  }
}

export function checkKimiHooksStatus(): number {
  const configPath = kimiConfigPath();
  const installed = existsSync(configPath) && readFileSync(configPath, 'utf-8').includes(KIMI_MARKER_BEGIN);
  if (installed) {
    console.log(`  Kimi hooks: installed (${configPath})`);
    return 0;
  }
  console.log('  Kimi hooks: not installed');
  return 1;
}

export async function handleKimiCommand(subcommand: string | undefined, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install': {
      const hooks = installKimiHooks();
      const mcp = configureKimiMcp();
      return hooks === 0 && mcp === 0 ? 0 : 1;
    }
    case 'uninstall':
      return uninstallKimiHooks();
    case 'status':
      return checkKimiHooksStatus();
    default:
      console.log('Usage: memindex kimi <install|uninstall|status>');
      return subcommand === undefined || subcommand === 'help' ? 0 : 1;
  }
}
