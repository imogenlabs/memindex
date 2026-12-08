import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MemoryRoutes } from '../../../../src/services/worker/http/routes/MemoryRoutes.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

async function save(body: Record<string, unknown>) {
  const saved: any[] = [];
  let handlers: any[] = [];
  const store = {
    getOrCreateManualSession: () => 'manual-test',
    storeObservation: (...args: any[]) => { saved.push(args); return { id: 1, createdAtEpoch: 1 }; },
  };
  new MemoryRoutes({
    getSessionStore: () => store, getChromaSync: () => null, getCloudSync: () => null,
  } as any, 'default-project').setupRoutes({
    post: (_path: string, ...callbacks: any[]) => { handlers = callbacks; },
  } as any);
  const response = await new Promise<any>((resolve, reject) => {
    const req = { body, path: '/api/memory/save' };
    const res: any = { json: resolve, status: () => res };
    try { handlers[0](req, res, () => handlers[1](req, res)); }
    catch (error) { reject(error); }
  });
  return { response, saved };
}

describe('manual memory absolute project paths', () => {
  it('normalizes a checkout path, preserves a metadata label and checks exclusions without cwd', async () => {
    const root = mkdtempSync(join(tmpdir(), 'explicit-project-'));
    const checkout = join(root, 'project-name');
    mkdirSync(checkout);
    expect(spawnSync('git', ['init', '--quiet', checkout]).status).toBe(0);
    writeFileSync(join(checkout, '.memindex-project'), '');
    const prior = process.env.MEMINDEX_EXCLUDED_PROJECTS;
    try {
      const { response, saved } = await save({ text: 'a note', project: checkout, metadata: { project: 'my-label' } });
      expect(response.project).toBe('project-name');
      expect(saved[0][1]).toBe('project-name');
      expect(JSON.parse(saved[0][2].metadata).project).toBe('my-label');
      process.env.MEMINDEX_EXCLUDED_PROJECTS = 'project-name';
      const refused = await save({ text: 'private note', project: checkout });
      expect(refused.response).toMatchObject({ success: false, skipped: true, reason: 'project_excluded' });
      expect(refused.saved).toHaveLength(0);
    } finally {
      if (prior === undefined) delete process.env.MEMINDEX_EXCLUDED_PROJECTS;
      else process.env.MEMINDEX_EXCLUDED_PROJECTS = prior;
      removeTree(root, tmpdir());
    }
  });

  it('normalizes Windows metadata paths and preserves explicit project labels', async () => {
    const normalized = await save({ text: 'a note', metadata: { project: 'C:\\work\\project-name' } });
    expect(normalized.response.project).toBe('project-name');
    expect(JSON.parse(normalized.saved[0][2].metadata).project).toBe('project-name');
    const explicit = await save({ text: 'a note', project: 'org/repo' });
    expect(explicit.response.project).toBe('org/repo');
  });
});

it('checks normalized POSIX and Windows paths before saving', async () => {
  const prior = process.env.MEMINDEX_EXCLUDED_PROJECTS;
  try {
    for (const [pattern, project] of [
      ['/home/u/private/**', '/home/u/public/../private/repo'],
      ['C:/work/private/**', 'C:\\work\\public\\..\\private\\repo'],
    ]) {
      process.env.MEMINDEX_EXCLUDED_PROJECTS = pattern;
      const result = await save({ text: 'private note', project });
      expect(result.response).toMatchObject({ skipped: true, reason: 'project_excluded' });
      expect(result.saved).toHaveLength(0);
    }
  } finally {
    if (prior === undefined) delete process.env.MEMINDEX_EXCLUDED_PROJECTS;
    else process.env.MEMINDEX_EXCLUDED_PROJECTS = prior;
  }
});
it('normalizes Windows dot components in metadata paths', async () => {
  for (const project of ['C:\\work\\project-name\\.', 'C:\\work\\other\\..\\project-name\\.']) {
    const result = await save({ text: 'a note', metadata: { project } });
    expect(result.response.project).toBe('project-name');
    expect(JSON.parse(result.saved[0][2].metadata).project).toBe('project-name');
  }
});
