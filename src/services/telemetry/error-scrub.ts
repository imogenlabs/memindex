import os from 'os';
import { logger } from '../../utils/logger.js';

export const MESSAGE_MAX_CHARS = 500;
export const STACK_MAX_CHARS = 2048;
export const STACK_MAX_FRAMES = 10;

export const MAX_RAW_INPUT_CHARS = 8192;

export const REDACTED = '[REDACTED]';

export function capRawInput(text: unknown): string {
  try {
    if (typeof text !== 'string') {
      if (text === null || text === undefined) return '';
      try {
        text = String(text);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'error-scrub: String() coercion of non-string input failed', undefined, err);
        return '';
      }
    }
    const s = text as string;
    return s.length > MAX_RAW_INPUT_CHARS ? s.slice(0, MAX_RAW_INPUT_CHARS) : s;
  } catch {
    return '';
  }
}

export function redactHomeDir(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  let home = '';
  try {
    home = os.homedir() || '';
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'error-scrub: os.homedir() failed; skipping home-dir redaction', undefined, err);
    home = '';
  }
  if (!home) return text;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return text.replace(new RegExp(escaped, 'g'), '~');
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'error-scrub: home-dir RegExp replace failed; using split/join fallback', undefined, err);
    return text.split(home).join('~');
  }
}

