import { basename } from 'node:path';
import { createUserMessage } from './vendor/sdk.mjs';
import { createHarnessWorkerClient } from '../harness-worker.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { boundValidationIssues, MAX_TOOL_ERROR_CHARS, parseValidationIssues } from '../tool-call-issues.js';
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
    }
  });

  if (config.ingest) {
    const selected = new Set(config.toolFilter.names);
    ctx.on('tools/result', async (execution: ToolExecution, outcome: Readonly<ToolExecutionResult>) => {
      if (!execution.agent || !selected.has(execution.name)) return;
      const rawText = outcome.content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n').trim();
      const text = stripMemoryTags(rawText);
      if (!text) return;
      const isError = outcome.isError === true;
      // Whole code points only: a lone surrogate has no UTF-8 form and lands as U+FFFD.
      const storedText = isError ? retainTextHeadTail(text, MAX_TOOL_ERROR_CHARS, 0).head : text;
      const issues = isError ? boundValidationIssues(parseValidationIssues(storedText)) : [];
      try {
        const cwd = execution.agent.session.header.cwd;
        const project = config.project?.trim() ? config.project : cwd?.trim() ? undefined : 'dsh';
        const metadata: Record<string, unknown> = {
          ...scope,
          ...(isError ? { is_error: true } : {}),
          ...(issues.length > 0 ? { validationIssues: issues } : {}),
        };
        await worker.save({
          text: `[${execution.name}] ${storedText}`,
          ...(project !== undefined ? { project } : {}),
          ...(cwd?.trim() ? { cwd } : {}),
          ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        });
      } catch {
      }
    });
  }

  if (config.summarize) ctx.on('agent/turn-stopping', async ({ agent }: { agent: Agent }) => {
    try {
      await worker.sessionSummarize({ ...scope, project: projectFor(agent), contentSessionId: agent.session.id });
    } catch {
    }
  });
}
