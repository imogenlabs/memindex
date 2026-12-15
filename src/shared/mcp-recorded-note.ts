// The MemIndex tools an agent sees are search tools, so without this an agent concludes memory
// is read-only, although the installed hooks record the session as it works (12 Dec 2026, Codex
// answered "working read-only" while its session was being recorded). The search and
// save_memory tool descriptions start with this sentence. Agents connected through MCP only
// (Goose, Roo Code, Warp) have no session capture, so the note says so.
export const RECORDED_NOTE = 'Memory is not read-only: where MemIndex is installed with session capture (Claude Code, Codex, Cursor and the other hook integrations), it records this session automatically as you work; an agent connected through MCP only records nothing on its own, so save notes with save_memory.';

// The MCP server's startup instructions: the note for every agent, then Grok's startup context
// when there is one (Grok reads instructions, not hook output).
export function serverInstructions(startupContext?: string): string {
  return startupContext ? `${RECORDED_NOTE}\n\n${startupContext}` : RECORDED_NOTE;
}
