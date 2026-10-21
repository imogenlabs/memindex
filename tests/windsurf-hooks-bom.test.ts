import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseJsonWithBom } from '../src/shared/atomic-json.js';

const SOURCE = readFileSync(
  join(import.meta.dir, '../src/services/integrations/WindsurfHooksInstaller.ts'),
  'utf8',
);

describe("WindsurfHooksInstaller reads Windsurf's hooks.json", () => {
  it('never parses that file with a BOM-blind JSON.parse', () => {
    expect(SOURCE).not.toMatch(/JSON\.parse\(\s*readFileSync\(\s*WINDSURF_HOOKS_JSON_PATH/);
  });

  it('uses the shared BOM-tolerant reader for each of the three reads', () => {
    const uses = SOURCE.match(
      /parseJsonWithBom[^(]*\(\s*readFileSync\(\s*WINDSURF_HOOKS_JSON_PATH/g,
    );
    expect(uses?.length).toBe(3);
  });

  it('that reader accepts what JSON.parse rejects', () => {
    const bommed = '\uFEFF' + JSON.stringify({ hooks: { afterFileEdit: [] } });
    expect(() => JSON.parse(bommed)).toThrow();
    expect(parseJsonWithBom<{ hooks: Record<string, unknown> }>(bommed).hooks).toBeDefined();
  });
});
