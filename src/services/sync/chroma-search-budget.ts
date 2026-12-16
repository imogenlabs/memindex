import { ChromaUnavailableError } from '../worker/search/errors.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';

/**
 * How long one search waits on Chroma in total before it falls back to
 * SQLite/FTS5 (#6323).
 *
 * The MCP `search` tool gives the worker 30 s for `/api/search`. A Chroma read
 * inherits the MCP SDK's 60 s request deadline, so on a large collection a
 * query that took 30-60 s outlived the caller and the search failed even
 * though the worker would have fallen back a little later. A search makes
 * several reads (the strategy widens its window, a filtered query can retry,
 * SearchManager walks up to five windows), so they share this one deadline.
 * 20 s leaves the rest of the caller's 30 s for the fallback.
 */
export const CHROMA_SEARCH_BUDGET_MS = 20_000;

/**
 * Bounds for MEMINDEX_CHROMA_SEARCH_BUDGET_MS. The largest budget plus the
 * fallback must still fit in the 30 s the MCP `search` tool, OpenCode and the
 * viewer (which cannot read worker settings and assumes the default) give a
 * search. The 5 s minimum: #7074 measured 1.5 s idle for the fastest path
 * (0.3 s query embedding + 1.2 s unfiltered n=2000 query) on a 735k-document
 * collection, so a lower budget would send search by meaning to the keyword
 * fallback on large collections under any load.
 */
export const CHROMA_SEARCH_BUDGET_BOUNDS = { min: 5_000, max: 25_000 } as const;

export const MEMORY_SEARCH_CALLER_TIMEOUT_MS = CHROMA_SEARCH_BUDGET_MS + 10_000;

/** Clamp a whole-number setting into the bounds; anything else is the default. */
export function resolveChromaSearchBudgetMs(raw: string | undefined): number {
  const text = String(raw ?? '').trim();
  if (!/^[+-]?\d+$/.test(text)) return CHROMA_SEARCH_BUDGET_MS;
  const configured = Number(text);
  return Math.min(CHROMA_SEARCH_BUDGET_BOUNDS.max, Math.max(CHROMA_SEARCH_BUDGET_BOUNDS.min, configured));
}

/** Read-only: a search never writes or migrates the settings file. */
export function getChromaSearchBudgetMs(settingsPath: string = USER_SETTINGS_PATH): number {
  return resolveChromaSearchBudgetMs(
    SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true }).MEMINDEX_CHROMA_SEARCH_BUDGET_MS,
  );
}

/**
 * Wait for `read` until the search's deadline, then stop waiting.
 *
 * The read itself is not cancelled: chroma-mcp keeps the SDK's longer request
 * deadline, past which ChromaMcpManager treats it as hung and restarts it.
 * Cancelling or restarting at the search budget instead would tear down a
 * slow-but-healthy chroma-mcp on every slow search, and a large collection that
 * needs longer than the budget to load would never warm up.
 */
export async function withinSearchBudget<T>(read: () => Promise<T>, deadlineMs: number | undefined): Promise<T> {
  if (deadlineMs === undefined) return read();
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    const message = 'chroma-mcp search budget spent before another query; using the keyword fallback';
    logger.debug('CHROMA_SYNC', message);
    throw new ChromaUnavailableError(message);
  }
  const pending = read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const message = `chroma-mcp did not answer within the ${CHROMA_SEARCH_BUDGET_MS} ms search budget; using the keyword fallback`;
      logger.debug('CHROMA_SYNC', message);
      reject(new ChromaUnavailableError(message));
    }, remainingMs);
  });
  try {
    return await Promise.race([pending, budget]);
  } finally {
    clearTimeout(timer);
    // The abandoned read settles later; its failure is ChromaMcpManager's to
    // log and must not surface as an unhandled rejection.
    pending.catch(() => {});
  }
}
