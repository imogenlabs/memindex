import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeTree } from '../../src/shared/safe-remove.js';

const loggerUrl = pathToFileURL(join(import.meta.dir, '../../src/utils/logger.ts')).href;
const redactionUrl = pathToFileURL(join(import.meta.dir, '../../src/utils/redaction.ts')).href;
const hookSpoolUrl = pathToFileURL(join(import.meta.dir, '../../src/shared/hook-spool.ts')).href;
const contextCacheUrl = pathToFileURL(join(import.meta.dir, '../../src/shared/context-cache.ts')).href;
const middlewareUrl = pathToFileURL(join(import.meta.dir, '../../src/services/worker/http/middleware.ts')).href;

function customLogFixture(enabled: boolean, customPatterns: string) {
  const root = mkdtempSync(join(tmpdir(), 'memindex-custom-logs-'));
  try {
    const home = join(root, 'home');
    const data = join(root, 'data');
    mkdirSync(home);
    mkdirSync(data);
    writeFileSync(join(data, 'settings.json'), '{}', { mode: 0o600 });
    const driver = join(root, 'driver.ts');
    writeFileSync(driver, `
      import { logger } from ${JSON.stringify(loggerUrl)};
      import { summarizeRequestBody } from ${JSON.stringify(middlewareUrl)};
      import { readFileSync, readdirSync } from 'node:fs';
      import { join } from 'node:path';
      const key = 'sk-' + 'a'.repeat(30);
      logger.info('SYSTEM', 'internal INTERNAL-1234 ' + key);
      const summary = summarizeRequestBody('POST', '/api/sessions/observations', {
        tool_name: 'Bash', tool_input: { command: 'echo INTERNAL-1234 ' + key }
      });
      const logs = join(process.env.MEMINDEX_DATA_DIR!, 'logs');
      const log = readdirSync(logs).map(name => readFileSync(join(logs, name), 'utf8')).join('');
      console.log(JSON.stringify({ log, summary }));
    `);
    const result = spawnSync(process.execPath, [driver], {
      cwd: root,
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
        MEMINDEX_DATA_DIR: data, MEMINDEX_REDACT_ENABLED: String(enabled),
        MEMINDEX_REDACT_CUSTOM_PATTERNS: customPatterns, MEMINDEX_REDACT_DISABLED_BUILTINS: 'openai_key',
        MEMINDEX_REDACT_LOG_MATCHES: 'true', MEMINDEX_TELEMETRY_ENABLED: 'false', MEMINDEX_TRACE_ENABLED: 'false' },
      encoding: 'utf8', timeout: 5000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as { log: string; summary: string };
  } finally {
    removeTree(root, tmpdir());
  }
}

function logFixture(existing: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'memindex-private-logs-'));
  try {
    const home = join(root, 'home');
    const data = join(root, 'data');
    mkdirSync(home);
    const driver = join(root, 'driver.ts');
    writeFileSync(driver, `
      import { logger } from ${JSON.stringify(loggerUrl)};
      import { redactForLog } from ${JSON.stringify(redactionUrl)};
      import { HookSpool } from ${JSON.stringify(hookSpoolUrl)};
      import { writeContextCache, contextCacheFilePath } from ${JSON.stringify(contextCacheUrl)};
      import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const data = process.env.MEMINDEX_DATA_DIR!;
      const logs = join(data, 'logs');
      const file = join(logs, 'memindex-' + new Date().toISOString().split('T')[0] + '.log');
      process.umask(0);
      if (${existing}) {
        mkdirSync(logs, { recursive: true, mode: 0o755 });
        chmodSync(data, 0o755);
        chmodSync(logs, 0o755);
        writeFileSync(file, 'old log', { mode: 0o644 });
      }
      const key = 'sk-' + 'a'.repeat(30);
      logger.info('SYSTEM', 'secret-message ' + key, { nested: [ { apiKey: key } ], command: '--api-key ' + key }, new Error(key));
      const log = readFileSync(file, 'utf8');
      const spool = new HookSpool(join(data, 'state', 'hook-spool'));
      const payload = { contentSessionId: 'log-security', platformSource: 'claude', toolName: 'Bash', toolInput: {}, toolResponse: {} };
      const spoolFile = spool.enqueue('observation', payload);
      const keys = { projects: ['log-security'], platformSource: 'claude', colors: false };
      writeContextCache(keys, 'private cached context', 1, 'fresh');
      const cacheFile = contextCacheFilePath(keys);
      if (${existing}) {
        chmodSync(spoolFile, 0o644);
        chmodSync(cacheFile, 0o644);
        spool.enqueue('observation', payload);
        writeContextCache(keys, 'private cached context', 2, 'fresh');
      }
      console.log(JSON.stringify({ log, redacted: redactForLog('curl --api-key ' + key),
        modes: [data, logs, file].map(p => statSync(p).mode & 0o777),
        cacheModes: [spoolFile, cacheFile].map(p => statSync(p).mode & 0o777) }));
    `);
    const result = spawnSync(process.execPath, [driver], {
      cwd: root,
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
        MEMINDEX_DATA_DIR: data, MEMINDEX_REDACT_ENABLED: 'false', MEMINDEX_REDACT_DISABLED_BUILTINS: 'openai_key',
        MEMINDEX_TELEMETRY_ENABLED: 'false', MEMINDEX_TRACE_ENABLED: 'false' },
      encoding: 'utf8', timeout: 5000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as { log: string; redacted: string; modes: number[]; cacheModes: number[] };
  } finally {
    removeTree(root, tmpdir());
  }
}

