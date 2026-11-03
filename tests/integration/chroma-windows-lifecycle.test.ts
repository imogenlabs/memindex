import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';

const RUN_CHROMA = process.env.MEMINDEX_TEST_CHROMA === '1';
const RUN_POLLUTED = process.env.MEMINDEX_TEST_CHROMA_POLLUTED_ENV === '1';

const ROUND_TRIP_TIMEOUT_MS = 600_000;

function assertIsolatedDataDir(): void {
  const dataDir = process.env.MEMINDEX_DATA_DIR;
  if (!dataDir) {
    throw new Error(
      'MEMINDEX_DATA_DIR must be set before starting this process — refusing to run against the default data dir'
    );
  }
  fs.mkdirSync(dataDir, { recursive: true });
}

async function roundTrip(label: string): Promise<{ ids: string[]; documentId: string; rootPid: number | undefined }> {
  const { ChromaMcpManager } = await import('../../src/services/sync/ChromaMcpManager.js');
  const { getSupervisor } = await import('../../src/supervisor/index.js');
  const { forceBuiltInVectorSearchForTesting } = await import('../../src/services/sync/native-vector/backend.js');

  forceBuiltInVectorSearchForTesting(false);
  await ChromaMcpManager.reset();
  const manager = ChromaMcpManager.getInstance();
  const collection = `winlifecycle_${label}_${Date.now()}`;
  const documentId = `doc_${label}_${Date.now()}`;

  try {
    await manager.callTool('chroma_create_collection', { collection_name: collection });

    await manager.callTool('chroma_add_documents', {
      collection_name: collection,
      documents: ['memindex windows lifecycle probe document'],
      ids: [documentId],
    });

    const queryResult = await manager.callTool('chroma_query_documents', {
      collection_name: collection,
      query_texts: ['windows lifecycle probe'],
      n_results: 1,
    });

    const record = getSupervisor().getRegistry().getAll().find(r => r.id === 'chroma-mcp');

    const rawIds = (queryResult as { ids?: unknown }).ids;
    const ids = Array.isArray(rawIds) ? (rawIds.flat(2) as unknown[]).filter(
      (value): value is string => typeof value === 'string'
    ) : [];

    return { ids, documentId, rootPid: record?.pid };
  } finally {
    await ChromaMcpManager.reset();
  }
}

describe.if(RUN_CHROMA)('chroma-mcp lifecycle over the production path', () => {
  beforeAll(() => {
    assertIsolatedDataDir();
  });

  it('round-trips a document and returns it by id', async () => {
    const { ids, documentId, rootPid } = await roundTrip('plain');

    expect(ids).toContain(documentId);

    expect(rootPid).toBeGreaterThan(0);
  }, ROUND_TRIP_TIMEOUT_MS);
});

describe.if(RUN_CHROMA)('ChromaMcpManager teardown reaps the whole tree', () => {
  beforeAll(() => {
    assertIsolatedDataDir();
  });

  it('leaves no orphaned descendants after stop()', async () => {
    const { ChromaMcpManager } = await import('../../src/services/sync/ChromaMcpManager.js');
    const { getSupervisor } = await import('../../src/supervisor/index.js');
    const { forceBuiltInVectorSearchForTesting } = await import('../../src/services/sync/native-vector/backend.js');
    const { collectDescendantPids } = await import('../../src/shared/kill-process-tree.js');
    const { snapshotDescendants, survivingProcesses, describeProcesses } = await import(
      './helpers/process-tree.js'
    );

    forceBuiltInVectorSearchForTesting(false);
    await ChromaMcpManager.reset();
    const manager = ChromaMcpManager.getInstance();
    const collection = `teardown_${Date.now()}`;

    let snapshot: ReturnType<typeof snapshotDescendants> = [];
    try {
      await manager.callTool('chroma_create_collection', { collection_name: collection });

      const record = getSupervisor().getRegistry().getAll().find(r => r.id === 'chroma-mcp');
      expect(record?.pid).toBeGreaterThan(0);
      const rootPid = record!.pid;

      const productionView = await collectDescendantPids(rootPid);
      expect(productionView.length).toBeGreaterThan(0);

      snapshot = snapshotDescendants(rootPid);
      expect(snapshot.length).toBeGreaterThan(0);
    } finally {
      await ChromaMcpManager.reset();
    }

    const deadline = Date.now() + 30_000;
    let survivors = survivingProcesses(snapshot);
    while (survivors.length > 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500));
      survivors = survivingProcesses(snapshot);
    }

    expect(
      survivors.length === 0,
      `chroma-mcp descendants survived manager teardown: ${describeProcesses(survivors)}`
    ).toBe(true);
  }, ROUND_TRIP_TIMEOUT_MS);
});

describe.if(RUN_CHROMA && RUN_POLLUTED)('chroma-mcp with a hostile ambient Python env (#3552)', () => {
  const saved = new Map<string, string | undefined>();

  beforeAll(() => {
    assertIsolatedDataDir();

    const pollution: Record<string, string> = {
      VIRTUAL_ENV: path.join(os.tmpdir(), 'memindex-fake-venv'),
      PYTHONHOME: path.join(os.tmpdir(), 'memindex-fake-pythonhome'),
      PYTHONPATH: path.join(os.tmpdir(), 'memindex-fake-sitepackages'),
      CONDA_PREFIX: path.join(os.tmpdir(), 'memindex-fake-conda'),
      CONDA_DEFAULT_ENV: 'memindex-fake-env',
    };
    for (const [key, value] of Object.entries(pollution)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
  });

  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('still round-trips a document with a foreign interpreter in the env', async () => {
    const { ids, documentId } = await roundTrip('polluted');

    expect(ids).toContain(documentId);
  }, ROUND_TRIP_TIMEOUT_MS);
});
