import { existsSync, writeFileSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join, dirname, resolve } from 'path';
import { readJsonFileWithBom } from '../../shared/atomic-json.js';
import { expandTilde, paths } from '../../shared/paths.js';
import type { EventAction, TranscriptSchema, TranscriptWatchConfig } from './types.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';

export const DEFAULT_CONFIG_PATH = paths.transcriptsConfig();
export const DEFAULT_STATE_PATH = paths.transcriptsState();

export const SAMPLE_CONFIG: TranscriptWatchConfig = {
  version: 1,
  schemas: {},
  watches: [],
  stateFile: DEFAULT_STATE_PATH
};

export function isNativeHookBackedCodexWatch(watch: { name?: string; path?: string; schema?: string | TranscriptSchema }): boolean {
  const schemaName = typeof watch.schema === 'string' ? watch.schema : watch.schema?.name;
  const nameOrSchemaIsCodex = watch.name === 'codex' || schemaName === 'codex';
  if (!nameOrSchemaIsCodex || !watch.path) return false;

  const normalizedPath = expandHomePath(watch.path).replace(/\\/g, '/');
  const codexHomes = [join(homedir(), '.codex')];
  if (process.env.CODEX_HOME) codexHomes.push(resolve(process.env.CODEX_HOME));
  return codexHomes.some(home => normalizedPath === `${join(home, 'sessions').replace(/\\/g, '/')}/**/*.jsonl`);
}

export function shouldSuppressNativeCodexAgentsContext(watch: {
  name?: string;
  path?: string;
  schema?: string | TranscriptSchema;
  context?: { mode?: string };
}): boolean {
  const schemaName = typeof watch.schema === 'string' ? watch.schema : watch.schema?.name;
  const isCanonicalCodexWatch = watch.name === 'codex' && (!schemaName || schemaName === 'codex');
  return watch.context?.mode === 'agents' && isCanonicalCodexWatch && isNativeHookBackedCodexWatch(watch);
}

export const CODEX_SUBAGENT_SOURCE = { path: 'payload.source.subagent.thread_spawn' } as const;

export type CodexWatchSettings = Pick<
  SettingsDefaults,
  'MEMINDEX_CODEX_TRANSCRIPT_INGESTION' | 'MEMINDEX_CODEX_SUBAGENT_INGESTION' | 'MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS'
>;

export function scopeNativeHookBackedCodexWatches(
  config: TranscriptWatchConfig,
  settings: CodexWatchSettings,
): { config: TranscriptWatchConfig; scoped: number; removed: number } {
  if (settings.MEMINDEX_CODEX_TRANSCRIPT_INGESTION === 'true') {
    return { config, scoped: 0, removed: 0 };
  }
  const captureSubagents = settings.MEMINDEX_CODEX_SUBAGENT_INGESTION === 'true'
    && settings.MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS !== 'true';

  let scoped = 0;
  let removed = 0;
  const watches: TranscriptWatchConfig['watches'] = [];
  for (const watch of config.watches) {
    if (!isNativeHookBackedCodexWatch(watch)) {
      watches.push(watch);
    } else if (captureSubagents) {
      scoped += 1;
      watches.push({ ...watch, subagentOnly: true, subagentSource: { ...CODEX_SUBAGENT_SOURCE } });
    } else {
      removed += 1;
    }
  }

  return {
    config: {
      ...config,
      watches,
    },
    scoped,
    removed,
  };
}

export function expandHomePath(inputPath: string): string {
  if (!inputPath) return inputPath;
  return expandTilde(inputPath);
}

type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const EVENT_ACTIONS: Record<EventAction, true> = {
  session_init: true,
  session_context: true,
  user_message: true,
  assistant_message: true,
  tool_use: true,
  tool_result: true,
  observation: true,
  file_edit: true,
  session_end: true,
};

function check(condition: unknown, location: string, rule: string): asserts condition {
  if (!condition) throw new Error(`${location} ${rule}`);
}

function checkOptionalString(value: unknown, location: string): void {
  check(value === undefined || typeof value === 'string', location, 'must be a string');
}

function checkNonEmptyString(value: unknown, location: string): void {
  check(typeof value === 'string' && value.trim().length > 0, location, 'must be a non-empty string');
}

function checkOptionalBoolean(value: unknown, location: string): void {
  check(value === undefined || typeof value === 'boolean', location, 'must be true or false');
}

function checkFieldSpec(value: unknown, location: string): void {
  if (typeof value === 'string') return;
  check(isJsonObject(value), location, 'must be a path string or an object');
  checkOptionalString(value.path, `${location}.path`);
  if (value.coalesce === undefined) return;
  check(Array.isArray(value.coalesce), `${location}.coalesce`, 'must be an array');
  value.coalesce.forEach((spec, index) => checkFieldSpec(spec, `${location}.coalesce[${index}]`));
}

function checkMatchRule(value: unknown, location: string): void {
  check(isJsonObject(value), location, 'must be an object');
  for (const key of ['path', 'regex', 'contains', 'not_contains', 'starts_with', 'not_starts_with']) {
    checkOptionalString(value[key], `${location}.${key}`);
  }
  if (typeof value.regex === 'string') {
    try {
      new RegExp(value.regex);
    } catch {
      check(false, `${location}.regex`, 'must be a valid regular expression');
    }
  }
  checkOptionalBoolean(value.exists, `${location}.exists`);
  for (const key of ['in', 'not_in']) {
    check(value[key] === undefined || Array.isArray(value[key]), `${location}.${key}`, 'must be an array');
  }
  for (const key of ['all', 'any']) {
    const rules = value[key];
    if (rules === undefined) continue;
    check(Array.isArray(rules), `${location}.${key}`, 'must be an array');
    rules.forEach((rule, index) => checkMatchRule(rule, `${location}.${key}[${index}]`));
  }
}

