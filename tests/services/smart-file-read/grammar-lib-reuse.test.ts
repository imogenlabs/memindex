import { describe, it, expect, beforeEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataDir } from '../../../src/shared/paths.js';
import { parseFile, resolveTreeSitterBinPath, _resetGrammarLibOptOut } from '../../../src/services/smart-file-read/parser.js';

const LIB_DIR = join(resolveDataDir(), 'tree-sitter-libs');
const SOURCE = 'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n';

function treeSitterAvailable(): boolean {
  try {
    execFileSync(resolveTreeSitterBinPath(), ['--version'], { stdio: 'ignore', timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

function typescriptLib(): string {
  const entry = readdirSync(LIB_DIR).find((file) => file.startsWith('typescript.'));
  if (!entry) throw new Error(`no compiled typescript grammar in ${LIB_DIR}`);
  return join(LIB_DIR, entry);
}

describe.if(treeSitterAvailable())('compiled grammar reuse', () => {
  beforeEach(() => {
    _resetGrammarLibOptOut();
  });

  it('parses through a compiled artifact and does not rebuild it on the next call', () => {
    expect(parseFile(SOURCE, 'greeter.ts').symbols.map((s) => s.name)).toContain('greet');

    const libPath = typescriptLib();
    const builtAt = statSync(libPath).mtimeMs;

    expect(parseFile(SOURCE, 'greeter.ts').symbols.map((s) => s.name)).toContain('greet');
    expect(statSync(libPath).mtimeMs).toBe(builtAt);
  }, 120_000);

  it('rebuilds an artifact older than the grammar sources', () => {
    expect(parseFile(SOURCE, 'greeter.ts').symbols.map((s) => s.name)).toContain('greet');

    const libPath = typescriptLib();
    utimesSync(libPath, new Date(0), new Date(0));

    expect(parseFile(SOURCE, 'greeter.ts').symbols.map((s) => s.name)).toContain('greet');
    expect(statSync(libPath).mtimeMs).toBeGreaterThan(0);
  }, 120_000);
});
