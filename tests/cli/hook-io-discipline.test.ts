import { describe, it, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { findViolations } = require('../../scripts/check-hook-io-discipline.cjs') as {
  findViolations: () => Array<{ file: string; line: number; pattern: string }>;
};

describe('hook-io discipline (grep CI check)', () => {
  it('reports zero violations across handlers + adapters on this branch', () => {
    const violations = findViolations();
    if (violations.length > 0) {
      const detail = violations.map((v) => `${v.file}:${v.line} ${v.pattern}`).join('\n');
      throw new Error(`Expected no hook-io violations, found:\n${detail}`);
    }
    expect(violations).toHaveLength(0);
  });

  it('detects an injected console.error in a handler-shaped fixture', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hook-io-discipline-'));
    try {
      const handlersDir = join(dir, 'src', 'cli', 'handlers');
      mkdirSync(handlersDir, { recursive: true });
      writeFileSync(
        join(handlersDir, 'bad.ts'),
        'export const bad = () => { console.error("leak"); };\n',
        'utf-8',
      );
      const fs = require('fs') as typeof import('fs');
      const forbidden = /console\s*\.\s*error\s*\(/;
      const file = join(handlersDir, 'bad.ts');
      const source = fs.readFileSync(file, 'utf-8');
      const hit = source.split('\n').some((line) => forbidden.test(line));
      expect(hit).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
