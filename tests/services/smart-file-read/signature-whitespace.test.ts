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
