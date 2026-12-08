import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

for (const [path, source, owner, names] of [
  ['values.rb', 'class Values\n def []=(key, value)\n  @items[key] = value\n end\n def Capital\n  true\n end\nend', 'Values', ['[]=', 'Capital']],
  ['values.swift', 'struct Values {\n static func +(lhs: Values, rhs: Values) -> Values { return lhs }\n}', 'Values', ['+']],
  ['values.scala', 'class Values {\n def ++(other: Values): Values = other\n}', 'Values', ['++']],
] as const) {
  test(`retains special method identities in ${path}`, () => {
    const file = parseFile(source, path);
    const children = file.symbols.find(symbol => symbol.name === owner)?.children ?? [];
    expect(children.map(symbol => symbol.name)).toEqual([...names]);
    expect(unfoldSymbol(source, path, `${owner}${path.endsWith('.rb') ? '#' : '.'}${names[0]}`)).toContain(names[0]);
  }, 120000);
}
