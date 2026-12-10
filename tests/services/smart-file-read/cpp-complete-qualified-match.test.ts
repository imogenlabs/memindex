import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('a complete scoped C++ method outranks its partially matching owner', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cpp-qualified-match-'));
  try {
    writeFileSync(join(directory, 'parser.cpp'), 'namespace ns { struct Parser { int parse() { return 1; } }; }');
    const result = await searchCodebase(directory, 'ns::Parser::parse', { maxResults: 1 });
    expect(result.matchingSymbols.map(symbol => symbol.symbolName)).toEqual(['ns.Parser.parse']);
    const bare = await searchCodebase(directory, 'Parser', { maxResults: 1 });
    expect(bare.matchingSymbols.map(symbol => symbol.symbolName)).toEqual(['ns.Parser']);
  } finally { removeTree(directory, tmpdir()); }
}, 120000);