function checkSchema(value: unknown, location: string): void {
  check(isJsonObject(value), location, 'must be an object');
  checkNonEmptyString(value.name, `${location}.name`);
  for (const key of ['eventTypePath', 'sessionIdPath', 'cwdPath', 'projectPath']) {
    checkOptionalString(value[key], `${location}.${key}`);
  }
  check(Array.isArray(value.events), `${location}.events`, 'must be an array');
  value.events.forEach((event, index) => {
    const eventLocation = `${location}.events[${index}]`;
    check(isJsonObject(event), eventLocation, 'must be an object');
    check(typeof event.name === 'string', `${eventLocation}.name`, 'must be a string');
    check(typeof event.action === 'string' && Object.hasOwn(EVENT_ACTIONS, event.action),
      `${eventLocation}.action`, `must be one of ${Object.keys(EVENT_ACTIONS).join(', ')}`);
    if (event.match !== undefined) checkMatchRule(event.match, `${eventLocation}.match`);
    if (event.fields === undefined) return;
    check(isJsonObject(event.fields), `${eventLocation}.fields`, 'must be an object');
    for (const [name, spec] of Object.entries(event.fields)) checkFieldSpec(spec, `${eventLocation}.fields.${name}`);
  });
}

function checkWatch(value: unknown, location: string, schemas: JsonObject | undefined): void {
  check(isJsonObject(value), location, 'must be an object');
  checkNonEmptyString(value.name, `${location}.name`);
  checkNonEmptyString(value.path, `${location}.path`);
  for (const key of ['workspace', 'project', 'agentId']) checkOptionalString(value[key], `${location}.${key}`);
  for (const key of ['startAtEnd', 'subagentOnly']) checkOptionalBoolean(value[key], `${location}.${key}`);
  if (value.idleSplitMinutes !== undefined) {
    check(
      typeof value.idleSplitMinutes === 'number' && Number.isFinite(value.idleSplitMinutes) && value.idleSplitMinutes > 0,
      `${location}.idleSplitMinutes`,
      'must be a positive number',
    );
  }
  const { subagentSource, context } = value;
  if (subagentSource !== undefined) {
    check(isJsonObject(subagentSource), `${location}.subagentSource`, 'must be an object');
    check(typeof subagentSource.path === 'string', `${location}.subagentSource.path`, 'must be a string');
  }
  if (context !== undefined) {
    check(isJsonObject(context), `${location}.context`, 'must be an object');
    check(context.mode === 'agents', `${location}.context.mode`, 'must be "agents"');
    checkOptionalString(context.path, `${location}.context.path`);
    if (context.updateOn !== undefined) {
      check(Array.isArray(context.updateOn), `${location}.context.updateOn`, 'must be an array');
      context.updateOn.forEach((trigger, index) => check(trigger === 'session_start' || trigger === 'session_end',
        `${location}.context.updateOn[${index}]`, 'must be "session_start" or "session_end"'));
    }
  }
  if (typeof value.schema !== 'string') {
    check(isJsonObject(value.schema), `${location}.schema`, 'must be a schema name or an inline schema object');
    checkSchema(value.schema, `${location}.schema`);
    return;
  }
  checkNonEmptyString(value.schema, `${location}.schema`);
  const referenced = schemas?.[value.schema];
  if (referenced !== undefined) checkSchema(referenced, `schemas.${value.schema}`);
}

function assertTranscriptWatchConfigShape(parsed: unknown): asserts parsed is TranscriptWatchConfig {
  check(isJsonObject(parsed), 'the top level', 'must be an object');
  check(parsed.version === 1, 'version', 'must be 1');
  const { stateFile, schemas, watches } = parsed;
  check(stateFile === undefined || stateFile === null || typeof stateFile === 'string', 'stateFile', 'must be a string');
  if (schemas !== undefined) {
    check(isJsonObject(schemas), 'schemas', 'must be an object');
    for (const [name, schema] of Object.entries(schemas)) checkSchema(schema, `schemas.${name}`);
  }
  check(Array.isArray(watches), 'watches', 'must be an array');
  watches.forEach((watch, index) => checkWatch(watch, `watches[${index}]`, schemas));
}

export function loadTranscriptWatchConfig(path = DEFAULT_CONFIG_PATH): TranscriptWatchConfig {
  const resolvedPath = expandHomePath(path);
  if (!existsSync(resolvedPath)) {
    throw new Error(`Transcript watch config not found: ${resolvedPath}`);
  }
  const parsed = readJsonFileWithBom<unknown>(resolvedPath);
  try {
    assertTranscriptWatchConfigShape(parsed);
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid transcript watch config: ${resolvedPath} (${problem})`, { cause: error });
  }
  if (!parsed.stateFile) {
    parsed.stateFile = DEFAULT_STATE_PATH;
  }
  return parsed;
}

export function writeSampleConfig(path = DEFAULT_CONFIG_PATH): void {
  const resolvedPath = expandHomePath(path);
  const dir = dirname(resolvedPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(resolvedPath, JSON.stringify(SAMPLE_CONFIG, null, 2));
}