export function redactAbsolutePaths(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  return text
    .replace(/(?<![~\w])\/(?:[^\s/:"'()]+\/)+([^\s/:"'()]+)/g, '$1')
    .replace(/[A-Za-z]:\\(?:[^\s\\:"'()]+\\)*([^\s\\:"'()]+)/g, '$1')
    .replace(/\\\\[^\s\\:"'()]+(?:\\[^\s\\:"'()]+)*\\([^\s\\:"'()]+)/g, '$1');
}

export function redactUrlQueryStrings(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  return text.replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'()]+/g, match => {
    if (/^https?:\/\/hooks\.slack\.com\/services\//i.test(match)) {
      return match.replace(/^(https?:\/\/hooks\.slack\.com\/services\/)[^\s"'()]+/i, `$1${REDACTED}`);
    }
    return match
      .replace(/[?#].*$/, '')
      .replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s]+@/, `$1${REDACTED}@`);
  });
}

export function redactResidualQueryStrings(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  return text.replace(/\?[^\s"'()]*/g, '');
}

export function redactAssignmentSecrets(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  return text.replace(
    /\b(?:access[_-]?token|api[_-]?key|auth(?:orization)?|secret|password|passwd|jwt|session[_-]?id|token)=[^\s"'&]+/gi,
    (match) => {
      const eq = match.indexOf('=');
      return `${match.slice(0, eq + 1)}${REDACTED}`;
    }
  );
}

export function redactSecrets(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  let out = text;
  out = out.replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}/g, REDACTED);
  out = out.replace(/\b[A-Za-z0-9_-]{10,512}\.[A-Za-z0-9_-]{10,512}\.[A-Za-z0-9_-]{10,512}\b/g, REDACTED);
  out = out.replace(
    /\b(?:sk|pk|rk|ak|phc|phx|ph|ghp|gho|ghs|xox[bpasr])[-_][A-Za-z0-9_-]{8,512}\b/gi,
    REDACTED
  );
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{8,512}\b/gi, REDACTED);
  out = out.replace(/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[0-9A-Z]{16}\b/g, REDACTED);
  out = out.replace(/\b[0-9a-fA-F]{24,4096}\b/g, REDACTED);
  out = out.replace(
    /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
    REDACTED
  );
  out = out.replace(/\b(?=[A-Za-z0-9+/_-]{0,4096}\d)[A-Za-z0-9+/_-]{32,4096}={0,2}\b/g, REDACTED);
  out = out.replace(
    /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/g,
    REDACTED
  );
  return out;
}

export function collapseWhitespace(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  return text.replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

export function redactText(text: unknown): string {
  let out = capRawInput(text);
  if (out.length === 0) return '';
  out = redactHomeDir(out);
  out = redactUrlQueryStrings(out);
  out = redactAbsolutePaths(out);
  out = redactResidualQueryStrings(out);
  out = redactAssignmentSecrets(out);
  out = redactSecrets(out);
  return out;
}

export function scrubMessage(message: unknown): string {
  try {
    const redacted = collapseWhitespace(redactText(capRawInput(message)));
    return redacted.length > MESSAGE_MAX_CHARS
      ? redacted.slice(0, MESSAGE_MAX_CHARS)
      : redacted;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'error-scrub: message scrub failed; emitting empty message', undefined, err);
    return '';
  }
}

export function scrubStack(stack: unknown): string {
  try {
    if (typeof stack !== 'string' || stack.length === 0) return '';
    const lines = capRawInput(stack).split('\n');
    const redacted = lines
      .slice(0, STACK_MAX_FRAMES + 1)
      .map(line => redactText(line).replace(/[ \t]+/g, ' ').trimEnd())
      .join('\n')
      .trim();
    const finalText = redactSecrets(redacted);
    return finalText.length > STACK_MAX_CHARS
      ? finalText.slice(0, STACK_MAX_CHARS)
      : finalText;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'error-scrub: stack scrub failed; emitting empty stack', undefined, err);
    return '';
  }
}

export type ScrubbedError = {
  type: string;
  message: string;
  stack: string;
};

export function extractErrorType(err: unknown): string {
  try {
    if (err instanceof Error) {
      try {
        const name = err.name;
        if (typeof name === 'string' && name.length > 0) {
          return collapseWhitespace(name).slice(0, 100);
        }
      } catch {
      }
      try {
        const ctor = err.constructor?.name;
        if (typeof ctor === 'string' && ctor.length > 0) return ctor.slice(0, 100);
      } catch {
      }
      return 'Error';
    }
    if (err === null) return 'NullError';
    if (err === undefined) return 'UndefinedError';
    if (typeof err === 'string') return 'StringError';
    if (typeof err === 'object') {
      try {
        const ctor = (err as { constructor?: { name?: unknown } }).constructor?.name;
        if (typeof ctor === 'string' && ctor.length > 0) return ctor.slice(0, 100);
      } catch {
      }
      return 'ObjectError';
    }
    return typeof err === 'number' || typeof err === 'boolean'
      ? `${typeof err}Error`
      : 'UnknownError';
  } catch {
    return 'Error';
  }
}

function safeReadField(err: unknown, field: 'message' | 'stack'): string {
  try {
    if (err && typeof err === 'object') {
      try {
        const value = (err as Record<string, unknown>)[field];
        if (typeof value === 'string') return value;
      } catch (error) {
        const readErr = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', `error-scrub: reading .${field} off thrown value failed (hostile getter)`, undefined, readErr);
        return '';
      }
    }
    return '';
  } catch {
    return '';
  }
}

export function scrubError(err: unknown): ScrubbedError {
  try {
    const type = extractErrorType(err);

    let rawMessage = safeReadField(err, 'message');
    if (!rawMessage) {
      try {
        if (typeof err === 'string') rawMessage = err;
        else if (err !== null && err !== undefined && !(err instanceof Error)) {
          rawMessage = String(err);
        }
      } catch (error) {
        const coercionErr = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'error-scrub: stringifying non-Error thrown value failed', undefined, coercionErr);
        rawMessage = '';
      }
    }

    const rawStack = safeReadField(err, 'stack');

    return {
      type,
      message: scrubMessage(rawMessage),
      stack: scrubStack(rawStack),
    };
  } catch {
    return { type: 'Error', message: '', stack: '' };
  }
}

export function messageTemplate(message: unknown): string {
  const base = typeof message === 'string' ? message : '';
  return base
    .replace(/\[REDACTED\]/g, '§')
    .replace(/'[^']*'/g, "'§'")
    .replace(/"[^"]*"/g, '"§"')
    .replace(/\b\d+\b/g, '§')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 200);
}
