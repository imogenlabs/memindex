// Compile-time boundaries for the public host services consumed by this add-on.
export interface ContentBlock {
  [property: string]: unknown;
  text?: string;
  type: string;
}
export interface UserMessage {
  [property: string]: unknown;
  content: readonly ContentBlock[];
  role: 'user';
}
export interface Agent {
  inject: (message: UserMessage) => unknown;
  session: { header: { cwd?: string }; id: string };
}
export interface ToolExecution {
  agent?: Agent;
  name: string;
}
export interface ToolExecutionResult {
  content: readonly ContentBlock[];
  isError?: boolean;
}
export type PostToolDecision = unknown;
export interface Context {
  tools: { register: (definition: unknown) => unknown };
  skills: { register: (skill: { content: string; source: string; description: string; name: string }) => unknown };
  on: (event: string, handler: (...arguments_: any[]) => unknown) => unknown;
}
