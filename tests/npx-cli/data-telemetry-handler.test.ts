import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTelemetryCommand } from '../../src/npx-cli/commands/telemetry.js';
import { createCliFixture } from './data-cli-fixture.js';

let fixture: ReturnType<typeof createCliFixture>;
let previousEnv: NodeJS.ProcessEnv;
let stdinTTY: PropertyDescriptor | undefined;
let output: string[];
let errors: string[];
let spies: Array<{ mockRestore(): void }>;

beforeEach(() => {
  fixture = createCliFixture();
  previousEnv = process.env;
  process.env = {
    ...fixture.env,
    MEMINDEX_TEST_FORBIDDEN_DATA_DIR: previousEnv.MEMINDEX_TEST_FORBIDDEN_DATA_DIR,
  };
  stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
  output = [];
  errors = [];
  spies = [
    spyOn(console, 'log').mockImplementation((...args) => { output.push(args.map(String).join(' ')); }),
    spyOn(console, 'error').mockImplementation((...args) => { errors.push(args.map(String).join(' ')); }),
  ];
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
  else delete (process.stdin as unknown as { isTTY?: boolean }).isTTY;
  process.env = previousEnv;
  fixture.dispose();
});

function configPath(): string { return join(fixture.data, 'telemetry.json'); }
function readConfig(): { enabled?: boolean; installId: string; decidedAt: string } {
  return JSON.parse(readFileSync(configPath(), 'utf8'));
}

function interceptExit(): void {
  spies.push(spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`telemetry exit ${code}`);
  }));
}

describe('telemetry command real consent persistence', () => {
  it('defaults to read-only status without creating a consent file', async () => {
    await runTelemetryCommand();
    expect(output.join('\n')).toContain('DISABLED');
    expect(output.join('\n')).toContain('no telemetry config has been written');
    expect(output.join('\n')).toContain(configPath());
    expect(existsSync(configPath())).toBe(false);
  });

  it('reads an existing install ID and consent without changing the source bytes', async () => {
    const original = '{"enabled":true,"installId":"existing-anonymous-id","decidedAt":"2026-01-01T00:00:00Z"}\n';
    writeFileSync(configPath(), original);
    delete process.env.DO_NOT_TRACK;
    delete process.env.MEMINDEX_TELEMETRY;
    process.env.MEMINDEX_TELEMETRY_KEY = 'test-only-key';
    await runTelemetryCommand(['status']);
    expect(output.join('\n')).toContain('ENABLED');
    expect(output.join('\n')).toContain('existing-anonymous-id');
    expect(output.join('\n')).toContain('telemetry.json config file');
    expect(readFileSync(configPath(), 'utf8')).toBe(original);
  });

  it('disables telemetry while retaining the existing install ID and unrelated memory', async () => {
    writeFileSync(configPath(), JSON.stringify({ enabled: true, installId: 'keep-this-id', decidedAt: '' }));
    const source = join(fixture.data, 'memory-export.jsonl');
    writeFileSync(source, 'user-owned memory\n');
    await runTelemetryCommand(['disable']);
    expect(readConfig()).toEqual({
      enabled: false, installId: 'keep-this-id', decidedAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(readConfig().decidedAt))).toBe(false);
    await runTelemetryCommand(['disable']);
    expect(readConfig().enabled).toBe(false);
    expect(readConfig().installId).toBe('keep-this-id');
    expect(readFileSync(source, 'utf8')).toBe('user-owned memory\n');
    expect(output.join('\n')).toContain('Telemetry disabled.');
  });

  it('records a first opt-out without inventing an install ID', async () => {
    await runTelemetryCommand(['disable']);
    expect(readConfig().enabled).toBe(false);
    expect(readConfig().installId).toBe('');
    await runTelemetryCommand(['status']);
    expect(output.join('\n')).toContain('none recorded');
  });

  it('treats corrupt and malformed consent as disabled without rewriting the source', async () => {
    for (const original of ['{ invalid JSON', '{"enabled":"yes","installId":"keep-id"}', '{"enabled":true}']) {
      writeFileSync(configPath(), original);
      output.length = 0;
      await runTelemetryCommand(['status']);
      expect(output.join('\n')).toContain('DISABLED');
      expect(output.join('\n')).toContain('no telemetry config has been written');
      expect(readFileSync(configPath(), 'utf8')).toBe(original);
    }
  });

  it('rejects an unknown action without changing consent', async () => {
    const original = '{"enabled":false,"installId":"keep-id","decidedAt":""}\n';
    writeFileSync(configPath(), original);
    interceptExit();
    await expect(runTelemetryCommand(['unknown'])).rejects.toThrow('telemetry exit 1');
    expect(errors.join('\n')).toContain('Unknown telemetry subcommand: unknown');
    expect(errors.join('\n')).toContain('Usage:');
    expect(readFileSync(configPath(), 'utf8')).toBe(original);
  });

  it('requires interactive consent before enabling and preserves the recorded opt-out', async () => {
    const original = '{"enabled":false,"installId":"keep-id","decidedAt":""}\n';
    writeFileSync(configPath(), original);
    interceptExit();
    await expect(runTelemetryCommand(['enable'])).rejects.toThrow('telemetry exit 1');
    expect(errors.join('\n')).toContain('requires an interactive terminal');
    expect(readFileSync(configPath(), 'utf8')).toBe(original);
  });
});
