import { describe, expect, it } from 'bun:test';
import { redactJsonStrings, redactSensitive } from '../../src/utils/redaction.js';

const alnum = 'AbCd0123456789'.repeat(24);
const tokens: Array<[string, string]> = [
  ['github_pat', 'gh' + 'p_' + alnum.slice(0, 36)],
  ['openai_key', 'sk-' + alnum.slice(0, 40)],
  ['anthropic_key', 'sk-' + 'ant-' + alnum.slice(0, 40)],
  ['google_api_key', 'AI' + 'za' + alnum.slice(0, 35)],
  ['atlassian_token', 'AT' + 'ATT3' + alnum.slice(0, 186)],
  ['heroku_token', 'HR' + 'KU-AA' + alnum.slice(0, 58)],
  ['grafana_token', 'gl' + 'sa_' + alnum.slice(0, 32) + '_1234abcd'],
  ['grafana_token', 'gl' + 'c_' + alnum.slice(0, 60) + '=='],
  ['postman_token', 'PM' + 'AK-' + 'a'.repeat(24) + '-' + 'b'.repeat(34)],
  ['pulumi_token', 'pu' + 'l-' + 'a'.repeat(40)],
  ['doppler_token', 'dp' + '.pt.' + alnum.slice(0, 43)],
  ['doppler_token', 'dp' + '.st.' + alnum.slice(0, 43)],
];

