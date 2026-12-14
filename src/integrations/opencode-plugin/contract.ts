export const REAL_OPENCODE_EVENT_TYPES = [
  "session.idle",
  "session.deleted",
] as const;

export type RealOpenCodeEventType = (typeof REAL_OPENCODE_EVENT_TYPES)[number];

export const REAL_OPENCODE_V2_EVENT_TYPES = [
  "session.text.ended",
  "session.execution.succeeded",
  "session.compaction.ended",
  "session.deleted",
  "session.tool.called",
] as const;

export const REGISTERED_OPENCODE_HOOKS = [
  "tool.execute.after",
  "chat.message",
  "event",
  "experimental.session.compacting",
  "experimental.chat.system.transform",
] as const;

export const REGISTERED_OPENCODE_V2_HOOKS = [
  { domain: "tool", hook: "execute.before" },
  { domain: "tool", hook: "execute.after" },
  { domain: "session", hook: "prompt" },
  { domain: "session", hook: "context" },
  { domain: "session", hook: "compaction" },
  { domain: "event", hook: "subscribe" },
  { domain: "tool", hook: "transform" },
] as const;

export const OPENCODE_PLUGIN_ID = "memindex";

export function parseSearchResponse(text: string, query: string): string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "Failed to parse search results.";
  }

  const content = (data as { content?: Array<{ type?: string; text?: string }> }).content;
  if (!Array.isArray(content) || content.length === 0) {
    return `No results found for "${query}".`;
  }

  const rendered = content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
    .trim();

  if (!rendered) {
    return `No results found for "${query}".`;
  }

  return rendered;
}
