import http from 'http';
import fs from 'fs';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { forceBuiltInVectorSearchForTesting } from '../../../src/services/sync/native-vector/backend.js';
import { getSupervisor } from '../../../src/supervisor/index.js';
import { captureProcessStartToken } from '../../../src/supervisor/process-registry.js';
import { getWorkerPort, getWorkerHost } from '../../../src/shared/worker-utils.js';
import { paths } from '../../../src/shared/paths.js';

const STALE_VERSION = '0.0.1-stale-fixture';

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function main(): Promise<void> {
  const port = getWorkerPort();
  const host = getWorkerHost();

  forceBuiltInVectorSearchForTesting(false);
  const manager = ChromaMcpManager.getInstance();
  const collection = `recycle_fixture_${Date.now()}`;
  await manager.callTool('chroma_create_collection', { collection_name: collection });
  await manager.callTool('chroma_add_documents', {
    collection_name: collection,
    documents: ['stale worker fixture document'],
    ids: [`fixture_${Date.now()}`],
  });

  const chromaRecord = getSupervisor().getRegistry().getAll().find(r => r.id === 'chroma-mcp');
  if (!chromaRecord?.pid) {
    emit({ event: 'error', message: 'chroma-mcp did not register a pid with the supervisor' });
    process.exit(1);
  }

  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/health')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: STALE_VERSION, pid: process.pid }));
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

  fs.mkdirSync(paths.dataDir(), { recursive: true });
  fs.writeFileSync(
    paths.workerPid(),
    JSON.stringify({
      pid: process.pid,
      port,
      startedAt: new Date().toISOString(),
      startToken: captureProcessStartToken(process.pid) ?? undefined,
    }),
    'utf-8'
  );

  emit({ event: 'ready', pid: process.pid, port, chromaRootPid: chromaRecord.pid });

  setInterval(() => {}, 1 << 30);
}

main().catch((error: unknown) => {
  emit({ event: 'error', message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
