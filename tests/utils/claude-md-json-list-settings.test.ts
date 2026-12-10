import { afterAll, afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';

import * as realWorkerUtils from '../../src/shared/worker-utils.js';
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

const requestedApiPaths: string[] = [];
mock.module('../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  workerHttpRequest: async (apiPath: string) => {
    requestedApiPaths.push(apiPath);
    return new Response(JSON.stringify({ content: [{ type: 'text', text: '' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  },
}));

const { updateFolderClaudeMdFiles } = await import('../../src/utils/claude-md-utils.js');

const dirs: string[] = [];

afterEach(() => {
  mock.restore();
  requestedApiPaths.length = 0;
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

afterAll(() => {
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

describe('updateFolderClaudeMdFiles reads JSON-array folder list settings', () => {
  it('honors MEMINDEX_FOLDER_MD_EXCLUDE when saved as a JSON array instead of a string', async () => {
    const root = mkdtempSync(join(tmpdir(), 'folder-md-list-'));
    dirs.push(root);
    const excludedDir = join(root, 'vendor');
    mkdirSync(excludedDir, { recursive: true });
    const file = join(excludedDir, 'lib.ts');
    writeFileSync(file, 'export const v = 1;\n');

    spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
      ...SettingsDefaultsManager.getAllDefaults(),
      MEMINDEX_FOLDER_MD_EXCLUDE: [excludedDir] as unknown as string,
    });

    await updateFolderClaudeMdFiles([file], 'test-proj', root);

    expect(requestedApiPaths).toHaveLength(0);
  });
});
