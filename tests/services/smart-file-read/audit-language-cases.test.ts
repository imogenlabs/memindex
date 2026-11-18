import { expect, test } from 'bun:test';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('getter and setter declarations have distinct kinds and unfold identities', () => {
  const source = 'class Value {\n get value() { return this._value; }\n set value(next) { this._value = next; }\n}';
  const children = parseFile(source, 'value.ts').symbols[0].children!;
  expect(children.map(symbol => [symbol.name, symbol.kind])).toEqual([['get value', 'getter'], ['set value', 'setter']]);
  expect(unfoldSymbol(source, 'value.ts', 'Value.set value')).toContain('this._value = next;');
}, 120000);

test('indented Markdown headings preserve levels when unfolded', () => {
  const source = '# Parent\nparent\n  ## Child\nchild\n# Next\nnext';
  const file = parseFile(source, 'headings.md');
  expect(file.symbols.find(symbol => symbol.name === 'Child')?.signature).toBe('## Child');
  expect(unfoldSymbol(source, 'headings.md', 'Parent')).toContain('child');
  expect(unfoldSymbol(source, 'headings.md', 'Parent')).not.toContain('next');
}, 120000);

test('Python docstrings retain multiline text', () => {
  const source = 'def example():\n    """First line.\n\n    Second line.\n    """\n    return 1';
  expect(parseFile(source, 'example.py').symbols[0].jsdoc).toContain('Second line.');
}, 120000);

test('Java annotations preserve the method signature', () => {
  const source = 'class Value {\n @Override\n public String toString() { return "value"; }\n}';
  const method = parseFile(source, 'Value.java').symbols[0].children![0];
  expect(method.signature).toContain('toString()');
}, 120000);

test('Java array-valued annotations cannot hide the method signature', () => {
  const source = 'class Value {\n @SuppressWarnings({"unchecked", "rawtypes"})\n public String toString() { return "value"; }\n}';
  const method = parseFile(source, 'Value.java').symbols[0].children![0];
  expect(method.signature).toContain('public String toString()');
  expect(unfoldSymbol(source, 'Value.java', 'Value.toString')).toContain('@SuppressWarnings');
}, 120000);

test('Swift and Scala bodyless declarations remain visible', () => {
  expect(parseFile('protocol Value {\n func value() -> Int\n}', 'Value.swift').symbols[0].children?.map(symbol => symbol.name)).toContain('value');
  expect(parseFile('trait Value {\n def value: Int\n}', 'Value.scala').symbols[0].children?.map(symbol => symbol.name)).toContain('value');
}, 120000);

test('export labels retain declaration modifiers', () => {
  const symbol = parseFile('export default class Value {}', 'value.ts').symbols[0];
  expect(symbol.exported).toBe(true);
  expect(symbol.signature).toContain('export default class Value');
}, 120000);

test('Java annotation declarations and their members remain visible', () => {
  const source = 'public @interface Route {\n String path() default "/";\n}';
  const declaration = parseFile(source, 'Route.java').symbols[0];
  expect(declaration.name).toBe('Route');
  expect(declaration.children?.map(symbol => symbol.name)).toContain('path');
  expect(unfoldSymbol(source, 'Route.java', 'Route.path')).toContain('String path()');
}, 120000);

for (const extension of ['js', 'ts', 'tsx']) {
  test(`anonymous default export expressions remain unfoldable in ${extension}`, () => {
    for (const expression of ['() => { return 1; }', 'function () { return 2; }', 'class { method() { return 3; } }', '42']) {
      const source = `export default ${expression};\nfunction after() { return 99; }`;
      const file = parseFile(source, `entry.${extension}`);
      const entry = file.symbols.find(symbol => symbol.name === 'default');
      expect(entry?.exported).toBe(true);
      expect(unfoldSymbol(source, `entry.${extension}`, 'default')).toContain(`export default ${expression}`);
      expect(unfoldSymbol(source, `entry.${extension}`, 'default')).not.toContain('return 99');
    }
  }, 120000);
}

