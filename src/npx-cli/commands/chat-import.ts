import { parseArgs, styleText } from 'node:util';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import {
  defaultTranscriptImportDeps,
  isoOf,
  runTranscriptImport,
  type TranscriptImportOptions,
  type TranscriptImportResult,
} from '../../services/transcripts/claude-code-import.js';
import { describeEstimate, estimateWriterCost } from '../../services/transcripts/chats/cost.js';
import { CHAT_SOURCES, chatSourceFor, type ChatSource } from '../../services/transcripts/chats/sources.js';

export const CHAT_IMPORT_USAGE =
  'Usage: npx memindex import chats --from <tool> [--dir <folder>] [--since <ISO time>] [--until <ISO time>] [--dry-run] [--verbose]\n'
  + `  <tool> is one of: ${CHAT_SOURCES.map(source => source.id).join(', ')}`;

class UsageError extends Error {}

export interface ChatImportArgs {
  source: ChatSource;
  options: TranscriptImportOptions;
  verbose: boolean;
}

function parseTime(name: string, value: unknown): number | null {
  if (value === undefined) return null;
  const parsed = Date.parse(String(value));
  if (!Number.isFinite(parsed)) throw new UsageError(`${name} needs a date and time, for example 2026-10-14T10:54:00Z`);
  return parsed;
}

export function parseChatArgs(argv: string[]): ChatImportArgs {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        from: { type: 'string' }, dir: { type: 'string' }, since: { type: 'string' }, until: { type: 'string' },
        'dry-run': { type: 'boolean' }, verbose: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(CHAT_IMPORT_USAGE);
  }
  if (typeof values.from !== 'string' || !values.from.trim()) throw new UsageError(`Say which tool's chats to import.\n${CHAT_IMPORT_USAGE}`);
  const source = chatSourceFor(values.from);
  if (!source) throw new UsageError(`"${values.from}" is not a tool MemIndex can read chats from.\n${CHAT_IMPORT_USAGE}`);
  if (values.dir !== undefined && !String(values.dir).trim()) throw new UsageError('--dir needs a folder.');
  const sinceMs = parseTime('--since', values.since);
  const untilMs = parseTime('--until', values.until);
  if (sinceMs !== null && untilMs !== null && sinceMs > untilMs) throw new UsageError('--since is after --until');
  return {
    source,
    options: { sinceMs, untilMs, projectDir: typeof values.dir === 'string' ? values.dir.trim() : source.defaultDir(), dryRun: values['dry-run'] === true },
    verbose: values.verbose === true,
  };
}

function writerOf(settings: Record<string, string>): { model: string; description: string } {
  const provider = (settings.MEMINDEX_PROVIDER || 'claude').toLowerCase();
  const models: Record<string, string> = {
    claude: settings.MEMINDEX_MODEL, codex: settings.MEMINDEX_CODEX_MODEL, gemini: settings.MEMINDEX_GEMINI_MODEL, openrouter: settings.MEMINDEX_OPENROUTER_MODEL,
  };
  const model = models[provider] ?? '';
  return { model, description: `Your note writer is ${provider}${model ? ` (${model})` : ''}.` };
}

export function formatChatReport(result: TranscriptImportResult, source: ChatSource, dryRun: boolean, writer: { model: string; description: string }): string[] {
  const noun = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const verb = dryRun ? 'Would send' : 'Sent';
  const lines = [
    `Read ${noun(result.sessionsScanned, `${source.label} chat`)}: ${result.sessionsWithWork} with something new to import`
      + `${result.sessionsExcluded > 0 ? `, ${result.sessionsExcluded} in folders you excluded` : ''}`
      + `${result.sessionsWithoutFolder > 0 ? `, ${result.sessionsWithoutFolder} skipped because the chat does not say which folder it was in` : ''}.`,
    `${verb} ${noun(result.prompts, 'prompt')}, ${noun(result.toolUses, 'tool use')} and ${noun(result.summaries, 'summary', 'summaries')} to the note writer`
      + `${result.alreadyRecorded > 0 ? ` (${result.alreadyRecorded} events were already in MemIndex and are skipped)` : ''}.`,
    describeEstimate(estimateWriterCost(result, writer.model), writer.description),
  ];
  if (dryRun) lines.push('Dry run. Nothing was sent.');
  else if (result.toolUses + result.summaries > 0) lines.push('The note writer works through these in the background. Run the same command again any time; chats already imported are skipped.');
  return lines;
}

export async function runChatImportCommand(argv: string[]): Promise<void> {
  try {
    const { source, options, verbose } = parseChatArgs(argv);
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false, { readOnly: true }) as unknown as Record<string, string>;
    const writer = writerOf(settings);
    console.log(`${options.dryRun ? 'Previewing' : 'Importing'} ${source.label} chats from ${options.projectDir}`
      + `${options.sinceMs !== null ? ` since ${isoOf(options.sinceMs)}` : ''}${options.untilMs !== null ? ` until ${isoOf(options.untilMs)}` : ''}`);
    const { settleHookSpoolNudges } = await import('../../cli/spool-hook-event.js');
    const result = await runTranscriptImport(options, defaultTranscriptImportDeps(line => { if (verbose || !options.dryRun) console.log(line); }), source);
    await settleHookSpoolNudges();
    for (const line of formatChatReport(result, source, options.dryRun, writer)) console.log(line);
    if (result.error) {
      console.error(styleText('red', `Stopped: ${result.error}. Run the same command again to carry on; nothing already sent is sent twice.`));
      process.exit(1);
    }
  } catch (error) {
    console.error(styleText('red', error instanceof UsageError ? error.message : `The import stopped: ${error instanceof Error ? error.message : String(error)}`));
    process.exit(1);
  }
}
