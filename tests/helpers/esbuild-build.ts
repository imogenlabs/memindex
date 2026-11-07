import { build as esbuildBuild, stop as stopEsbuild } from 'esbuild';

const SERVICE_GONE = /service (is no longer running|was stopped)/i;

export function isEsbuildServiceGone(error: unknown): boolean {
  return error instanceof Error && SERVICE_GONE.test(error.message);
}

/**
 * esbuild keeps one helper process for the whole test run. If a busy machine or an unrelated
 * test takes that process down, every later build in the run fails with "The service is no
 * longer running" even though the bundle is fine. Forget the dead service so esbuild starts a
 * fresh one, and run the same build again. Real bundling errors still fail the build.
 */
export const build: typeof esbuildBuild = async options => {
  try {
    return await esbuildBuild(options);
  } catch (error) {
    if (!isEsbuildServiceGone(error)) throw error;
    // stop() forgets the dead service at once, but its promise waits for an exit event a dead
    // process never sends again, so do not wait on it.
    void stopEsbuild().catch(() => {});
    return esbuildBuild(options);
  }
};
