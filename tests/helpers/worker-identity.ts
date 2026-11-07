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

function challengedHealthUrl(input: string | URL | Request): string | null {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.pathname === '/api/health' && isWorkerChallenge(url.searchParams.get(WORKER_CHALLENGE_PARAM)) ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Answers the worker identity challenge the way our own worker does, before the fake sees the
 * request, so a fake that stands in for our worker keeps recording only the calls it is about.
 * Like our worker, it makes sure the data folder has a secret.
 */
export function answeringWorkerChallenge<F extends (input: any, init?: any) => any>(fake: F, dataDir: () => string = resolveDataDir): F {
  getOrCreateWorkerSecret(dataDir());
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = challengedHealthUrl(input);
    return url === null ? fake(input, init) : Response.json({ status: 'ok', ...identityProofFor(url, dataDir()) });
  }) as unknown as F;
}

/** For a Bun.serve fake: the challenge answer, or null when the request is something else. */
export function workerChallengeAnswer(request: Request, dataDir: string = resolveDataDir()): Response | null {
  const url = challengedHealthUrl(request);
  return url === null ? null : Response.json({ status: 'ok', ...identityProofFor(url, dataDir) });
}
