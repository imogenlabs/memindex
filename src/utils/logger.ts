
import { closeSync, chmodSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from 'fs';
import { join } from 'path';
import { paths } from '../shared/paths.js';
import { emitDiagnostic } from '../shared/hook-io.js';
import { readJsonFileWithBom } from '../shared/atomic-json.js';
import { settingsTarget } from '../shared/settings-document.js';
import { redactForLog } from './redaction.js';

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
  SILENT = 4
}

export type Component =
  | 'AGENTS_MD'
  | 'AWARENESS'
  | 'BRANCH'
  | 'CHROMA'
  | 'CHROMA_MCP'
  | 'CHROMA_SYNC'
  | 'CLAUDE_MD'
  | 'CLOUD_SYNC'
  | 'CONFIG'
  | 'CONSOLE'
  | 'CONTEXT_CACHE'
  | 'CURSOR'
  | 'DB'
  | 'DEDUP'
  | 'ENV'
  | 'FOLDER_INDEX'
  | 'GIT'
  | 'GROK_INDEX'
  | 'HOOK'
  | 'HTTP'
  | 'IMPORT'
  | 'INGEST'
  | 'OAUTH'
  | 'OMP'
  | 'OPENCLAW'
  | 'OPENCODE'
  | 'PARSER'
  | 'PROCESS'
  | 'PROJECT_NAME'
  | 'QUEUE'
  | 'REDACT'
  | 'SDK'
  | 'SDK_SPAWN'
  | 'SEARCH'
  | 'SECURITY'
  | 'SESSION'
  | 'SETTINGS'
  | 'SHUTDOWN'
  | 'SYNC_APPLY'
  | 'SYNC_CLIENT'
  | 'SYSTEM'
  | 'TRANSCRIPT'
  | 'WINDSURF'
  | 'WORKER';

interface LogContext {
  sessionId?: string | number;
  memorySessionId?: string;
  correlationId?: string | number;
  [key: string]: any;
}

export type ErrorSink = (err: unknown, ctx?: Record<string, unknown>) => void;
let errorSink: ErrorSink | null = null;

/**
 * Escape raw line breaks in a value that goes into one log record.
 *
 * A log record is one physical line: the viewer (LogsModal.parseLogLine) starts
 * a new entry at every `[timestamp] [LEVEL] [COMPONENT]` prefix, and
 * `readLastLines` counts lines, not records. Tool input is model-controlled text
 * (a `Bash` command, a file path, a URL), so a `\n` inside it used to split the
 * record and let the remainder pose as a genuine entry with its own level and
 * timestamp (CWE-117 log forging). Escaping keeps the value readable and inside
 * the record it belongs to.
 *
 * Only the structural breaks the logger itself emits stay raw: the frames of a
 * stack trace (escapeStackText) and a DEBUG payload dump, whose JSON already
 * escapes line breaks inside its strings.
 */
