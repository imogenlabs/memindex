import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as ts from 'typescript-api';

// SQLite 3.37 can reject RETURNING statements read with get(). Inspect the
// production call sites because the test runner ships a newer SQLite version.
function returningGetCalls(source: string): number[] {
  const tree = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const declarations = new Map<ts.Node, Map<string, ts.Expression>>();
  const isScope = (node: ts.Node): boolean => ts.isSourceFile(node) || ts.isBlock(node)
    || ts.isFunctionLike(node) || ts.isForStatement(node) || ts.isForInStatement(node)
    || ts.isForOfStatement(node);
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      let scope = node.parent;
      while (!isScope(scope)) scope = scope.parent;
      const bindings = declarations.get(scope) ?? new Map<string, ts.Expression>();
      bindings.set(node.name.text, node.initializer);
      declarations.set(scope, bindings);
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);

  const resolve = (node: ts.Expression, seen = new Set<ts.Expression>()): ts.Expression => {
    if (!ts.isIdentifier(node) || seen.has(node)) return node;
    seen.add(node);
    for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
      const initializer = declarations.get(scope)?.get(node.text);
      if (initializer) return resolve(initializer, seen);
    }
    return node;
  };
  const isReturningStatement = (expression: ts.Expression): boolean => {
    const node = resolve(expression);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
      || !['prepare', 'query'].includes(node.expression.name.text) || !node.arguments[0]) return false;
    const sql = resolve(node.arguments[0]);
    return (ts.isStringLiteralLike(sql) || ts.isTemplateExpression(sql))
      && /\bRETURNING\b/i.test(sql.getText(tree));
  };

  const lines: number[] = [];
  const inspect = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'get' && isReturningStatement(node.expression.expression)) {
      lines.push(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1);
    }
    ts.forEachChild(node, inspect);
  };
  inspect(tree);
  return lines;
}

describe('SQLite RETURNING compatibility', () => {
  it('recognizes inline, named statement and named SQL forms while allowing SELECT get', () => {
    expect(returningGetCalls([
      'db.prepare(`INSERT INTO items DEFAULT VALUES RETURNING id`).get();',
      'const insert = db.prepare(`INSERT INTO items DEFAULT VALUES RETURNING id`); insert.get();',
      'const sql = `INSERT INTO items DEFAULT VALUES RETURNING id`; db.query(sql).get();',
      'db.prepare(`SELECT id FROM items`).get();',
      'db.prepare(`INSERT INTO items DEFAULT VALUES RETURNING id`).all()[0];',
    ].join('\n'))).toEqual([1, 2, 3]);
  });

  it('keeps declarations in separate lexical scopes', () => {
    expect(returningGetCalls([
      'function write() { const stmt = db.prepare(`INSERT INTO items DEFAULT VALUES RETURNING id`); stmt.get(); }',
      'function read() { const stmt = db.prepare(`SELECT id FROM items`); stmt.get(); }',
      'const sql = `INSERT INTO items DEFAULT VALUES RETURNING id`;',
      '{ const sql = `SELECT id FROM items`; db.query(sql).get(); }',
      'db.query(sql).get();',
    ].join('\n'))).toEqual([1, 5]);
  });

  for (const path of [
    'src/services/sqlite/SessionStore.ts',
    'src/services/sqlite/tool-uses.ts',
    'src/cli/handlers/file-context-dedupe.ts',
    'src/services/sync/SyncApply.ts',
  ]) {
    it(`${path} never reads a RETURNING statement with get`, () => {
      const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
      expect(returningGetCalls(source)).toEqual([]);
    });
  }
});
