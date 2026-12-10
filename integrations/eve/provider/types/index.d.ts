/**
 * MemIndex memory provider for eve agents (https://eve.dev).
 * Derived from the upstream provider; attribution is preserved in the root NOTICE.
 *
 * Reads recent and relevant memory before each turn through /v1/mcp, using
 * escaped data blocks with stable message IDs. Captures the completed turn
 * through /v1/events/batch after removing privacy regions and secrets. Every
 * request is attempted once; stable source event IDs let hosting deduplicate
 * replays. Reads discover existing caller projects; writes resolve them through
 * /v1/sessions/start, the named routing path used by the other integrations.
 */
import type { MemoryProvider, MemoryScope } from "eve/memory";
export declare const MEMINDEX_DEFAULT_BASE_URL = "https://memindex.ai";
export interface MemIndexOptions {
    /** memindex.ai key from https://memindex.ai/account. Saving and capture need a key with write access. */
    apiKey: string | undefined;
    /**
     * MemIndex project that `remember` and capture save into and that recall
     * and the tools read from. Default: one project per eve memory scope
     * (`eve-<sha256 of the scope key>`), so separate callers never share memory.
     *
     * A fixed name shares one project across every scope. Use it only when every
     * caller the slot's scope admits is the owner of `apiKey`. With capture on,
     * it must match `^[A-Za-z0-9_.-]{1,128}$` (the hosted ingest rule).
     */
    project?: string;
    /** Existing account project ID used to create caller projects. Discovered from the account when omitted. */
    projectId?: string;
    /**
     * Read every project the key can see instead of only `project`, so the agent
     * recalls what you did in Claude Code, Codex, and other MemIndex clients.
     * Every caller admitted by the slot's scope can then read the key owner's
     * whole memory: enable it only for a single-owner agent whose scope returns
     * null for everyone else.
     */
    searchAllProjects?: boolean;
    /**
     * Record each completed turn (prompt, tool calls, assistant answer) into MemIndex.
     * Default true. Each recorded event uses the key
     * owner's hosting allowance. Set false to only read and `remember`.
     */
    capture?: boolean;
    /** Override for tests or a staging origin. Default https://memindex.ai. */
    baseUrl?: string;
}
/** The MemIndex project for one eve scope: fixed when configured, else derived from the scope key. */
export declare function projectForScope(scope: Pick<MemoryScope, "key">, fixedProject?: string): string;
export declare function memindex(options: MemIndexOptions): MemoryProvider;