function escapeLineBreaks(value: string): string {
  return value.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

/**
 * Keep a stack's frames on their own lines, and nothing else. Its first line
 * repeats the error message, which is data and can carry tool text, so any line
 * that is not a frame stays inside the line before it. The leading indent means
 * no line of the stack can start with the `[timestamp]` of a record, even when
 * the stack starts with the message itself.
 */
function escapeStackText(stack: string): string {
  return '  ' + stack.replace(/\r/g, '\\r').replace(/\n(?![ \t]+at )/g, '\\n');
}


class Logger {
  private level: LogLevel | null = null;
  private useColor: boolean;
  private logFilePath: string | null = null;
  private logFileInitialized: boolean = false;
  private logFileDate: string | null = null;
  private logFd: number | null = null;

  constructor() {
    this.useColor = process.stdout.isTTY ?? false;
  }

  private ensureLogFileInitialized(): void {
    const date = new Date().toISOString().split('T')[0];
    if (this.logFileInitialized && this.logFileDate === date) return;
    const firstAttemptToday = this.logFileDate !== date;
    this.closeLogFd();
    this.logFileInitialized = false;
    this.logFileDate = date;

    try {
      const logsDir = paths.logsDir();

      mkdirSync(paths.dataDir(), { recursive: true, mode: 0o700 });
      chmodSync(paths.dataDir(), 0o700);
      mkdirSync(logsDir, { recursive: true, mode: 0o700 });
      chmodSync(logsDir, 0o700);

      this.logFilePath = join(logsDir, `memindex-${date}.log`);
      this.logFd = openSync(this.logFilePath, 'a', 0o600);
      chmodSync(this.logFilePath, 0o600);
      this.logFileInitialized = true;
    } catch (error: unknown) {
      if (firstAttemptToday) {
        console.error('[LOGGER] Failed to initialize log file:', error instanceof Error ? error.message : String(error));
      }
      this.logFilePath = null;
    }
  }

  private closeLogFd(): void {
    if (this.logFd === null) return;
    try {
      closeSync(this.logFd);
    } catch {
      // Already closed or invalid: nothing left to release.
    }
    this.logFd = null;
  }

  /**
   * Appends through one file descriptor kept open for the whole day.
   * On-access antivirus can scan a file each time it is opened: Microsoft
   * Defender on macOS runs as an Endpoint Security client, and ES can hold an
   * open (AUTH_OPEN) but has no auth event for write or stat. Re-opening the
   * day log per line (appendFileSync) was measured at up to 2 s per open
   * under load; this runs on the worker's event loop, and in that state
   * /api/health went silent and the worker was reclaimed as wedged. Opening
   * once a day avoids the per-line open. The stat of the path detects an
   * external rename, delete or replace, and the next line re-opens the file.
   */
  private appendLine(path: string, text: string): void {
    if (this.logFd !== null) {
      let current = false;
      try {
        const open = fstatSync(this.logFd);
        const onDisk = statSync(path);
        current = open.ino === onDisk.ino && open.dev === onDisk.dev;
      } catch {
        // Path gone or descriptor invalid: re-open below.
      }
      if (!current) this.closeLogFd();
    }
    if (this.logFd === null) {
      this.logFd = openSync(path, 'a', 0o600);
    }
    try {
      // writeSync may accept only part of the buffer; appendFileSync looped for us.
      let bytes = Buffer.from(text, 'utf8');
      while (bytes.length > 0) {
        const written = writeSync(this.logFd, bytes);
        if (written <= 0) throw new Error('log write accepted 0 bytes');
        bytes = bytes.subarray(written);
      }
    } catch (error) {
      this.closeLogFd();
      throw error;
    }
  }

  private getLevel(): LogLevel {
    if (this.level === null) {
      try {
        const settingsPath = paths.settings();
        if (existsSync(settingsPath)) {
          const settings = settingsTarget(readJsonFileWithBom<Record<string, unknown>>(settingsPath));
          const envLevel = (settings.MEMINDEX_LOG_LEVEL || settings.AGENT_MEM_LOG_LEVEL || 'INFO').toString().toUpperCase();
          this.level = LogLevel[envLevel as keyof typeof LogLevel] ?? LogLevel.INFO;
        } else {
          this.level = LogLevel.INFO;
        }
      } catch (error: unknown) {
        console.error('[LOGGER] Failed to load log level from settings:', error instanceof Error ? error.message : String(error));
        this.level = LogLevel.INFO;
      }
    }
    return this.level;
  }

  private safeStringify(data: unknown, indent?: number, maxDepth = 6): string {
    const seen = new WeakSet<object>();
    const prune = (rawValue: unknown, depth: number): unknown => {
      if (typeof rawValue === 'bigint') return `${rawValue}n`;
      if (rawValue === null || typeof rawValue !== 'object') return rawValue;
      const toJSON = (rawValue as { toJSON?: unknown }).toJSON;
      const value: unknown = typeof toJSON === 'function' ? toJSON.call(rawValue) : rawValue;
      if (typeof value === 'bigint') return `${value}n`;
      if (value === null || typeof value !== 'object') return value;
      if (seen.has(value)) return '[Circular]';
      if (depth >= maxDepth) return Array.isArray(value) ? '[Array]' : '[Object]';
      seen.add(value);
      try {
        if (Array.isArray(value)) {
          return value.map(item => prune(item, depth + 1));
        }
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value as Record<string, unknown>)) {
          try {
            out[key] = prune((value as Record<string, unknown>)[key], depth + 1);
          } catch {
            out[key] = '[unreadable]';
          }
        }
        return out;
      } finally {
        seen.delete(value);
      }
    };
    try {
      return JSON.stringify(prune(data, 0), null, indent) ?? String(data);
    } catch {
      return Array.isArray(data) ? `[${(data as unknown[]).length} items]` : '[unserializable]';
    }
  }

  private formatData(data: any): string {
    if (data === null || data === undefined) return '';
    if (typeof data === 'string') return data;
    if (typeof data === 'number') return data.toString();
    if (typeof data === 'boolean') return data.toString();

    if (typeof data === 'object') {
      if (data instanceof Error) {
        return this.getLevel() === LogLevel.DEBUG
          ? `${data.message}\n${data.stack}`
          : data.message;
      }

      if (Array.isArray(data)) {
        return `[${data.length} items]`;
      }

      const keys = Object.keys(data);
      if (keys.length === 0) return '{}';
      if (keys.length <= 3) {
        return this.safeStringify(data);
      }
      return `{${keys.length} keys: ${keys.slice(0, 3).join(', ')}...}`;
    }

    return String(data);
  }

  formatTool(toolName: string, toolInput?: any): string {
    if (!toolInput) return toolName;

    let input = toolInput;
    if (typeof toolInput === 'string') {
      try {
        input = JSON.parse(toolInput);
      } catch {
        input = toolInput;
      }
    }

    if (input === null) return toolName;

    if (toolName === 'Bash' && input.command) {
      return `${toolName}(${input.command})`;
    }

    if (input.file_path) {
      return `${toolName}(${input.file_path})`;
    }

    if (input.notebook_path) {
      return `${toolName}(${input.notebook_path})`;
    }

    if (toolName === 'Glob' && input.pattern) {
      return `${toolName}(${input.pattern})`;
    }

    if (toolName === 'Grep' && input.pattern) {
      return `${toolName}(${input.pattern})`;
    }

    if (input.url) {
      return `${toolName}(${input.url})`;
    }

    if (input.query) {
      return `${toolName}(${input.query})`;
    }

    if (toolName === 'Task') {
      if (input.subagent_type) {
        return `${toolName}(${input.subagent_type})`;
      }
      if (input.description) {
        return `${toolName}(${input.description})`;
      }
    }

    if (toolName === 'Skill' && input.skill) {
      return `${toolName}(${input.skill})`;
    }

    if (toolName === 'LSP' && input.operation) {
      return `${toolName}(${input.operation})`;
    }

    return toolName;
  }

  private formatTimestamp(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}.${ms}`;
  }

  private log(
    level: LogLevel,
    component: Component,
    message: string,
    context?: LogContext,
    data?: any
  ): void {
    if (level < this.getLevel()) return;

    this.ensureLogFileInitialized();

    const timestamp = this.formatTimestamp(new Date());
    const levelStr = LogLevel[level].padEnd(5);
    const componentStr = component.padEnd(6);

    let correlationStr = '';
    if (context?.correlationId) {
      correlationStr = `[${escapeLineBreaks(String(context.correlationId))}] `;
    } else if (context?.sessionId) {
      correlationStr = `[session-${escapeLineBreaks(String(context.sessionId))}] `;
    }

    let dataStr = '';
    if (data !== undefined && data !== null) {
      if (data instanceof Error) {
        // The message stays on the record's own line at every level: on a line of
        // its own, a message that merely starts with a `[timestamp] [LEVEL]
        // [COMPONENT]` prefix would be a record, with no line break to escape.
        dataStr = ` ${escapeLineBreaks(data.message)}`;
        if (this.getLevel() === LogLevel.DEBUG && data.stack) {
          dataStr += `\n${escapeStackText(data.stack)}`;
        }
      } else if (this.getLevel() === LogLevel.DEBUG && typeof data === 'object') {
        // Depth-guarded: a deeply nested or self-referential payload would make
        // a plain JSON.stringify overflow the stack (RangeError), crashing the
        // caller through the logger. safeStringify prunes to a finite depth and
        // handles cycles/BigInt, so debug logging can never blow up here.
        dataStr = '\n' + this.safeStringify(data, 2);
      } else {
        dataStr = ' ' + escapeLineBreaks(this.formatData(data));
      }
    }

    let contextStr = '';
    if (context) {
      const { sessionId, memorySessionId, correlationId, ...rest } = context;
      if (Object.keys(rest).length > 0) {
        const pairs = Object.entries(rest).map(([k, v]) => {
          if (typeof v !== 'object' || v === null || v instanceof Error || v instanceof Date) {
            return `${escapeLineBreaks(k)}=${escapeLineBreaks(String(v))}`;
          }
          // safeStringify never throws: cycles, BigInt and deep nesting render as markers.
          return `${escapeLineBreaks(k)}=${escapeLineBreaks(Array.isArray(v) ? this.safeStringify(v) : this.formatData(v))}`;
        });
        contextStr = ` {${pairs.join(', ')}}`;
      }
    }

    const logLine = redactForLog(`[${timestamp}] [${levelStr}] [${componentStr}] ${correlationStr}${escapeLineBreaks(message)}${contextStr}${dataStr}`);

    if (this.logFilePath) {
      try {
        this.appendLine(this.logFilePath, logLine + '\n');
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        emitDiagnostic(`[LOGGER] Failed to write to log file: ${err.message}\n${err.stack ?? ''}\n`);
      }
    } else {
      emitDiagnostic(logLine + '\n');
    }
  }

  debug(component: Component, message: string, context?: LogContext, data?: any): void {
    this.log(LogLevel.DEBUG, component, message, context, data);
  }

  info(component: Component, message: string, context?: LogContext, data?: any): void {
    this.log(LogLevel.INFO, component, message, context, data);
  }

  warn(component: Component, message: string, context?: LogContext, data?: any): void {
    this.log(LogLevel.WARN, component, message, context, data);
  }

  setErrorSink(sink: ErrorSink | null): void {
    errorSink = sink;
  }

  error(component: Component, message: string, context?: LogContext, data?: any): void {
    this.log(LogLevel.ERROR, component, message, context, data);
    this.routeErrorToSink(message, context, data);
  }

  private routeErrorToSink(message: string, context?: LogContext, data?: any): void {
    try {
      if (!errorSink || !(data instanceof Error)) return;
      errorSink(data);
    } catch {
    }
  }

  dataIn(component: Component, message: string, context?: LogContext, data?: any): void {
    this.info(component, `→ ${message}`, context, data);
  }

  dataOut(component: Component, message: string, context?: LogContext, data?: any): void {
    this.info(component, `← ${message}`, context, data);
  }

  success(component: Component, message: string, context?: LogContext, data?: any): void {
    this.info(component, `✓ ${message}`, context, data);
  }

  failure(component: Component, message: string, context?: LogContext, data?: any): void {
    this.error(component, `✗ ${message}`, context, data);
  }
}

export const logger = new Logger();
