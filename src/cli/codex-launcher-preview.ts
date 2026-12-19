import { contextHandler } from './handlers/context.js';
import type { NormalizedHookInput } from './types.js';

/** How long the codex launcher waits for the list before Codex opens anyway. */
export const CODEX_LAUNCHER_BUDGET_MS = 1_000;

type ContextRun = (input: NormalizedHookInput) => Promise<{ systemMessage?: string } | null>;

/**
 * What the opt-in codex launcher prints before Codex opens: the same short
 * list Codex shows after the first message. Never throws and never waits past
 * the budget; any failure prints nothing so Codex opens as usual.
 */
export async function codexLauncherPreview(
  cwd: string,
  run: ContextRun = input => contextHandler.execute(input),
  budgetMs: number = CODEX_LAUNCHER_BUDGET_MS,
): Promise<string> {
  const input = {
    platform: 'codex',
    cwd,
    sessionId: `codex-launcher-${process.pid}`,
    hookEventName: 'SessionStart',
    sessionSource: 'startup',
  } as NormalizedHookInput;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), budgetMs); });
  try {
    const result = await Promise.race([run(input).catch(() => null), timeout]);
    const message = result?.systemMessage?.trim();
    return message ? `${message}\n\n` : '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}
