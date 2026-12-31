import { describe, expect, it } from 'bun:test';
import { stripMemoryTagsFromJsonStrings, stripSystemReminders } from '../../src/utils/tag-stripping.js';
import { redactSensitive } from '../../src/utils/redaction.js';

const OPENERS = 20_000;
const BUDGET_MS = 1_500;

function timed<T>(run: () => T): { result: T; ms: number } {
  const started = performance.now();
  const result = run();
  return { result, ms: performance.now() - started };
}

describe('tag and key scans stay linear on hostile input', () => {
  it('passes a payload full of unclosed memory tags through quickly and unchanged', () => {
    const payload = { a: '<private>'.repeat(OPENERS), b: { c: '<memindex-context x="1">'.repeat(OPENERS) } };

    const { result, ms } = timed(() => stripMemoryTagsFromJsonStrings(payload));

    expect(ms).toBeLessThan(BUDGET_MS);
    expect(result).toEqual(payload);
  });

  it('still strips a balanced tag inside a payload string', () => {
    expect(stripMemoryTagsFromJsonStrings({ a: 'keep <private>drop</private> this' })).toEqual({ a: 'keep  this' });
    expect(stripMemoryTagsFromJsonStrings({ a: 'no tags < here', n: 3 })).toEqual({ a: 'no tags < here', n: 3 });
  });

  it('strips system reminders the way the old pattern did, in linear time', () => {
    const cases: [string, string][] = [
      ['a<system-reminder>x</system-reminder>b', 'ab'],
      ['<system-reminder>x</system-reminder><system-reminder>y</system-reminder>z', 'z'],
      ['a<system-reminder>x<system-reminder>y</system-reminder>b</system-reminder>', 'ab</system-reminder>'],
      ['a<system-reminder>never closed', 'a<system-reminder>never closed'],
      ['plain', 'plain'],
    ];
    for (const [input, expected] of cases) expect(stripSystemReminders(input)).toBe(expected);

    const hostile = '<system-reminder>'.repeat(OPENERS);
    const { result, ms } = timed(() => stripSystemReminders(hostile));
    expect(ms).toBeLessThan(BUDGET_MS);
    expect(result).toBe(hostile);
  });

  it('redacts private keys as before, and gives up quickly on keys that never end', () => {
    const key = '-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----';
    const config = { enabled: true };
    expect(redactSensitive(`before ${key} after`, config).redacted).toBe("before <redacted type='private_key_pem'/> after");
    expect(redactSensitive(`-----BEGIN RSA PRIVATE KEY-----\npartial\n${key}`, config).redacted).toBe(
      "-----BEGIN RSA PRIVATE KEY-----\npartial\n<redacted type='private_key_pem'/>"
    );

    const hostile = '-----BEGIN PRIVATE KEY-----'.repeat(OPENERS);
    const { result, ms } = timed(() => redactSensitive(hostile, config));
    expect(ms).toBeLessThan(BUDGET_MS);
    expect(result.redacted).toBe(hostile);
  });
});
