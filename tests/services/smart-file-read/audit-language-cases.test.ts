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
