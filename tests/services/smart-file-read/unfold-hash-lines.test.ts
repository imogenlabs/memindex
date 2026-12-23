import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

// The comments above a symbol unfold with it; a `#` line is a comment only in
// the languages whose comments start with it, or inside a /* ... */ block.
describe('smart unfold takes only comment `#` lines above a symbol', () => {
  test('C preprocessor lines stay out of the unfolded function', () => {
    expect(unfoldSymbol('#include <stdio.h>\n#define LIMIT 3\nint main(void) {\n  return LIMIT;\n}\n', 'main.c', 'main'))
      .toBe('// 📍 main.c L3-5\nint main(void) {\n  return LIMIT;\n}');
    expect(unfoldSymbol('#pragma once\n#include <string>\nclass Widget {};\n', 'widget.hpp', 'Widget'))
      .toBe('// 📍 widget.hpp L3-3\nclass Widget {};');
  }, 120000);

  test('a JavaScript private field stays out of the unfolded method', () => {
    expect(unfoldSymbol('class Counter {\n  #count = 0;\n  increment() { return ++this.#count; }\n}\n', 'counter.js', 'Counter.increment'))
      .toBe('// 📍 counter.js L3-3\n  increment() { return ++this.#count; }');
  }, 120000);

  test('a `#` comment still unfolds with what follows it, a shebang does not', () => {
    expect(unfoldSymbol('x = 1\n# Loads a user.\ndef load():\n    return 0\n', 'user.py', 'load'))
      .toBe('// 📍 user.py L2-4\n# Loads a user.\ndef load():\n    return 0');
    expect(unfoldSymbol('#!/usr/bin/env bash\n# Builds the site.\nbuild() {\n  echo build\n}\n', 'tools.sh', 'build'))
      .toBe('// 📍 tools.sh L2-5\n# Builds the site.\nbuild() {\n  echo build\n}');
  }, 120000);

  test('a `#` line inside a block comment unfolds with the whole block', () => {
    expect(unfoldSymbol('#include <stdio.h>\n/**\n# Adds two numbers.\n */\nint add(int a, int b) { return a + b; }\n', 'add.c', 'add'))
      .toBe('// 📍 add.c L2-5\n/**\n# Adds two numbers.\n */\nint add(int a, int b) { return a + b; }');
    expect(unfoldSymbol('#include <stdio.h>\n/**\n * Reads src/*.c files.\n#define-like prose\n */\nint read(void) { return 0; }\n', 'read.c', 'read'))
      .toBe('// 📍 read.c L2-6\n/**\n * Reads src/*.c files.\n#define-like prose\n */\nint read(void) { return 0; }');
  }, 120000);

  test('a block comment opened after code stops the unfold below that code', () => {
    const c = 'int helper(void) {\n  return 1;\n}\n\nstatic int table[] = { 1, 2 }; /* lookup table\n * used by f\n */\nint f(void) {\n  return table[0];\n}\n';
    expect(unfoldSymbol(c, 'x.c', 'f'))
      .toBe('// 📍 x.c L6-10\n * used by f\n */\nint f(void) {\n  return table[0];\n}');
    const js = 'function a() { return 1; }\nconst re = /x/; /* note\n# more\n */\nfunction b() { return 2; }\n';
    expect(unfoldSymbol(js, 'b.js', 'b'))
      .toBe('// 📍 b.js L3-5\n# more\n */\nfunction b() { return 2; }');
  }, 120000);

  test('bare glob text with `/*` inside a block comment keeps the full comment', () => {
    const c = '/**\nReads src/*.c files.\n */\nint f(void) { return 0; }\n';
    expect(unfoldSymbol(c, 'glob.c', 'f'))
      .toBe('// 📍 glob.c L1-4\n/**\nReads src/*.c files.\n */\nint f(void) { return 0; }');
  }, 120000);

  test('a code-bearing opener starting with `*` stops the unfold below that line', () => {
    const c = 'void prior(void) {}\nint\n*p; /* note\nplain prose\n */\nint f(void) { return 0; }\n';
    expect(unfoldSymbol(c, 'ptr.c', 'f'))
      .toBe('// 📍 ptr.c L4-6\nplain prose\n */\nint f(void) { return 0; }');
  }, 120000);

  test('a `/*` inside an earlier string does not hijack a later block comment', () => {
    const jsGlob = 'const glob = "src/*.c";\nfunction prior() {}\n/**\n * Docs.\n */\nfunction f() {}\n';
    expect(unfoldSymbol(jsGlob, 'glob.js', 'f'))
      .toBe('// 📍 glob.js L3-6\n/**\n * Docs.\n */\nfunction f() {}');
    const jsMarker = 'const marker = "/*";\nfunction unrelated() { return 1; }\n/**\n * Docs.\n */\nfunction target() { return 2; }\n';
    expect(unfoldSymbol(jsMarker, 'marker.js', 'target'))
      .toBe('// 📍 marker.js L3-6\n/**\n * Docs.\n */\nfunction target() { return 2; }');
  }, 120000);

  test('nested block comments in Rust keep the outer doc comment intact', () => {
    const rs = '/**\n * Outer docs.\n * /* Inner note. */\n * More docs.\n */\nfn target() {}\n';
    expect(unfoldSymbol(rs, 'target.rs', 'target'))
      .toBe('// 📍 target.rs L1-6\n/**\n * Outer docs.\n * /* Inner note. */\n * More docs.\n */\nfn target() {}');
  }, 120000);

  test('a backtick inside a JS regex literal does not hide a later doc comment', () => {
    const js = 'const tick = /`/;\n/**\n * Docs.\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'tick.js', 'target'))
      .toBe('// 📍 tick.js L2-5\n/**\n * Docs.\n */\nfunction target() {}');
  }, 120000);

  test('many consecutive multiline block comments unfold in linear time', () => {
    const count = 2000;
    const js = '/*\n */\n'.repeat(count) + 'function target() {}\n';
    const start = performance.now();
    const result = unfoldSymbol(js, 'many.js', 'target');
    const elapsedMs = performance.now() - start;
    expect(result).toStartWith(`// 📍 many.js L1-${count * 2 + 1}\n`);
    expect(elapsedMs).toBeLessThan(1000);
  }, 120000);

  test('a trailing block comment after a closer preserves the outer doc comment opener', () => {
    const js = '/**\n * Outer docs.\n */ /* trailing note */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'chain.js', 'target'))
      .toBe('// 📍 chain.js L1-4\n/**\n * Outer docs.\n */ /* trailing note */\nfunction target() {}');
  }, 120000);

  test('a Rust character literal backtick does not hide a later doc comment', () => {
    const rs = "const MARK: char = '`';\n/**\n * Docs.\n */\nfn target<'a>(s: &'a str) -> &'a str { s }\n";
    expect(unfoldSymbol(rs, 'mark.rs', 'target'))
      .toBe("// 📍 mark.rs L2-5\n/**\n * Docs.\n */\nfn target<'a>(s: &'a str) -> &'a str { s }");
  }, 120000);

  test('many divisions on one line do not cause quadratic prefix rescanning', () => {
    const js = `${'a / 1; '.repeat(12000)}\n/**\n * Docs.\n */\nfunction target() {}\n`;
    const start = performance.now();
    const result = unfoldSymbol(js, 'divs.js', 'target');
    const elapsedMs = performance.now() - start;
    expect(result).toBe('// 📍 divs.js L2-5\n/**\n * Docs.\n */\nfunction target() {}');
    expect(elapsedMs).toBeLessThan(500);
  }, 120000);

  test('postfix increment and identifier or property named of do not trigger regex scanning', () => {
    const postfix = 'const ratio = n++ / 2; /*\n * Docs.\n */\nfunction target() {}\n';
    expect(unfoldSymbol(postfix, 'postfix.js', 'target'))
      .toBe('// 📍 postfix.js L2-4\n * Docs.\n */\nfunction target() {}');
    const identOf = 'const ratio = of / 2; /*\n * Docs.\n */\nfunction target() {}\n';
    expect(unfoldSymbol(identOf, 'ident-of.js', 'target'))
      .toBe('// 📍 ident-of.js L2-4\n * Docs.\n */\nfunction target() {}');
    const propOf = 'const ratio = obj.of / 2; /*\n * Docs.\n */\nfunction target() {}\n';
    expect(unfoldSymbol(propOf, 'prop-of.js', 'target'))
      .toBe('// 📍 prop-of.js L2-4\n * Docs.\n */\nfunction target() {}');
  }, 120000);

  test('a regex literal after a control statement closing paren does not hide a later doc comment', () => {
    const js = 'if (enabled) /`/.test(input);\n/**\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'ctrl.js', 'target'))
      .toBe('// 📍 ctrl.js L2-5\n/**\nBare prose\n */\nfunction target() {}');
  }, 120000);

  test('for-of loops with a binding named of still recognize a regex literal iterable', () => {
    const js = 'for (const of of /`/.source) {}\n/**\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'for-of.js', 'target'))
      .toBe('// 📍 for-of.js L2-5\n/**\nBare prose\n */\nfunction target() {}');
    const bare = 'for (of of /`/.source) {}\n/**\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(bare, 'bare-for-of.js', 'target'))
      .toBe('// 📍 bare-for-of.js L2-5\n/**\nBare prose\n */\nfunction target() {}');
  }, 120000);

  test('for-of loops with a binding named let still recognize a regex literal iterable', () => {
    const js = 'for (var let of /`/.source) {}\n/**\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'var-let-for-of.js', 'target'))
      .toBe('// 📍 var-let-for-of.js L2-5\n/**\nBare prose\n */\nfunction target() {}');
  }, 120000);

  test('semicolons inside nested braces in a for-of header do not clear the for-header marker', () => {
    const js = 'for (const {x = function() { return 0; }} of /`/.source) {}\n/**\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'nested-brace-for-of.js', 'target'))
      .toBe('// 📍 nested-brace-for-of.js L2-5\n/**\nBare prose\n */\nfunction target() {}');
  }, 120000);

  test('member-access dot across a newline does not treat a property named if as a control keyword', () => {
    const js = 'const ratio = obj.\n  if(enabled) / 2; /*\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'multiline-dot-if.js', 'target'))
      .toBe('// 📍 multiline-dot-if.js L3-5\nBare prose\n */\nfunction target() {}');
  }, 120000);

  test('ellipsis across a newline does not set member-access state before typeof regex', () => {
    const js = 'const values = [...\n  typeof /`/.source];\n/**\nBare prose\n */\nfunction target() {}\n';
    expect(unfoldSymbol(js, 'multiline-ellipsis-typeof.js', 'target'))
      .toBe('// 📍 multiline-ellipsis-typeof.js L3-6\n/**\nBare prose\n */\nfunction target() {}');
  }, 120000);

  test('nested brace body inside a for-of header does not treat type identifier of as the for-of operator', () => {
    const ts = 'type of = number;\nfor (const {x = function() { let a = 1; const ratio = a as of / 2; /*\nBare prose\n */\nfunction target() {}\n}} of values) {}\n';
    expect(unfoldSymbol(ts, 'nested-body-of.ts', 'target'))
      .toBe('// 📍 nested-body-of.ts L3-5\nBare prose\n */\nfunction target() {}');
  }, 120000);
});

