import { existsSync, readFileSync } from 'fs';
import { applyEdits, findNodeAtLocation, modify, parse, parseTree, type JSONPath, type ParseError } from 'jsonc-parser';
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
  const edit = (before: any, after: any, path: JSONPath): void => {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (Array.isArray(before) && Array.isArray(after)) {
      for (let index = before.length - 1; index >= after.length; index--) {
        // jsonc-parser's last-array-item deletion leaves a character behind
        // in compact JSON. Remove the node and its comma using parsed offsets.
        const parent = findNodeAtLocation(parseTree(text)!, path)!;
        const node = parent.children![index];
        const previous = parent.children![index - 1];
        const start = previous ? previous.offset + previous.length : node.offset;
        text = text.slice(0, start) + text.slice(node.offset + node.length);
      }
      for (let index = 0; index < after.length; index++) edit(before[index], after[index], [...path, index]);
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
