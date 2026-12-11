/**
 * The one definition of memindex's tool identity, shared by the OpenCode
 * adapter. The `[_.-]` separator class is essential: `effectiveName()` joins
 * with a single `_`, Code Mode's `qualifiedName()` joins with a `.`, and the
 * MCP bridge uses `__`.
 */

/** memindex's work-state write tool, however the host namespaces it. */
export const WORK_STATE_WRITE_TOOL = /(?:^|[_.-])work_state_write$/;

/** Any memindex tool that carries a namespace or a `memindex_*` prefix. */
export const MEMINDEX_TOOL = /(?:^|[_.-])memindex(?:[_.-]|$)/i;

/**
 * True for any memindex tool. Prefixed/namespaced forms are caught by
 * MEMINDEX_TOOL; the bare `work_state_write` MCP name carries no namespace
 * and is caught by WORK_STATE_WRITE_TOOL.
 */
export function isMemIndexTool(name: string): boolean {
  return MEMINDEX_TOOL.test(name) || WORK_STATE_WRITE_TOOL.test(name);
}
