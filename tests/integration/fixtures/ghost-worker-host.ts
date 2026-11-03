import http from 'http';
import fs from 'fs';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { forceBuiltInVectorSearchForTesting } from '../../../src/services/sync/native-vector/backend.js';
import { getSupervisor } from '../../../src/supervisor/index.js';
import { getWorkerPort, getWorkerHost } from '../../../src/shared/worker-utils.js';
import { paths } from '../../../src/shared/paths.js';
import { captureProcessStartToken } from '../../../src/shared/process-identity.js';

const EVENTS_FILE = process.argv[2] ?? null;

function emit(payload: Record<string, unknown>): void {
  const line = `${JSON.stringify(payload)}\n`;
  process.stdout.write(line);
  if (EVENTS_FILE) {
    try {
      fs.appendFileSync(EVENTS_FILE, line, 'utf-8');
    } catch {
    }
  }
}

async function main(): Promise<void> {
  const startToken = captureProcessStartToken(process.pid);
  if (!startToken) throw new Error('fixture start token unavailable');
  emit({ event: 'spawned', pid: process.pid, startToken });

  const port = getWorkerPort();
  const host = getWorkerHost();

  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/health')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: '0.0.1-ghost-fixture', pid: process.pid }));
      return;
    }
    if (req.url?.startsWith('/api/readiness')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ready: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const startedAt = Date.now();
  const progress = (stage: string): void =>
    emit({ event: 'progress', stage, elapsedMs: Date.now() - startedAt, port });

  progress('port-bound');

  forceBuiltInVectorSearchForTesting(false);
  const manager = ChromaMcpManager.getInstance();
  const collection = `ghost_fixture_${Date.now()}`;
  progress('create-collection-start');
  await manager.callTool('chroma_create_collection', { collection_name: collection });
  progress('create-collection-done');
  await manager.callTool('chroma_add_documents', {
    collection_name: collection,
    documents: ['ghost fixture document'],
    ids: [`fixture_${Date.now()}`],
  });
  progress('add-documents-done');

  const chromaRecord = getSupervisor().getRegistry().getAll().find(r => r.id === 'chroma-mcp');
  if (!chromaRecord?.pid) {
    emit({ event: 'error', message: 'chroma-mcp did not register a pid with the supervisor' });
    process.exit(1);
  }

  fs.mkdirSync(paths.dataDir(), { recursive: true });
  fs.writeFileSync(
    paths.workerPid(),
    JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString() }),
    'utf-8'
  );

  emit({ event: 'ready', pid: process.pid, startToken, port, chromaRootPid: chromaRecord.pid });

  setInterval(() => {}, 1 << 30);
}

main().catch((error: unknown) => {
  emit({ event: 'error', message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
