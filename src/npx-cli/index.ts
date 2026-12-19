import '../shared/env-compat.js';
import { parseArgs, styleText } from 'node:util';
import { readPluginVersion } from './utils/paths.js';
import type { InstallOptions } from './commands/install.js';

const args = process.argv.slice(2);
const firstArg = args[0]?.toLowerCase() ?? '';
const HELP_OR_VERSION_FLAGS = new Set(['-h', '--help', '-v', '--version']);
const command =
  firstArg.startsWith('-') && !HELP_OR_VERSION_FLAGS.has(firstArg)
    ? 'install'
    : firstArg;

function printHelp(): void {
  const version = readPluginVersion();

  console.log(`
${styleText('bold', 'memindex')} v${version} — persistent memory for AI coding assistants

${styleText('bold', 'Install Commands')} (no Bun required):
  ${styleText('cyan', 'npx memindex')}                     Interactive install
  ${styleText('cyan', 'npx memindex install')}              Interactive install
  ${styleText('cyan', 'npx memindex install --ide <id>')}   Install for specific IDE
  ${styleText('cyan', 'npx memindex install --ide dsh --dsh-profile <name>')}   Install DeepSeek Harness (default profile: web)
  ${styleText('cyan', 'npx memindex install --provider claude|codex|gemini|openrouter|host')}   Set LLM provider (optional non-interactively; a fresh install defaults to claude)
  ${styleText('cyan', 'npx memindex install --model <id>')}   Set Claude or Codex model (when provider=claude|codex)
  ${styleText('cyan', 'npx memindex install --yes')}          No prompts, for agents and scripts: takes every default, starts the worker, exits non-zero if it cannot
  ${styleText('cyan', 'npx memindex install --no-auto-start')}   Skip worker auto-start at the end
  ${styleText('cyan', 'npx memindex install --disable-auto-memory')}   Explicitly disable Claude Code native auto-memory
  ${styleText('cyan', 'npx memindex install --status-line')}   Show whether memory is saving in the Claude Code status line (--no-status-line to skip)
  ${styleText('cyan', 'npx memindex install --runtime worker|server')}   Select runtime non-interactively (server = MemIndex hosting)
  ${styleText('cyan', 'npx memindex install --runtime server --server-url <url>')}   Point the hosting runtime at a specific base URL
  ${styleText('cyan', 'npx memindex repair')}                Repair runtime (re-runs Bun/uv setup and bun install in plugin cache)
  ${styleText('cyan', 'npx memindex prune [--dry-run] [--keep <n>]')}   Remove superseded plugin cache versions (keeps newest 2 + live worker + registered install)
  ${styleText('cyan', 'npx memindex@latest update')}        Update MemIndex and repair it in every agent tool it is set up in; keeps your setup
  ${styleText('cyan', 'npx memindex codex trust-hooks [--yes]')}   Trust MemIndex hooks so Codex can record memory
  ${styleText('cyan', 'npx memindex uninstall')}            Remove plugin and configs
  ${styleText('cyan', 'npx memindex version')}              Print version

${styleText('bold', 'Runtime Commands')} (requires Bun, delegates to installed plugin):
  ${styleText('cyan', 'npx memindex start')}                Start worker service (--json for machine output; same for stop, restart, status)
  ${styleText('cyan', 'npx memindex stop')}                 Stop worker service
  ${styleText('cyan', 'npx memindex restart')}              Restart worker service
  ${styleText('cyan', 'npx memindex status')}               Show worker status
  ${styleText('cyan', 'npx memindex viewer [--print]')}     Open the memory viewer in your browser (--print shows the full sign-in link instead)
  ${styleText('cyan', 'npx memindex doctor')}               Diagnose install/runtime health (bun, uv, worker, other agent tools)
  ${styleText('cyan', 'npx memindex telemetry status|enable|disable')}   Manage anonymous usage reporting (on by default)
  ${styleText('cyan', 'npx memindex server api-key create|list|revoke')}   Manage local REST API keys
  ${styleText('cyan', 'npx memindex worker start|stop|restart|status')}    Worker compatibility aliases
  ${styleText('cyan', 'npx memindex search <query>')}       Search observations
  ${styleText('cyan', 'npx memindex pin <id> [--why "<line>"] [--branch <name> | --project-wide]')}   Pin a note so every session start shows it (default: this git branch)
  ${styleText('cyan', 'npx memindex unpin <id> [--branch <name> | --project-wide | --all]')}   Remove a pin (default: this git branch)
  ${styleText('cyan', 'npx memindex unpromote [--branch <name>]')}   Put pins that moved to the whole project back on their branch
  ${styleText('cyan', 'npx memindex mcp')}                    Start the stdio MCP server
  ${styleText('cyan', 'npx memindex hook cursor <event>')}    Run Cursor hook forwarding
  ${styleText('cyan', 'npx memindex adopt [--dry-run] [--branch <name>]')}    Stamp merged worktrees into parent project
  ${styleText('cyan', 'npx memindex sync connect|status|disconnect')}    Keep your memory the same on every machine (MemIndex hosting)
  ${styleText('cyan', 'npx memindex savings [--days <n>] [--project <name> | --here] [--json]')}   Show estimated token and dollar savings by day and project, assuming each note replaces repeating its recorded work
  ${styleText('cyan', 'npx memindex cleanup [--dry-run]')}    Run one-time v12.4.3 pollution cleanup (or preview counts)
  ${styleText('cyan', 'npx memindex snapshot [list|restore <file-or-latest>]')}   Save, list or restore local memory snapshots
  ${styleText('cyan', 'npx memindex project merge <from> <into> [--dry-run]')}    Fold one project's memory into another (non-destructive, syncs)
  ${styleText('cyan', 'npx memindex projects plan-move --from <project> --to <project> --rules <file> [--json]')}   Preview sessions to move (always read-only)
  ${styleText('cyan', 'npx memindex projects move --plan <plan.json> [--apply]')}   Move chosen sessions from a plan to another project (dry run without --apply)
  ${styleText('cyan', 'npx memindex import --from <file> [--dry-run]')}   Bring in a MemIndex export file or a SQLite memory database (skips what is already here)
  ${styleText('cyan', 'npx memindex import chats --from <codex|gemini|claude-code> [--dir <folder>] [--since <time>] [--dry-run]')}   Bring past chats from another coding agent in as memory (skips chats already imported)
  ${styleText('cyan', 'npx memindex import reviews --repo <owner/name> [--limit <n>] [--since <date>] [--dry-run]')}   Bring settled GitHub review threads in as decision notes, shown when an agent opens that file
  ${styleText('cyan', 'npx memindex import jira --project <KEY> [--limit <n>] [--since <date>] [--dry-run] [--jql "..."]')}   Bring Jira tickets in as notes, one area per project (skips what has not changed)
  ${styleText('cyan', 'npx memindex distill [--project <name>] [--apply [--only 1,3 | --yes]]')}   Suggest project rules and skills from what your memory keeps repeating; writes nothing unless you approve it
  ${styleText('cyan', 'npx memindex export [--project <name>] [--out <file>]')}   Save all your memory (or one project's) to a file that import reads back
  ${styleText('cyan', 'npx memindex transcript watch')}     Start transcript watcher
  ${styleText('cyan', 'npx memindex memory ingest [--source <dir> | --all] [--dry-run] [--require-cwd]')}   Import Claude Code auto-memory notes as observations
  ${styleText('cyan', 'npx memindex transcript import [--since <time>] [--until <time>] [--project-dir <folder>] [--dry-run]')}   Replay Claude Code transcripts into memory (skips what is already stored)
  ${styleText('cyan', 'npx memindex antigravity-cli install|status|uninstall')}   Manage Antigravity CLI hooks + MCP config
  ${styleText('cyan', 'npx memindex gemini install|status|uninstall')}   Manage Gemini CLI capture hooks
  ${styleText('cyan', 'npx memindex kimi install|status|uninstall')}   Manage Kimi Code CLI hooks + MCP config
  ${styleText('cyan', 'npx memindex grok install|status|uninstall')}   Manage Grok Build hooks + MCP config
  ${styleText('cyan', 'npx memindex devin install|status|uninstall')}   Manage Devin hooks + MCP config
  ${styleText('cyan', 'npx memindex muse install|status|uninstall')}   Manage Muse Code hooks + MCP config
  ${styleText('cyan', 'npx memindex copilot-cli install|status|uninstall')}   Manage Copilot CLI hooks
  ${styleText('cyan', 'npx memindex t3code status|uninstall [--settings <path>]')}   Inspect or disable T3 Code provider plugins
  ${styleText('cyan', 'npx memindex pi install|status|uninstall')}   Manage the native Pi extension

${styleText('bold', 'IDE Identifiers')}:
  claude-code, cursor, grok, grok-bot, opencode, openclaw, omp, hermes, pi, dsh,
  windsurf, codex-cli, t3code (aliases: t3, t3-code), kimi, devin, muse, muse-agent, copilot-cli, antigravity, goose,
  roo-code, warp
`);
}

