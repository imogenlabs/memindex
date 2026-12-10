// SPDX-License-Identifier: Apache-2.0
// Adapted from the upstream project; attribution is preserved in NOTICE.
// Normalize Gemini MCP names so shared capture filters recognize our own recall.
const MEMORY_MCP_SERVERS = ['memindex', 'agent-mem', 'agent_mem', 'mcp-search', 'mcp_search']
  .sort((a, b) => b.length - a.length);

export function normalizeMemoryMcpToolName(nativeName: string | undefined): string | undefined {
  if (!nativeName) return nativeName;
  for (const server of MEMORY_MCP_SERVERS) {
    const prefix = `mcp_${server}_`;
    if (nativeName.startsWith(prefix) && nativeName.length > prefix.length) {
      return `mcp__${server}__${nativeName.slice(prefix.length)}`;
    }
  }
  return nativeName;
}