for (const { language, file, symbol, source, range, body } of [
  {
    language: 'Ruby',
    file: 'inflector.rb',
    symbol: 'Inflector.camelize',
    source: 'module Inflector\n  @overrides = {}\n  @@fallback = "default"\n  # Use configured overrides.\n  def self.camelize(name)\n    @overrides.fetch(name, @@fallback)\n  end\nend',
    range: 'L4-7',
    body: '  # Use configured overrides.\n  def self.camelize(name)\n    @overrides.fetch(name, @@fallback)\n  end',
  },
  {
    language: 'CSS',
    file: 'style.css',
    symbol: '.notice',
    source: '@charset "UTF-8";\n@import "theme.css";\n.notice { color: red; }',
    range: 'L3-3',
    body: '.notice { color: red; }',
  },
  {
    language: 'PHP',
    file: 'session.php',
    symbol: 'greeting',
    source: '<?php\n@session_start();\nfunction greeting() { return "hello"; }',
    range: 'L3-3',
    body: 'function greeting() { return "hello"; }',
  },
]) {
  test(`${language} @ code stays out of the unfolded symbol range`, () => {
    expect(unfoldSymbol(source, file, symbol)).toBe(`// 📍 ${file} ${range}\n${body}`);
  }, 120000);
}

test('Ruby comments mentioning instance variables still unfold with the method', () => {
  const method = '  # @return the current value\n  def read\n    @value\n  end';
  const source = `class Settings\n${method}\nend`;
  expect(unfoldSymbol(source, 'settings.RB', 'Settings#read')).toBe(
    '// 📍 settings.RB L2-5\n' + method,
  );
}, 120000);

test('TypeScript decorators and Kotlin annotations still unfold with their declaration', () => {
  const method = '  @tracked\n  read() { return 1; }';
  expect(unfoldSymbol(`class Box {\n${method}\n}`, 'box.ts', 'Box.read')).toBe(
    '// 📍 box.ts L2-3\n' + method,
  );
  // The Kotlin grammar can leave these annotations outside the function range.
  const fn = '@OptIn(ExperimentalContracts::class)\n@JvmName("runBlockingK")\npublic fun runBlocking() {}';
  expect(unfoldSymbol(`${fn}\n\n/** Next declaration. */`, 'runner.kt', 'runBlocking')).toBe(
    '// 📍 runner.kt L1-3\n' + fn,
  );
}, 120000);