function parseInstallOptions(argv: string[]): InstallOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      ide: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      runtime: { type: 'string' },
      'server-url': { type: 'string' },
      'dsh-profile': { type: 'string' },
      'no-auto-start': { type: 'boolean' },
      'disable-auto-memory': { type: 'boolean' },
      'status-line': { type: 'boolean' },
      'no-status-line': { type: 'boolean' },
    },
    strict: false,
    allowPositionals: true,
  });
  const flag = (name: string): string | undefined =>
    typeof values[name] === 'string' ? (values[name] as string) : undefined;
  const provider = flag('provider');
  if (provider !== undefined && provider !== 'claude' && provider !== 'codex' && provider !== 'gemini' && provider !== 'openrouter' && provider !== 'host') {
    console.error(`Unknown --provider: ${provider}. Allowed: claude, codex, gemini, openrouter, host`);
    process.exit(1);
  }
  const runtime = flag('runtime');
  if (runtime !== undefined && runtime !== 'worker' && runtime !== 'server' && runtime !== 'server-beta') {
    console.error(`Unknown --runtime: ${runtime}. Allowed: worker, server`);
    process.exit(1);
  }
  const ide = flag('ide');
  return {
    ide,
    provider: provider as InstallOptions['provider'],
    providerSource: provider ? 'flag' : undefined,
    model: flag('model'),
    noAutoStart: values['no-auto-start'] === true,
    disableAutoMemory: values['disable-auto-memory'] === true,
    statusLine: values['no-status-line'] === true ? false : values['status-line'] === true ? true : undefined,
    runtime: runtime as InstallOptions['runtime'],
    serverUrl: flag('server-url'),
    dshProfile: flag('dsh-profile'),
  };
}

