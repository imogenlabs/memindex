import { styleText } from 'node:util';
import {
  runRestartCommand,
  runServerApiKeyCommand,
  runStartCommand,
  runStatusCommand,
  runStopCommand,
} from './runtime.js';

function printServerUsage(): void {
  console.error(`Usage: ${styleText('bold', 'npx memindex server api-key create|list|revoke')}`);
}

function runWorkerLifecycleCommand(command: string): boolean {
  switch (command) {
    case 'start':
      runStartCommand();
      return true;
    case 'stop':
      runStopCommand();
      return true;
    case 'restart':
      runRestartCommand();
      return true;
    case 'status':
      runStatusCommand();
      return true;
    default:
      return false;
  }
}

export async function runServerCommand(argv: string[] = []): Promise<void> {
  const subCommand = argv[0]?.toLowerCase();

  if (subCommand === 'api-key') {
    const apiKeyCommand = argv[1]?.toLowerCase();
    if (apiKeyCommand === 'create' || apiKeyCommand === 'list' || apiKeyCommand === 'revoke') {
      runServerApiKeyCommand(argv.slice(1));
      return;
    }
    console.error(styleText('red', `Unknown server api-key subcommand: ${apiKeyCommand ?? '(none)'}`));
    console.error('Usage: npx memindex server api-key create|list|revoke');
    process.exit(1);
  }

  if (subCommand) {
    console.error(styleText('red', `Unknown server command: ${subCommand}`));
  }
  printServerUsage();
  process.exit(1);
}

export function runWorkerAliasCommand(argv: string[] = []): void {
  const subCommand = argv[0]?.toLowerCase();

  if (!subCommand || !runWorkerLifecycleCommand(subCommand)) {
    console.error(styleText('red', `Unknown worker command: ${subCommand ?? '(none)'}`));
    console.error('Usage: npx memindex worker start|stop|restart|status');
    process.exit(1);
  }
}
