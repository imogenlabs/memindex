import { appendFileSync, statSync, renameSync, existsSync } from 'fs';
import { join } from 'path';
import { DATA_DIR } from '../shared/paths.js';
import { redactJsonStrings } from './redaction.js';

const AUDIT_LOG_PATH = join(DATA_DIR, 'observer-audit.log');
const ROTATE_AT_BYTES = 50 * 1024 * 1024;
const KEEP_GENERATIONS = 3;
const MAX_INPUT_BYTES = 4096;

export interface ObserverToolAttempt {
  source: 'Observer' | 'KnowledgeAgent';
  sessionDbId?: number;
  contentSessionId?: string;
  project?: string;
  tool_name: string;
  tool_input: unknown;
  result: 'allowed' | 'denied' | 'error';
  error_message?: string;
}

export function getObserverAuditLogPath(): string {
  return AUDIT_LOG_PATH;
}

function rotateIfNeeded(): void {
  try {
    if (!existsSync(AUDIT_LOG_PATH)) return;
    const { size } = statSync(AUDIT_LOG_PATH);
    if (size < ROTATE_AT_BYTES) return;
    for (let i = KEEP_GENERATIONS - 1; i >= 1; i--) {
      const from = `${AUDIT_LOG_PATH}.${i}`;
      const to = `${AUDIT_LOG_PATH}.${i + 1}`;
      if (existsSync(from)) renameSync(from, to);
    }
    renameSync(AUDIT_LOG_PATH, `${AUDIT_LOG_PATH}.1`);
  } catch {
  }
}

export function truncateObserverAuditInput(input: unknown, maxBytes = MAX_INPUT_BYTES): string {
  try {
    const s = typeof input === 'string' ? input : JSON.stringify(input);
    if (s === undefined) return '[UNSERIALIZABLE]';
    if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
    let bytes = 0;
    let end = 0;
    for (const codePoint of s) {
      const size = Buffer.byteLength(codePoint, 'utf8');
      if (bytes + size > maxBytes) break;
      bytes += size;
      end += codePoint.length;
    }
    return s.slice(0, end) + '…[TRUNCATED]';
  } catch {
    return '[UNSERIALIZABLE]';
  }
}

function writeAuditEntry(attempt: ObserverToolAttempt): void {
  rotateIfNeeded();
  // Redact secrets from tool input before logging, so an OpenAI key, bearer
  // token, or other credential never lands in plaintext in observer-audit.log.
  // Redaction is controlled by MEMINDEX_REDACT_ENABLED, matching the rest of
  // the redaction system; when off, input is logged verbatim as before.
  const safeInput = attempt.tool_input === undefined
    ? undefined
    : redactJsonStrings(attempt.tool_input);
  const entry = {
    ts: new Date().toISOString(),
    source: attempt.source,
    sessionDbId: attempt.sessionDbId ?? null,
    contentSessionId: attempt.contentSessionId ?? null,
    project: attempt.project ?? null,
    tool_name: attempt.tool_name,
    tool_input: truncateObserverAuditInput(safeInput),
    result: attempt.result,
    error_message: attempt.error_message ?? null,
  };
  appendFileSync(AUDIT_LOG_PATH, JSON.stringify(entry) + '\n', 'utf8');
}

export function recordObserverToolAttempt(attempt: ObserverToolAttempt): void {
  try {
    writeAuditEntry(attempt);
  } catch (err) {
    process.stderr.write(
      `[OBSERVER-AUDIT] failed to write: ${err instanceof Error ? err.message : String(err)}\n`
    );
  }
}
