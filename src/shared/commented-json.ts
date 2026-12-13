import { existsSync, readFileSync } from 'fs';
// The ESM build: bundling the package's default UMD build left run-time require('./impl/format')
// calls that crash the ESM command-line bundle (npx memindex 1.8.4).
import { applyEdits, createScanner, findNodeAtLocation, modify, parse, parseTree, type JSONPath, type ParseError } from 'jsonc-parser/lib/esm/main.js';
import { stripUtf8Bom, writeFileAtomic } from './atomic-json.js';

/** JSON with comments, with strict syntax checks rather than parser recovery. */
export function parseCommentedJson(raw: string): unknown {
  const errors: ParseError[] = [];
  const value = parse(stripUtf8Bom(raw), errors);
  if (errors.length) throw new SyntaxError('Invalid JSON configuration');
  return value;
}

/** Edit changed values only, preserving comments and formatting around user settings. */
export function writeCommentedJsonFileAtomic(file: string, value: unknown): void {
  let text = existsSync(file) ? stripUtf8Bom(readFileSync(file, 'utf8')) : '{}\n';
  const previous = parseCommentedJson(text);
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const remove = (path: JSONPath): void => {
    const parent = findNodeAtLocation(parseTree(text)!, path.slice(0, -1))!;
    const key = path.at(-1)!;
    const index = typeof key === 'number' ? key : parent.children!.findIndex(node => node.children![0].value === key);
    const node = parent.children![index];
    let start = node.offset, end = node.offset + node.length;
    // Remove only the value and its comma, leaving neighboring comments intact.
    // jsonc-parser's stock array deletion also corrupts compact last-item removal.
    const scanner = createScanner(text, true);
    if (index < parent.children!.length - 1) {
      scanner.setPosition(end); scanner.scan(); end = scanner.getTokenOffset() + scanner.getTokenLength();
    } else if (index > 0) {
      const before = parent.children![index - 1];
      scanner.setPosition(before.offset + before.length); scanner.scan(); start = scanner.getTokenOffset();
    }
    text = text.slice(0, start) + text.slice(end);
  };
  const edit = (before: any, after: any, path: JSONPath): void => {
    if (equal(before, after)) return;
    if (after === undefined) { remove(path); return; }
    if (Array.isArray(before) && Array.isArray(after)) {
      const current = [...before];
      for (let index = 0; index < after.length; index++) {
        const match = current.findIndex((item, position) => position >= index && equal(item, after[index]));
        if (match >= index) {
          for (let drop = match - 1; drop >= index; drop--) {
            remove([...path, drop]); current.splice(drop, 1);
          }
        } else if (index < current.length && after.slice(index + 1).some(item => equal(item, current[index]))) {
          text = applyEdits(text, modify(text, [...path, index], after[index], { isArrayInsertion: true }));
          current.splice(index, 0, after[index]);
        } else {
          edit(current[index], after[index], [...path, index]); current[index] = after[index];
        }
      }
      for (let index = current.length - 1; index >= after.length; index--) remove([...path, index]);
    } else if (before && after && typeof before === 'object' && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) edit(before[key], after[key], [...path, key]);
    } else {
      text = applyEdits(text, modify(text, path, after, {}));
    }
  };
  edit(previous, value, []);
  parseCommentedJson(text);
  writeFileAtomic(file, text);
}
