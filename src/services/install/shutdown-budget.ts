import { TERMINATE_THEN_FORCE_KILL_WAIT_MS } from '../../supervisor/shutdown.js';
import { getPlatformTimeout } from '../infrastructure/ProcessManager.js';

const POLL_INTERVAL_MS = 500;
const TELEMETRY_SHUTDOWN_FLUSH_TIMEOUT_MS = 3000;
const WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS = 10000;

/**
 * Bound matching the worker's own shutdown sequence: telemetry flush (3s),
 * graceful drain deadline (10s / 20s on Windows), force-stop + supervisor
 * cascade (2 * 6s), plus one poll interval (0.5s) = 25.5s (35.5s on Windows).
 * Kept apart from shutdown-helper so callers can read it without loading the
 * helper (tests replace the helper with a stand-in).
 */
export const WORKER_EXIT_WAIT_MS = TELEMETRY_SHUTDOWN_FLUSH_TIMEOUT_MS
  + getPlatformTimeout(WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS)
  + 2 * TERMINATE_THEN_FORCE_KILL_WAIT_MS
  + POLL_INTERVAL_MS;
