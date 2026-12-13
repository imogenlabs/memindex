// The MemIndex tools an agent sees are search tools, so without this an agent concludes memory
// is read-only, although the installed hooks record the session as it works (12 Dec 2026, Codex
// answered "working read-only" while its session was being recorded). The search and
// save_memory tool descriptions start with this sentence.
export const RECORDED_NOTE = 'MemIndex records this session automatically through its hooks (prompts, tool activity and summaries are saved as you work), so memory is not read-only.';
