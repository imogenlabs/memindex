import '../shared/env-compat.js';
import { hookCommand } from './hook-command.js';
import { codexLauncherPreview } from './codex-launcher-preview.js';
import { restoreHookOriginalCwd } from './hook-original-cwd.js';
import { emitDiagnostic, isHookStdoutClosed } from '../shared/hook-io.js';
import { isPluginDisabledInClaudeSettings } from '../shared/plugin-state.js';
import { logger } from '../utils/logger.js';

async function main(): Promise<void> {
  const [command, platform, event] = process.argv.slice(2);
  if (command === 'codex-preview') {
    // The opt-in codex launcher: print the short list, then leave at once so
    // a worker call still in flight never delays Codex.
    if (!isPluginDisabledInClaudeSettings()) {
      restoreHookOriginalCwd();
      const preview = await codexLauncherPreview(process.cwd()).catch(() => '');
      if (preview) process.stdout.write(preview);
    }
    process.exit(0);
  }
  if (command !== 'hook' || !platform || !event) {
    emitDiagnostic('Usage: memindex hook <platform> <event>\n');
    process.exitCode = 1;
    return;
  }
  if (platform === 'gemini') process.env.MEMINDEX_GEMINI_HOOK = '1';
  if (isPluginDisabledInClaudeSettings()) return;
  restoreHookOriginalCwd();
  await hookCommand(platform, event);
}

main().catch(error => {
  if (isHookStdoutClosed(error)) {
    logger.debug('SYSTEM', 'Hook output not delivered: session already closed');
  } else {
    logger.error('SYSTEM', 'Fatal error in hook', {}, error instanceof Error ? error : undefined);
  }
  process.exit(0);
});
