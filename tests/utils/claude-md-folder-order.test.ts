import { afterAll, afterEach, describe, expect, it, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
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
  requestedApiPaths.length = 0;
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

afterAll(() => {
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

describe('updateFolderClaudeMdFiles requests explicit date_desc order', () => {
  it('passes orderBy=date_desc to /api/search/by-file so folder refresh stays on SQLite', async () => {
    const root = mkdtempSync(join(tmpdir(), 'folder-md-order-'));
    dirs.push(root);
    const subDir = join(root, 'src');
    mkdirSync(subDir, { recursive: true });
    const file = join(subDir, 'app.ts');
    writeFileSync(file, 'export const x = 1;\n');

    await updateFolderClaudeMdFiles([file], 'test-proj', root);

    expect(requestedApiPaths).toHaveLength(1);
    const parsed = new URL(`http://127.0.0.1${requestedApiPaths[0]}`);
    expect(parsed.pathname).toBe('/api/search/by-file');
    expect(parsed.searchParams.get('isFolder')).toBe('true');
    expect(parsed.searchParams.get('orderBy')).toBe('date_desc');
  });
});
