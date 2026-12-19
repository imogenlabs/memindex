import { parseArgs } from 'node:util';
import {
  checkCodexHookTrust,
  needsCodexHookTrust,
  trustCodexHooks,
  type CodexHookTrustResult,
} from '../../services/integrations/CodexHookTrust.js';
import type { CheckResult } from './doctor.js';
import { runCodexLauncherCommand } from './codex-launcher.js';

const TRUST_COMMAND = 'npx memindex codex trust-hooks';

export function codexHookTrustCheck(result: CodexHookTrustResult): CheckResult {
  const base = { name: 'Codex hooks', required: false };
  if (result.status !== 'checked') {
    return result.status === 'missing'
      ? { ...base, status: 'ok', detail: 'skipped — Codex is not installed' }
      : { ...base, status: 'warn', detail: `could not be checked: ${result.reason}` };
  }
  const pending = result.hooks.filter(needsCodexHookTrust);
  if (pending.length > 0) {
    return { ...base, status: 'warn', detail: `${pending.length} MemIndex hook(s) need trust — run \`${TRUST_COMMAND}\`` };
  }
  if (result.hooks.length === 0) {
    return { ...base, status: 'warn', detail: 'no MemIndex hooks found — run `npx memindex install --ide codex-cli`' };
  }
  if (result.hooks.some((hook) => hook.trustStatus !== 'trusted')) {
    return { ...base, status: 'warn', detail: `some MemIndex hooks are not trusted — review them in Codex, then run \`${TRUST_COMMAND}\`` };
  }
  return { ...base, status: 'ok', detail: `${result.hooks.length} MemIndex hooks trusted OK` };
}

async function confirmTrust(message: string): Promise<boolean> {
  const p = await import('@clack/prompts');
  const answer = await p.confirm({ message, initialValue: true });
  return !p.isCancel(answer) && answer === true;
}

interface TrustDependencies {
  check?: () => Promise<CodexHookTrustResult>;
  trust?: () => Promise<CodexHookTrustResult>;
  confirm?: (message: string) => Promise<boolean>;
  report?: (message: string) => void;
}

export async function offerCodexHookTrust(
  options: { interactive: boolean; yes: boolean; onlyIfPresent?: boolean },
  dependencies: TrustDependencies = {},
): Promise<void> {
  const report = dependencies.report ?? console.log;
  try {
    const result = await (dependencies.check ?? checkCodexHookTrust)();
    if (options.onlyIfPresent && (result.status === 'missing' || (result.status === 'checked' && result.hooks.length === 0))) return;
    if (result.status !== 'checked') {
      report(`Codex hooks: cannot check — ${result.reason} Try: ${TRUST_COMMAND}`);
      return;
    }
    const pending = result.hooks.filter(needsCodexHookTrust);
    if (pending.length === 0) {
      report(`Codex hooks: ${codexHookTrustCheck(result).detail}`);
      return;
    }
    report(`Codex hooks needing trust (${pending.length}):`);
    for (const hook of pending) report(`  ${hook.key}: ${hook.trustStatus}`);
    const accepted = options.yes || (options.interactive && await (dependencies.confirm ?? confirmTrust)(
      `Codex runs MemIndex's hooks only after you trust them. Trust MemIndex's ${pending.length} Codex hooks now?`,
    ));
    if (!accepted) {
      report(`Memory will not be recorded in Codex until its MemIndex hooks are trusted. Run: ${TRUST_COMMAND}`);
      return;
    }
    const trusted = await (dependencies.trust ?? trustCodexHooks)();
    if (trusted.status === 'checked' && trusted.hooks.length > 0 && trusted.hooks.every((hook) => hook.trustStatus === 'trusted')) {
      report('Codex hooks: trusted OK');
      report('Restart Codex sessions opened before trusting the hooks.');
    } else {
      report(`Codex hooks: ${codexHookTrustCheck(trusted).detail}. Try: ${TRUST_COMMAND}`);
    }
  } catch (error) {
    report(`Codex hooks: cannot check — ${error instanceof Error ? error.message : String(error)}. Try: ${TRUST_COMMAND}`);
  }
}

export async function runCodexCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: { yes: { type: 'boolean', short: 'y' } },
    allowPositionals: true,
  });
  if (positionals[0] === 'launcher' && positionals.length <= 2) {
    return runCodexLauncherCommand(positionals[1]);
  }
  if (positionals.length !== 1 || positionals[0] !== 'trust-hooks') {
    console.error(`Usage: ${TRUST_COMMAND} [--yes]\n       npx memindex codex launcher [on|off|status]`);
    return 1;
  }
  await offerCodexHookTrust({ interactive: process.stdin.isTTY === true, yes: values.yes === true });
  return 0;
}