describe('private worker logs (AMEM-247 F25/F38/F44/F50/F51)', () => {
  it('redacts messages, context and errors with storage redaction disabled', () => {
    const result = logFixture(false);
    expect(result.log).toContain('secret-message');
    expect(result.log).toContain("<redacted type='openai_key'/>");
    expect(result.log).not.toContain('sk-' + 'a'.repeat(30));
  });

  it('always applies built-ins to log previews even when a storage pattern is disabled', () => {
    expect(logFixture(false).redacted).toBe("curl --api-key <redacted type='openai_key'/>");
  });

  it('preserves enabled custom masking in logger output and HTTP tool summaries', () => {
    const result = customLogFixture(true, JSON.stringify([{ name: 'internal', regex: 'INTERNAL-[0-9]{4}' }]));
    for (const text of [result.log, result.summary]) {
      expect(text).toContain("<redacted type='internal'/>");
      expect(text).toContain("<redacted type='openai_key'/>");
      expect(text).not.toContain('INTERNAL-1234');
      expect(text).not.toContain('sk-' + 'a'.repeat(30));
    }
  });

  it('leaves custom masking off with memory redaction disabled while enforcing built-ins', () => {
    const result = customLogFixture(false, JSON.stringify([{ name: 'internal', regex: 'INTERNAL-[0-9]{4}' }]));
    for (const text of [result.log, result.summary]) {
      expect(text).toContain('INTERNAL-1234');
      expect(text).toContain("<redacted type='openai_key'/>");
    }
  });

  it.each([
    [JSON.stringify([{ name: 'invalid', regex: '[' }]), 'custom pattern skipped: invalid regex'],
    ['[invalid-json', 'failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON'],
  ])('logs malformed custom-pattern warnings without recursive logging (%s)', (patterns, warning) => {
    const result = customLogFixture(true, patterns);
    expect(result.log).toContain(warning);
    expect(result.summary).toContain("<redacted type='openai_key'/>");
    expect(result.log).not.toContain('sk-' + 'a'.repeat(30));
  });

  it.each([false, true])('keeps new and rewritten hook spool and context cache files owner-only (existing=%s)', existing => {
    expect(logFixture(existing).cacheModes).toEqual([0o600, 0o600]);
  });

  it.each([false, true])('keeps new and existing data/log directories and current logs private (existing=%s)', existing => {
    expect(logFixture(existing).modes).toEqual([0o700, 0o700, 0o600]);
  });
});
