import { describe, expect, it } from 'bun:test';
import { extractSignatureFromLines } from '../../../src/services/smart-file-read/parser.js';

describe('source signature whitespace', () => {
  it('bounds work for a whitespace run followed by a non-delimiter', () => {
    const line = `function f(a,${' '.repeat(60_000)}b) {`;
    const started = performance.now();
    const signature = extractSignatureFromLines([line], 0, 0);
    expect(performance.now() - started).toBeLessThan(500);
    expect(signature.length).toBe(200);
    expect(signature).toStartWith('function f(a,');
    expect(signature).toEndWith('...');
  });

  it('retains signatures with braces, colons and multiline declarations', () => {
    expect(extractSignatureFromLines(['  function f() {  '], 0, 0)).toBe('function f()');
    expect(extractSignatureFromLines(['  def f():  '], 0, 0)).toBe('def f()');
    expect(extractSignatureFromLines(['function f(', '  x,', '  y) {'], 0, 2)).toBe('function f( x, y)');
    expect(extractSignatureFromLines(['type Answer = number;'], 0, 0)).toBe('type Answer = number;');
  });
});

for (const [label, lines, expected] of [
  ['destructured defaults', ['function f({ a, b } = {}) { return "BODY"; }'], 'function f({ a, b } = {})'],
  ['multiline defaults', ['function f(', '  options = { x: "{" },', ') { return "BODY"; }'], 'function f( options = { x: "{" }, )'],
  ['quoted braces', ['function f(value = "{", other = \'\\\'{\') { return "BODY"; }'], 'function f(value = "{", other = \'\\\'{\')'],
  ['bodyless multiline parameters', ['func f(', '  options: [String: Int]', ') -> Int'], 'func f( options: [String: Int] ) -> Int'],
  ['comment braces', ['function f(/* { */ value // {', ') { return "BODY"; }'], 'function f(/* { */ value // { )'],
] as const) {
  it(`fallback signature scanner ignores ${label}`, () => {
    expect(extractSignatureFromLines([...lines], 0, lines.length - 1)).toBe(expected);
  });
}

for (const [language, lines, expected] of [
  ['lua', ['function f(--[[ { ]] value) { BODY }'], 'function f(--[[ { ]] value)'],
  ['haskell', ['f ({- { -} value) { BODY }'], 'f ({- { -} value)'],
  ['sql', ['f(value -- {', ') { BODY }'], 'f(value -- { )'],
] as const) {
  it(`fallback signature scanner ignores ${language} comments`, () => {
    expect(extractSignatureFromLines([...lines], 0, lines.length - 1, 200, 0, language)).toBe(expected);
  });
}
