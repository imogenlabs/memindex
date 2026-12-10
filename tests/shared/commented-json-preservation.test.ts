import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseCommentedJson, writeCommentedJsonFileAtomic } from '../../src/shared/commented-json.js';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const raw of [
  '{"hooks":{}, /* keep model */ "model":"user"}',
  '{"model":"user" /* keep model */, "hooks":{}}',
]) test('deleting managed properties preserves comments beside surviving user settings: ' + raw, () => {
  const root = mkdtempSync(join(tmpdir(), 'json-comment-delete-'));
  try {
    const file = join(root, 'settings.json'); writeFileSync(file, raw);
    writeCommentedJsonFileAtomic(file, { model: 'user' });
    const after = readFileSync(file, 'utf8');
    expect(after).toContain('/* keep model */');
    expect(parseCommentedJson(after)).toEqual({ model: 'user' });
  } finally { removeTree(root, tmpdir()); }
});