// Handle help before dispatching commands that otherwise ignore it. Search keeps
// its free-form query, which may contain either help flag.
const HELP_AWARE_COMMANDS = new Set([
  '', 'install', 'update', 'upgrade', 'uninstall', 'remove', 'repair', 'prune',
  'start', 'stop', 'restart', 'status', 'doctor', 'mcp', 'hook',
  'import', 'export', 'snapshot', 'distill', 'adopt', 'cleanup', 'codex',
  'memory', 'telemetry', 'project', 'projects', 'server', 'worker', 'transcript',
  'kimi', 'antigravity-cli', 'pi', 't3code', 't3-code', 't3',
  'backup', 'restore', 'devin', 'gemini',
]);

async function main(): Promise<void> {
  if (HELP_AWARE_COMMANDS.has(command) && args.slice(1).some((arg) => arg === '--help' || arg === '-h')) {
    printHelp();
    return;
  }

  switch (command) {
    case '':
    case 'install': {
      const { runInstallCommand } = await import('./commands/install.js');
      await runInstallCommand(parseInstallOptions(args));
      break;
    }

    case 'repair': {
      const { runRepairCommand } = await import('./commands/install.js');
      await runRepairCommand();
      break;
    }

    case 'update':
    case 'upgrade': {
      const { runInstallCommand } = await import('./commands/install.js');
      await runInstallCommand({ ...parseInstallOptions(args), update: true });
      break;
    }

    case 'codex': {
      const { runCodexCommand } = await import('./commands/codex.js');
      process.exitCode = await runCodexCommand(args.slice(1));
      break;
    }

    case 'uninstall':
    case 'remove': {
      const { runUninstallCommand } = await import('./commands/uninstall.js');
      await runUninstallCommand();
      break;
    }

    case 'version':
    case '--version':
    case '-v': {
      console.log(readPluginVersion());
      break;
    }

    case 'help':
    case '--help':
    case '-h': {
      printHelp();
      break;
    }

    case 'start': {
      const { runStartCommand } = await import('./commands/runtime.js');
      runStartCommand(args.slice(1));
      break;
    }
    case 'stop': {
      const { runStopCommand } = await import('./commands/runtime.js');
      runStopCommand(args.slice(1));
      break;
    }
    case 'restart': {
      const { runRestartCommand } = await import('./commands/runtime.js');
      runRestartCommand(args.slice(1));
      break;
    }
    case 'status': {
      const { runStatusCommand } = await import('./commands/runtime.js');
      runStatusCommand(args.slice(1));
      break;
    }

    case 'viewer': {
      const { runViewerCommand } = await import('./commands/viewer.js');
      await runViewerCommand(args.slice(1));
      break;
    }

    case 'doctor': {
      const { runDoctorCommand } = await import('./commands/doctor.js');
      const { finishWithExitCode } = await import('./utils/exit.js');
      finishWithExitCode(await runDoctorCommand());
      break;
    }

    case 'prune': {
      const { runPruneCommand } = await import('./commands/prune.js');
      await runPruneCommand(args.slice(1));
      break;
    }

    case 'telemetry': {
      const { runTelemetryCommand } = await import('./commands/telemetry.js');
      await runTelemetryCommand(args.slice(1));
      break;
    }

    case 'server': {
      const { runServerCommand } = await import('./commands/server.js');
      await runServerCommand(args.slice(1));
      break;
    }

    case 'antigravity-cli': {
      const { handleAntigravityCliCommand } = await import('../services/integrations/AntigravityCliHooksInstaller.js');
      const exitCode = await handleAntigravityCliCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }

    case 't3':
    case 't3-code':
    case 't3code': {
      const { t3CodeStatus, uninstallT3Code } = await import('../services/integrations/T3CodeInstaller.js');
      const { values } = parseArgs({ args: args.slice(2), options: { settings: { type: 'string' } } });
      const options = { settingsPath: values.settings };
      if (args[1] === 'status') process.exit(t3CodeStatus(options));
      if (args[1] === 'uninstall') process.exit(uninstallT3Code(options));
      console.error('Usage: npx memindex t3code status|uninstall [--settings <path>]');
      console.error('Install with: npx memindex install --ide t3code');
      process.exit(1);
      break;
    }

    case 'pi': {
      const { installPiExtension, uninstallPiExtension, piExtensionStatus } = await import('../services/integrations/PiInstaller.js');
      const action = args[1]?.toLowerCase();
      const code = action === 'install' ? installPiExtension()
        : action === 'uninstall' ? uninstallPiExtension()
        : action === 'status' ? piExtensionStatus() : 1;
      if (!['install', 'uninstall', 'status'].includes(action ?? '')) console.error('Usage: npx memindex pi install|status|uninstall');
      process.exitCode = code;
      break;
    }
    case 'grok': {
      const { handleGrokCommand } = await import('../services/integrations/GrokHooksInstaller.js');
      const exitCode = await handleGrokCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }

    case 'gemini': {
      const { handleGeminiCommand } = await import('../services/integrations/GeminiHooksInstaller.js');
      process.exitCode = await handleGeminiCommand(args[1]?.toLowerCase());
      break;
    }

    case 'kimi': {
      const { handleKimiCommand } = await import('../services/integrations/KimiHooksInstaller.js');
      const exitCode = await handleKimiCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }

    case 'copilot-cli': {
      const { handleCopilotCliCommand } = await import('../services/integrations/CopilotCliHooksInstaller.js');
      const exitCode = await handleCopilotCliCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }

    case 'devin': {
      const { handleDevinCommand } = await import('../services/integrations/DevinHooksInstaller.js');
      process.exitCode = await handleDevinCommand(args[1]?.toLowerCase(), args.slice(2));
      break;
    }

    case 'muse': {
      const { handleMuseCommand } = await import('../services/integrations/MuseHooksInstaller.js');
      const exitCode = await handleMuseCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }

    case 'worker': {
      const { runWorkerAliasCommand } = await import('./commands/server.js');
      runWorkerAliasCommand(args.slice(1));
      break;
    }

    case 'search': {
      const { runSearchCommand } = await import('./commands/runtime.js');
      await runSearchCommand(args.slice(1));
      break;
    }

    case 'savings': {
      const { runSavingsCommand } = await import('./commands/savings.js');
      await runSavingsCommand(args.slice(1));
      break;
    }

    case 'pin': {
      const { runPinCommand } = await import('./commands/pins.js');
      await runPinCommand(args.slice(1));
      break;
    }

    case 'unpin': {
      const { runUnpinCommand } = await import('./commands/pins.js');
      await runUnpinCommand(args.slice(1));
      break;
    }

    case 'unpromote': {
      const { runUnpromoteCommand } = await import('./commands/pins.js');
      await runUnpromoteCommand(args.slice(1));
      break;
    }

    case 'mcp': {
      const { runMcpCommand } = await import('./commands/runtime.js');
      runMcpCommand();
      break;
    }

    case 'hook': {
      const { runHookCommand } = await import('./commands/runtime.js');
      runHookCommand(args.slice(1));
      break;
    }

    case 'adopt': {
      const { runAdoptCommand } = await import('./commands/runtime.js');
      runAdoptCommand(args.slice(1));
      break;
    }

    case 'projects': {
      if (args[1] === 'plan-move') {
        const { runProjectPlanMoveCommand } = await import('./commands/runtime.js');
        runProjectPlanMoveCommand(args.slice(2));
        break;
      }
      if (args[1] === 'move') {
        const { runProjectMoveCommand } = await import('./commands/runtime.js');
        runProjectMoveCommand(args.slice(2));
        break;
      }
      throw new Error('Usage: memindex projects plan-move --from <project> --to <project> --rules <file> | memindex projects move --plan <plan.json> [--apply]');
    }

    case 'project': {
      const { runProjectCommand } = await import('./commands/runtime.js');
      runProjectCommand(args.slice(1));
      break;
    }

    case 'import': {
      if (args[1] === 'chats') {
        const { runChatImportCommand } = await import('./commands/chat-import.js');
        await runChatImportCommand(args.slice(2));
        break;
      }
      if (args[1] === 'reviews') {
        const { runReviewImportCommand } = await import('./commands/review-import.js');
        await runReviewImportCommand(args.slice(2));
        break;
      }
      if (args[1] === 'jira') {
        const { runJiraImportCommand } = await import('./commands/jira-import.js');
        await runJiraImportCommand(args.slice(2));
        break;
      }
      const { runImportCommand } = await import('./commands/runtime.js');
      runImportCommand(args.slice(1));
      break;
    }

    case 'distill': {
      const { runDistillCommand } = await import('./commands/distill.js');
      await runDistillCommand(args.slice(1));
      break;
    }

    case 'export': {
      const { runExportCommand } = await import('./commands/runtime.js');
      runExportCommand(args.slice(1));
      break;
    }

    case 'sync': {
      const { runSyncCommand } = await import('./commands/sync.js');
      await runSyncCommand(args.slice(1));
      break;
    }

    case 'cleanup': {
      const { runCleanupCommand } = await import('./commands/runtime.js');
      runCleanupCommand(args.slice(1));
      break;
    }

    case 'snapshot': {
      const { runSnapshotCommand } = await import('./commands/runtime.js');
      runSnapshotCommand(args.slice(1));
      break;
    }

    case 'transcript': {
      const subCommand = args[1]?.toLowerCase();
      if (subCommand === 'watch') {
        const { runTranscriptWatchCommand } = await import('./commands/runtime.js');
        runTranscriptWatchCommand();
      } else if (subCommand === 'import') {
        const { runTranscriptImportCommand } = await import('./commands/runtime.js');
        runTranscriptImportCommand(args.slice(2));
      } else {
        console.error(styleText('red', `Unknown transcript subcommand: ${subCommand ?? '(none)'}`));
        console.error(`Usage: npx memindex transcript watch | transcript import [--since <time>] [--until <time>] [--project-dir <folder>] [--dry-run]`);
        process.exit(1);
      }
      break;
    }

    case 'memory': {
      const subCommand = args[1]?.toLowerCase();
      if (subCommand === 'ingest') {
        const { runMemoryIngestCommand } = await import('./commands/runtime.js');
        runMemoryIngestCommand(args.slice(2));
      } else {
        console.error(styleText('red', `Unknown memory subcommand: ${subCommand ?? '(none)'}`));
        console.error(`Usage: npx memindex memory ingest [--source <dir> | --all] [--dry-run] [--require-cwd]`);
        process.exit(1);
      }
      break;
    }

    default: {
      console.error(styleText('red', `Unknown command: ${command}`));
      console.error(`Run ${styleText('bold', 'npx memindex --help')} for usage information.`);
      process.exit(1);
    }
  }
}

main().catch((error) => {
  console.error(styleText('red', 'Fatal error:'), error.message || error);
  process.exit(1);
});
