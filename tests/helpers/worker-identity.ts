import { resolveDataDir } from '../../src/shared/paths.js';
import {
  WORKER_CHALLENGE_PARAM,
  getOrCreateWorkerSecret,
  isWorkerChallenge,
  workerIdentityProof,
} from '../../src/shared/worker-auth.js';

export function identityProofFor(url: string | URL, dataDir = resolveDataDir()): { proof?: string } {
  const challenge = new URL(String(url)).searchParams.get(WORKER_CHALLENGE_PARAM);
  return isWorkerChallenge(challenge) ? { proof: workerIdentityProof(getOrCreateWorkerSecret(dataDir), challenge) } : {};
}
