import { basename } from 'node:path';
import { createUserMessage } from './vendor/sdk.mjs';
import { createHarnessWorkerClient } from '../harness-worker.js';
import type { Agent, Context, ToolExecution, ToolExecutionResult } from './sdk-contract.js';
import type { WorkerClient } from './worker.js';

export interface HooksConfig {
  injectContext: boolean;
  ingest: boolean;
  summarize: boolean;
  toolFilter: { names: string[] };
  project?: string;
  platformSource?: string;
  startLocalWorker?: boolean;
}

export function applyMemoryHooks(ctx: Context, worker: WorkerClient, config: HooksConfig): void {
  const scope = config.platformSource ? { platformSource: config.platformSource } : {};
  const projectFor = (agent: Agent) => config.project?.trim()
    ? config.project : basename(agent.session.header.cwd || '') || 'dsh';

  ctx.on('agent/created', async ({ agent }: { agent: Agent }) => {
    if (!config.injectContext) return;
    try {
      if (config.startLocalWorker) await createHarnessWorkerClient().ready();
      const cwd = agent.session.header.cwd;
      const projects = config.project?.trim() ? config.project : undefined;
      if (!cwd && !projects) return;
      const briefing = await worker.context({ ...scope, ...(cwd ? { cwd } : {}), ...(projects ? { projects } : {}) });
      if (briefing) agent.inject(createUserMessage({
        source: { kind: 'plugin:memindex' }, content: [{ text: briefing, type: 'text' }],
      }));
    } catch {
      // Recall is supplementary; connection errors belong to explicit tool calls.
    }
  });

  if (config.ingest) {
    const selected = new Set(config.toolFilter.names);
    // Capture after all policy decisions so blocked or replaced content cannot leak.
    ctx.on('tools/result', async (execution: ToolExecution, outcome: Readonly<ToolExecutionResult>) => {
      if (outcome.isError || !execution.agent || !selected.has(execution.name)) return;
      const text = outcome.content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n').trim();
      if (!text) return;
      try {
        await worker.save({ project: projectFor(execution.agent), text: `[${execution.name}] ${text}` });
      } catch {
        // An optional capture failure must not change the host tool outcome.
      }
    });
  }

  if (config.summarize) ctx.on('agent/turn-stopping', async ({ agent }: { agent: Agent }) => {
    try {
      await worker.sessionSummarize({ ...scope, project: projectFor(agent), contentSessionId: agent.session.id });
    } catch {
      // The host remains usable when its memory worker is unavailable.
    }
  });
}
