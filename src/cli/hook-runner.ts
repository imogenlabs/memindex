import '../shared/env-compat.js';
import { hookCommand } from './hook-command.js';
import { restoreHookOriginalCwd } from './hook-original-cwd.js';
import { emitDiagnostic, isHookStdoutClosed } from '../shared/hook-io.js';
import { isPluginDisabledInClaudeSettings } from '../shared/plugin-state.js';
import { getWorkerPort } from '../shared/worker-utils.js';
import { logger } from '../utils/logger.js';

async function main(): Promise<void> {
  const [command, platform, event] = process.argv.slice(2);
  if (command !== 'hook' || !platform || !event) {
    emitDiagnostic('Usage: memindex hook <platform> <event>\n');
    process.exitCode = 1;
    return;
  }
  if (isPluginDisabledInClaudeSettings()) return;
  getWorkerPort();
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
