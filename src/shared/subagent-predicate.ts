export function isSubagentEvent(
  agentId: string | null | undefined,
  agentType: string | null | undefined
): boolean {
  return Boolean(agentId) && Boolean(agentType);
}

export function mainAgentRowSql(tableAlias: string): string {
  return `(COALESCE(${tableAlias}.agent_id, '') = '' OR COALESCE(${tableAlias}.agent_type, '') = '')`;
}
