import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts registry passwords in an .npmrc', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['npmrc_password', 'aHVudGVyMmh1bnRlcjI=', '//npm.acme.example/:username=ci\n//npm.acme.example/:_password=', '\n//npm.acme.example/:always-auth=true\n'],
    ['npmrc_password', btoa('ci:hunter2hunter2'), 'registry=https://npm.acme.example/\n_auth = ', '\nemail=ci@acme.example'],
    ['npmrc_password', btoa('ci:hunter2hunter2'), '{"stdout":"//npm.acme.example/:_auth=\\"', '\\"\\n"}'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    '//npm.acme.example/:_password=${NPM_PASSWORD}', '_auth = undefined', '_auth = HTTPBasicAuth2(user)', '  self._password = password1', '_password = None',
  ]) {
    expect(redactSensitive(text, { enabled: true, disabledBuiltinPatterns: ['generic_password'] }).redacted).toBe(text);
  }
});

test('redacts short letters-only base64 registry credentials in an .npmrc', () => {
  const cases: Array<[secret: string, before: string, after: string]> = [
    [btoa('user:AbCdEfGhIj'), '_auth=', '\n'],
    [btoa('user:abcdefghij'), '//registry.example.com/:_auth=', '\n'],
    [btoa('abcdefghijkl'), '//registry.example.com/:_password=', '\n'],
  ];
  for (const [secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='npmrc_password'/>${after}`);
  }
});

test('redacts first-line global _auth and _password in JSON-serialized output', () => {
  const auth = 'Y2k6aHVudGVyMmh1bnRlcjI=';
  const pass = 'aHVudGVyMmh1bnRlcjI=';
  expect(redact(JSON.stringify(`_auth=${auth}\n`))).toBe(JSON.stringify(`_auth=<redacted type='npmrc_password'/>\n`));
  expect(redact(JSON.stringify(`_password=${pass}\n`))).toBe(JSON.stringify(`_password=<redacted type='npmrc_password'/>\n`));
  expect(redact(JSON.stringify({ stdout: `_auth=${auth}\n` }))).toBe(JSON.stringify({ stdout: `_auth=<redacted type='npmrc_password'/>\n` }));
  expect(redact(JSON.stringify('_auth = undefined\n'))).toBe(JSON.stringify('_auth = undefined\n'));
});
