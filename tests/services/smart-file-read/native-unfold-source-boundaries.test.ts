import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('unfold preserves an export and stops before a neighboring declaration on the same line', () => {
  const code = 'export function first() { return 1; } function second() { return 2; }';
  expect(unfoldSymbol(code, 'functions.js', 'first')?.split('\n').slice(1).join('\n'))
    .toBe('export function first() { return 1; }');
});
test('unfold retains a C++ template and its terminating semicolon', () => {
  const code = 'template <typename T>\nstruct Box {\n T value;\n};\nstruct Other {};';
  expect(unfoldSymbol(code, 'box.cpp', 'Box')?.split('\n').slice(1).join('\n'))
    .toBe('template <typename T>\nstruct Box {\n T value;\n};');
});
test('unfold keeps Rust attributes with their own declaration', () => {
  const code = '#[inline]\nfn first() { }\n#[cold]\nfn second() { }';
  const text = unfoldSymbol(code, 'functions.rs', 'first');
  expect(text).toContain('#[inline]\nfn first() { }');
  expect(text).not.toContain('#[cold]');
});
