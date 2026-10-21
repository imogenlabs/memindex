import { test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { resolveTreeSitterBinPath } from '../../../src/services/smart-file-read/parser.js';

let available = false;
try {
  execFileSync(resolveTreeSitterBinPath(), ['--version'], { stdio: 'ignore', timeout: 10000 });
  available = true;
} catch {
  if (process.env.CI) throw new Error('CI requires a runnable tree-sitter binary for native smart-read regressions.');
}
export const nativeTest = available ? test : test.skip;