const signatureCases = [
  ['javascript', 'signature.js', 'function f({ a, b } = {}) { return "BODY"; }', 'f', 'function f({ a, b } = {})'],
  ['typescript', 'signature.ts', 'function f({ x }: { x: number }): { value: number } { return { value: x }; }', 'f', 'function f({ x }: { x: number }): { value: number }'],
  ['tsx', 'signature.tsx', 'class View { render({ x }: Props): JSX.Element { return <span>BODY</span>; } }', 'render', 'render({ x }: Props): JSX.Element'],
  ['python', 'signature.py', 'def f(options={"x": 1}): return "BODY"', 'f', 'def f(options={"x": 1})'],
  ['go', 'signature.go', 'package sample\nfunc f(options struct { X int }) int { return 42 }', 'f', 'func f(options struct { X int }) int'],
  ['rust', 'signature.rs', 'fn f(Point { x, y }: Point) -> i32 { x + y }', 'f', 'fn f(Point { x, y }: Point) -> i32'],
  ['ruby', 'signature.rb', 'def f(options = {x: 1}); "BODY"; end', 'f', 'def f(options = {x: 1})'],
  ['java', 'Signature.java', 'class Signature { void f(@Names({"a", "b"}) String value) { System.out.println("BODY"); } }', 'f', 'void f(@Names({"a", "b"}) String value)'],
  ['c', 'signature.c', 'int f(struct { int x; } options) { return 42; }', 'f', 'int f(struct { int x; } options)'],
  ['cpp', 'signature.cpp', 'int f(Options options = Options{1, 2}) { return 42; }', 'f', 'int f(Options options = Options{1, 2})'],
  ['kotlin', 'Signature.kt', 'fun f(options: () -> Int = { 1 }): Int { return 42 }', 'f', 'fun f(options: () -> Int = { 1 }): Int'],
  ['swift', 'Signature.swift', 'func f(options: () -> Int = { 1 }) -> Int { return 42 }', 'f', 'func f(options: () -> Int = { 1 }) -> Int'],
  ['php', 'signature.php', '<?php function f($options = ["x" => "{"]) { return "BODY"; }', 'f', 'function f($options = ["x" => "{"])'],
  ['lua', 'signature.lua', 'function f(options) local value = {x = 1}; return "BODY" end', 'f', 'function f(options)'],
  ['scala', 'Signature.scala', 'def f(options: () => Int = () => { 1 }): Int = { 42 }', 'f', 'def f(options: () => Int = () => { 1 }): Int ='],
  ['bash', 'signature.sh', 'function f() { local options="{x}"; echo BODY; }', 'f', 'function f()'],
  ['haskell', 'Signature.hs', 'f Point { x = x, y = y } = "BODY"', 'f', 'f Point { x = x, y = y }'],
  ['zig', 'signature.zig', 'fn f(options: struct { x: i32 }) i32 { return 42; }', 'f', 'fn f(options: struct { x: i32 }) i32'],
  ['css', 'signature.css', '[data-options="{x}"] { color: red; }', '[data-options="{x}"]', '[data-options="{x}"]'],
  ['scss', 'signature.scss', '@mixin f($options: (x: "{")) { color: red; }', 'f', '@mixin f($options: (x: "{"))'],
  ['toml', 'signature.toml', '["options{x}"]\nvalue = { x = 1 }', '"options{x}"', '["options{x}"]'],
  ['yaml', 'signature.yaml', '"options{x}": { value: BODY }', '"options{x}"', '"options{x}"'],
  ['sql', 'signature.sql', 'CREATE FUNCTION f(options text DEFAULT \'{"x": 1}\') RETURNS text RETURN \'BODY\';', 'f', 'CREATE FUNCTION f(options text DEFAULT \'{"x": 1}\') RETURNS text'],
  ['markdown', 'signature.md', '# Options { x, y }\nBODY', 'Options { x, y }', '# Options { x, y }'],
] as const;

function findSignature(symbols: ReturnType<typeof parseFile>['symbols'], name: string): string | undefined {
  for (const symbol of symbols) {
    if (symbol.name === name) return symbol.signature;
    const nested = findSignature(symbol.children ?? [], name);
    if (nested !== undefined) return nested;
  }
}

for (const [language, filename, source, name, signature] of signatureCases) {
  test(`${language} signatures retain parameter equivalents and stop before the body`, () => {
    expect(findSignature(parseFile(source, filename).symbols, name)).toBe(signature);
  }, 120000);
}

for (const [label, source, signature] of [
  ['multiline destructuring', 'function f(\n { a, b } = {}\n) {\n return "BODY";\n}', 'function f( { a, b } = {} )'],
  ['arrow default', 'const f = ({ x } = {}) => { return "BODY"; };', 'const f = ({ x } = {}) =>'],
  ['nested default body', 'const f = (value = () => { return 1; }) => { return "BODY"; };', 'const f = (value = () => { return 1; }) =>'],
  ['field arrow', 'class View { f = ({ x } = {}) => { return "BODY"; }; }', 'f = ({ x } = {}) =>'],
  ['expression arrow', 'const f = ({ x } = {}) => "BODY";', 'const f = ({ x } = {}) =>'],
  ['anonymous export', 'export default function ({ x } = {}) { return "BODY"; }', 'export default function ({ x } = {})'],
  ['Unicode prefix', 'const café = 1; function f({ x } = {}) { return "BODY"; }', 'function f({ x } = {})'],
] as const) {
  test(`signature boundary handles ${label}`, () => {
    const name = label === 'anonymous export' ? 'default' : 'f';
    expect(findSignature(parseFile(source, 'signature.ts').symbols, name)).toBe(signature);
  }, 120000);
}

for (const [filename, source, expected] of [
  ['signature.swift', 'protocol View {\n func f(options: [String: Int]) -> Int\n}', 'func f(options: [String: Int]) -> Int'],
  ['signature.scala', 'trait View {\n def f(options: Map[String, Int]): Int\n}', 'def f(options: Map[String, Int]): Int'],
] as const) {
  test(`bodyless signatures retain parameter types in ${filename}`, () => {
    expect(findSignature(parseFile(source, filename).symbols, 'f')).toBe(expected);
  }, 120000);
}

test('computed field names cannot supply the initializer signature boundary', () => {
  const source = 'class View { [(() => "key")()] = ({ x } = {}) => { return "BODY"; }; }';
  expect(parseFile(source, 'computed.ts').symbols[0].children?.[0].signature)
    .toBe('[(() => "key")()] = ({ x } = {}) =>');
}, 120000);

test('signature whitespace normalization preserves quoted parameter defaults', () => {
  const source = 'function f(value = "a  b", other = \'{  x  }\') { return "BODY"; }';
  expect(parseFile(source, 'quoted.ts').symbols[0].signature)
    .toBe('function f(value = "a  b", other = \'{  x  }\')');
}, 120000);