describe('secrets in JSON-stringified tool output', () => {
  it('redacts decoded cookie headers after escaped whitespace', () => {
    const input = JSON.stringify({ stdout: 'Cookie:\tsecret-session-value\r\nAccept: application/json' });
    const result = redactSensitive(input, { enabled: true });
    expect(JSON.parse(result.redacted).stdout).toBe("Cookie:\t<redacted type='cookie'/>\r\nAccept: application/json");
    expect(result.counts).toEqual({ cookie: 1 });
  });

  it('keeps URL-password opt-outs independent of decoded cookie scanning', () => {
    const input = JSON.stringify({ stdout: 'https://user:private-pass@host/repo', Cookie: 'private-session' });
    const result = redactSensitive(input, { enabled: true, disabledBuiltinPatterns: ['url_password'] });
    expect(JSON.parse(result.redacted)).toEqual({ stdout: 'https://user:private-pass@host/repo', Cookie: "<redacted type='cookie'/>" });
    expect(result.counts).toEqual({ cookie: 1 });
  });

  it('preserves unsafe integer digits when masking a JSON Cookie value', () => {
    const input = '{"id":9223372036854775807,"headers":{"Cookie":"session=private"}}';
    const result = redactSensitive(input, { enabled: true });
    expect(result.redacted).toBe('{"id":9223372036854775807,"headers":{"Cookie":"<redacted type=\'cookie\'/>"}}');
    expect(result.redacted.match(/"id":(\d+)/)?.[1]).toBe('9223372036854775807');
    expect(JSON.parse(result.redacted).headers.Cookie).toBe("<redacted type='cookie'/>");
    expect(result.counts.cookie).toBe(1);
  });

  for (const cookie of [String.raw`session=\"private\"`, String.raw`session=private\\value\u003bother=secret`]) {
    it(`preserves surrounding JSON bytes when masking ${cookie}`, () => {
      const prefix = String.raw`{ "id":9223372036854775807, "number":1.2300e+04, "label":"\u0061\/b", "headers": { "Cookie" : "`;
      const suffix = '" }, "same":1, "same":2 }\n';
      const result = redactSensitive(prefix + cookie + suffix, { enabled: true });
      expect(result.redacted).toBe(prefix + "<redacted type='cookie'/>" + suffix);
      expect(JSON.parse(result.redacted).headers.Cookie).toBe("<redacted type='cookie'/>");
      expect(result.counts.cookie).toBe(1);
    });
  }

  it('preserves escapes outside a cookie inside a JSON output string', () => {
    const input = String.raw`{ "id":9223372036854775807, "output":"\u0061\/b\nCookie: session=\"private\\value\"\r\nAccept: application\/json" }`;
    const expected = String.raw`{ "id":9223372036854775807, "output":"\u0061\/b\nCookie: <redacted type='cookie'/>\r\nAccept: application\/json" }`;
    const result = redactSensitive(input, { enabled: true });
    expect(result.redacted).toBe(expected);
    expect(JSON.parse(result.redacted).output).toContain("Cookie: <redacted type='cookie'/>\r\nAccept:");
    expect(result.counts.cookie).toBe(1);
  });

  for (const cookie of ['session="private-session"; other=private-other', "session=private's-session; other=private-other"]) {
    it(`redacts a complete quoted Cookie value ${JSON.stringify(cookie)}`, () => {
      const input = `Cookie: ${cookie}\r\nAccept: application/json`;
      for (const serialized of [false, true]) {
        const output = redactSensitive(serialized ? JSON.stringify({ output: input }) : input, { enabled: true }).redacted;
        expect(serialized ? JSON.parse(output).output : output).toBe("Cookie: <redacted type='cookie'/>\r\nAccept: application/json");
      }
      const object = { headers: { Cookie: cookie, 'Set-Cookie': [cookie] } };
      expect(JSON.parse(redactSensitive(JSON.stringify(object), { enabled: true }).redacted)).toEqual({
        headers: { Cookie: "<redacted type='cookie'/>", 'Set-Cookie': ["<redacted type='cookie'/>"] },
      });
    });
  }
  it('leaves vendor-shaped text embedded inside a longer word alone', () => {
    const text = 'prefix' + tokens[0][1];
    expect(redactSensitive(text, { enabled: true }).redacted).toBe(text);
  });

  it('redacts Cookie values in objects and arrays before a vendor token can split them', () => {
    const cookie = `access=${tokens[0][1]}; session=private-session`;
    const marker = "<redacted type='cookie'/>";
    const input = { headers: { Cookie: cookie, 'Set-Cookie': [cookie, 'session=second-private'], Accept: 'application/json' } };
    const expected = { headers: { Cookie: marker, 'Set-Cookie': [marker, marker], Accept: 'application/json' } };
    expect(redactJsonStrings(input, { enabled: true })).toEqual(expected);
    expect(JSON.parse(redactSensitive(JSON.stringify(input), { enabled: true }).redacted)).toEqual(expected);
    expect(redactJsonStrings(input, { enabled: true, disabledBuiltinPatterns: ['cookie', 'github_pat'] })).toEqual(input);
  });

  it('keeps a second pass over a redacted Cookie unchanged', () => {
    const once = redactSensitive('Cookie: session=private-session', { enabled: true });
    expect(once.redacted).not.toContain('private-session');
    expect(redactSensitive(once.redacted, { enabled: true }).redacted).toBe(once.redacted);
  });
  for (const [name, token] of tokens) {
    for (const prefix of ['', 'output\n', 'output\r\n', 'output\t']) {
      it(`redacts ${name} after ${JSON.stringify(prefix)}`, () => {
        const input = JSON.stringify({ output: prefix + token + '\nnext line' });
        const result = redactSensitive(input, { enabled: true });
        expect(result.redacted).not.toContain(token);
        expect(JSON.parse(result.redacted).output).toContain(`<redacted type='${name}'/>`);
        expect(JSON.parse(result.redacted).output).toEndWith('\nnext line');
      });
    }
  }

  for (const header of ['Cookie', 'Set-Cookie', 'cookie', 'set-cookie']) {
    for (const serialized of [false, true]) {
      it(`redacts the complete ${header} value (${serialized ? 'JSON' : 'plain'})`, () => {
        const text = `HTTP headers\n${header}: session=private-session; other=private-other\r\nAccept: application/json`;
        const result = redactSensitive(serialized ? JSON.stringify({ output: text }) : text, { enabled: true });
        expect(result.redacted).not.toContain('private-session');
        expect(result.redacted).not.toContain('private-other');
        const output = serialized ? JSON.parse(result.redacted).output : result.redacted;
        expect(output).toContain(`${header}: <redacted type='cookie'/>\r\nAccept: application/json`);
      });
    }
  }
});
