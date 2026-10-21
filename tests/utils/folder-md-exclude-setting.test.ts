import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import { updateFolderClaudeMdFiles } from '../../src/utils/claude-md-utils.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeTree(root, tmpdir());
});

describe('MEMINDEX_FOLDER_MD_EXCLUDE reaches folder context writing', () => {
  it('writes folder context by default and preserves excluded folders and descendants under an override', async () => {
    // Not under the checkout: CI's path repeats a folder name, which the writer refuses.
    const root = mkdtempSync(path.join(tmpdir(), 'memindex-folder-md-'));
    roots.push(root);
    // The source guard treats a nested checkout as a separate user project.
    mkdirSync(path.join(root, '.git'));
    const excluded = path.join(root, 'private');
    const child = path.join(excluded, 'child');
    const sibling = path.join(root, 'private-sibling');
    for (const folder of [excluded, child, sibling]) mkdirSync(folder, { recursive: true });
    const settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
    const requestSpy = spyOn(workerUtils, 'workerHttpRequest').mockImplementation(async () => Response.json({
      content: [{ text: '| #123 | 4:30 PM | 🔵 | Useful folder activity | ~100 |' }],
    }));
    try {
      settingsSpy.mockReturnValue(SettingsDefaultsManager.getAllDefaults());
      await updateFolderClaudeMdFiles([path.join(excluded, 'a.ts')], 'test', 38777, root);
      expect(readFileSync(path.join(excluded, 'CLAUDE.md'), 'utf8')).toContain('Useful folder activity');
      writeFileSync(path.join(excluded, 'CLAUDE.md'), 'User content to preserve');
      settingsSpy.mockReturnValue({
        ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_FOLDER_MD_EXCLUDE: JSON.stringify([excluded]),
      });
      await updateFolderClaudeMdFiles([
        path.join(excluded, 'a.ts'), path.join(child, 'b.ts'), path.join(sibling, 'c.ts'),
      ], 'test', 38777, root);
      expect(readFileSync(path.join(excluded, 'CLAUDE.md'), 'utf8')).toBe('User content to preserve');
      expect(existsSync(path.join(child, 'CLAUDE.md'))).toBe(false);
      expect(readFileSync(path.join(sibling, 'CLAUDE.md'), 'utf8')).toContain('Useful folder activity');
    } finally {
      settingsSpy.mockRestore();
      requestSpy.mockRestore();
    }
  });
});
