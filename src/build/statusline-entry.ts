import { homedir } from 'os';
import { judgeMemoryStatus, probeReadiness, readRecentSaveFailures, renderStatusLine } from '../shared/save-status.js';
import { resolveStatusEndpoint } from '../shared/status-endpoint.js';

async function main(): Promise<void> {
  process.stdin.resume();
  const nowMs = Date.now();
  const { dataDir, host, port } = resolveStatusEndpoint(process.env, homedir());
  const probe = await probeReadiness(host, port, 500);
  process.stdout.write(renderStatusLine(judgeMemoryStatus(probe, readRecentSaveFailures(dataDir, nowMs)), nowMs));
  process.exit(0);
}

void main();
