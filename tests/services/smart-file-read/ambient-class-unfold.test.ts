import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('unfolding an ambient class preserves declare and its enclosing export', () => {
  for (const source of ['export declare class Foo {}', 'declare class Foo {}', 'export class Foo {}']) {
    const text = unfoldSymbol(`${source} class Other {}`, 'types.ts', 'Foo');
    expect(text?.split('\n').slice(1).join('\n')).toBe(source);
  }
}, 120000);
